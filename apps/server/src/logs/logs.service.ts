import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ObservabilityService, type LogEntry } from '../observability/observability.service';
import { LogsStoreError, VictoriaLogsService, type LogsReader } from './victoria-logs.service';
import { StoreScopeService } from '../metrics/store-scope.service';
import { rowsToEntries } from './entries';
import {
  LOG_LEVELS,
  LogQueryError,
  MAX_SKIP,
  buildContext,
  buildFilter,
  buildPage,
  exactTime,
  type LogLevel,
  type LogPosition
} from './logsql';

export type LogSource = 'store' | 'live';

export interface SearchParams {
  start: number;
  end: number;
  q?: string;
  levels?: string[];
  pods?: string[];
  limit?: number;
  cursor?: string | null;
}

export interface SearchResult {
  source: LogSource;
  entries: LogEntry[];
  cursor: string | null;
  truncated: boolean;
}

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2000;
const LIVE_TAIL = 2000;
const EXPORT_MAX = 50_000;
const MAX_CURSOR_LENGTH = 256;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_RANGE_MS = 31 * DAY_MS;

export interface LogCursor extends LogPosition {
  start: number;
}

export type DecodedLogCursor = LogCursor | { end: number };

export function encodeLogCursor(cursor: LogCursor): string {
  const body = { s: cursor.start, t: cursor.time, n: cursor.skip };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

function hasExactKeys(value: object, keys: string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}

export function decodeLogCursor(raw: string | null | undefined): DecodedLogCursor | null {
  if (!raw || raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const body = parsed as Record<string, unknown>;
  if (hasExactKeys(body, ['end'])) {
    return typeof body.end === 'number' && Number.isFinite(body.end) ? { end: body.end } : null;
  }
  if (!hasExactKeys(body, ['s', 't', 'n'])) return null;
  const { s: start, t, n: skip } = body;
  const time = exactTime(t);
  if (!time || !Number.isSafeInteger(start) || !Number.isInteger(skip)) return null;
  if ((start as number) < 0 || (skip as number) < 0 || (skip as number) > MAX_SKIP) return null;
  const span = Date.parse(time) - (start as number);
  if (span < 0 || span > MAX_RANGE_MS) return null;
  return { start: start as number, time, skip: skip as number };
}

export function nextLogCursor(
  page: { _time?: string }[],
  start: number,
  before?: LogPosition
): string | null {
  const time = exactTime(page[page.length - 1]?._time);
  if (!time) return null;
  let skip = before?.time === time ? before.skip : 0;
  for (const row of page) if (exactTime(row._time) === time) skip++;
  return skip > MAX_SKIP ? null : encodeLogCursor({ start, time, skip });
}

export function cleanLevels(levels: string[] | undefined): LogLevel[] {
  return (levels ?? [])
    .map((l) => l.trim().toLowerCase())
    .filter((l): l is LogLevel => (LOG_LEVELS as readonly string[]).includes(l));
}

function liveFilter(entries: LogEntry[], params: SearchParams): LogEntry[] {
  const levels = new Set(cleanLevels(params.levels).map((l) => l.toUpperCase()));
  const pods = new Set(params.pods ?? []);
  const terms = (params.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    const t = e.timestamp ? Date.parse(e.timestamp) : NaN;
    if (Number.isFinite(t) && (t < params.start || t > params.end)) return false;
    if (levels.size && !levels.has((e.level ?? '').toUpperCase().replace('WARNING', 'WARN')))
      return false;
    if (pods.size && !pods.has(String(e.metadata?.pod ?? ''))) return false;
    const raw = e.raw.toLowerCase();
    return terms.every((term) => raw.includes(term));
  });
}

@Injectable()
export class LogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: VictoriaLogsService,
    private readonly observability: ObservabilityService,
    private readonly scopes: StoreScopeService
  ) {}

  private async scopeOf(deploymentId: string) {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { name: true, namespace: true }
    });
    if (!deployment?.namespace) throw new NotFoundException('Deployment not found');
    return { namespace: deployment.namespace, app: deployment.name };
  }

  private async logsFor(namespace: string): Promise<LogsReader> {
    return this.store.in(await this.scopes.forNamespace(namespace));
  }

  async search(deploymentId: string, params: SearchParams): Promise<SearchResult> {
    const scope = await this.scopeOf(deploymentId);
    const limit = Math.min(Math.max(params.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const cursor = decodeLogCursor(params.cursor);
    if (params.cursor && !cursor) throw new BadRequestException('Invalid cursor');
    const before = cursor && 'time' in cursor ? cursor : undefined;
    const start = before ? before.start : params.start;
    const end = before
      ? Math.floor(Date.parse(before.time)) + 1
      : cursor && 'end' in cursor
        ? cursor.end
        : params.end;
    try {
      const query = buildPage({
        ...scope,
        kind: 'app',
        q: params.q,
        levels: cleanLevels(params.levels),
        pods: params.pods,
        start,
        end,
        before: before && { time: before.time, skip: before.skip },
        limit: limit + 1
      });
      const rows = await (await this.logsFor(scope.namespace)).query(query);
      if (rows.length > 0 || cursor) {
        const page = rows.slice(0, limit);
        const more = rows.length > limit;
        return {
          source: 'store',
          entries: rowsToEntries(page),
          cursor: more ? nextLogCursor(page, start, before) : null,
          truncated: more
        };
      }
    } catch (err) {
      if (err instanceof LogQueryError) throw new BadRequestException(err.message);
      if (!(err instanceof LogsStoreError)) throw err;
    }
    const live = await this.observability.getStructuredLogs(deploymentId, LIVE_TAIL);
    const filtered = liveFilter(live.entries, { ...params, start, end });
    const sorted = filtered.sort(
      (a, b) => (Date.parse(b.timestamp ?? '') || 0) - (Date.parse(a.timestamp ?? '') || 0)
    );
    return {
      source: 'live',
      entries: sorted.slice(0, limit),
      cursor: null,
      truncated: sorted.length > limit
    };
  }

  async levelCounts(
    deploymentId: string,
    params: { start: number; end: number; stepMs: number }
  ): Promise<{
    source: LogSource;
    levels: Record<string, { x: number; y: number }[]>;
  }> {
    const scope = await this.scopeOf(deploymentId);
    try {
      const filter = buildFilter({ ...scope, kind: 'app', start: params.start, end: params.end });
      const hits = await (
        await this.logsFor(scope.namespace)
      ).hits(filter, {
        start: new Date(params.start),
        end: new Date(params.end),
        stepMs: params.stepMs,
        field: 'level'
      });
      const levels: Record<string, { x: number; y: number }[]> = {};
      for (const h of hits) {
        const level = (h.fields.level || 'info').toLowerCase();
        const points = h.timestamps.map((t, i) => ({ x: Date.parse(t), y: h.values[i] ?? 0 }));
        levels[level] = [...(levels[level] ?? []), ...points].sort((a, b) => a.x - b.x);
      }
      return { source: 'store', levels };
    } catch (err) {
      if (!(err instanceof LogsStoreError)) throw err;
      return { source: 'live', levels: {} };
    }
  }

  async context(
    deploymentId: string,
    params: { at: number; pod?: string; beforeMs: number; afterMs: number }
  ): Promise<{ source: LogSource; entries: LogEntry[] }> {
    const scope = await this.scopeOf(deploymentId);
    try {
      const rows = await (
        await this.logsFor(scope.namespace)
      ).query(
        buildContext({
          ...scope,
          pod: params.pod,
          at: params.at,
          beforeMs: params.beforeMs,
          afterMs: params.afterMs,
          limit: 400
        })
      );
      if (rows.length > 0) return { source: 'store', entries: rowsToEntries(rows).reverse() };
    } catch (err) {
      if (err instanceof LogQueryError) throw new BadRequestException(err.message);
      if (!(err instanceof LogsStoreError)) throw err;
    }
    const live = await this.observability.getStructuredLogs(deploymentId, LIVE_TAIL);
    const entries = liveFilter(live.entries, {
      start: params.at - params.beforeMs,
      end: params.at + params.afterMs,
      pods: params.pod ? [params.pod] : undefined
    }).sort((a, b) => (Date.parse(a.timestamp ?? '') || 0) - (Date.parse(b.timestamp ?? '') || 0));
    return { source: 'live', entries };
  }

  async *export(
    deploymentId: string,
    params: SearchParams,
    format: 'ndjson' | 'text'
  ): AsyncGenerator<string> {
    const collected: LogEntry[] = [];
    let cursor: string | null = null;
    do {
      const page = await this.search(deploymentId, { ...params, cursor, limit: MAX_LIMIT });
      collected.push(...page.entries);
      cursor = page.cursor;
    } while (cursor && collected.length < EXPORT_MAX);
    for (let i = collected.length - 1; i >= 0; i--) {
      const e = collected[i];
      yield format === 'ndjson'
        ? `${JSON.stringify({ time: e.timestamp, level: e.level, pod: e.metadata?.pod, message: e.raw })}\n`
        : `${e.timestamp ?? ''} ${e.metadata?.pod ?? ''} ${e.raw}\n`;
    }
  }
}

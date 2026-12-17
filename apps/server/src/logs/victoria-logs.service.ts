import { Injectable, Logger } from '@nestjs/common';
import { logsScopeFilter, type StoreScope } from '../metrics/store-scope';

const DEFAULT_URL = 'http://victorialogs.orchard-metrics.svc.cluster.local:9428';
const QUERY_TIMEOUT_MS = 10_000;

export class LogsStoreError extends Error {}

export type LogRow = Record<string, string>;

export function parseJsonLines(text: string): LogRow[] {
  const rows: LogRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') rows.push(parsed as LogRow);
    } catch {
      continue;
    }
  }
  return rows;
}

export class LogsReader {
  constructor(
    private readonly base: string,
    private readonly logger: Logger,
    readonly scope: StoreScope
  ) {}

  private form(logsql: string): URLSearchParams {
    const body = new URLSearchParams({ query: logsql });
    const filter = logsScopeFilter(this.scope);
    if (filter) body.set('extra_filters', filter);
    return body;
  }

  async query(
    logsql: string,
    opts: { limit?: number; timeoutMs?: number } = {}
  ): Promise<LogRow[]> {
    const body = this.form(logsql);
    if (opts.limit) body.set('limit', String(opts.limit));
    const res = await this.fetch('/select/logsql/query', body, opts.timeoutMs);
    return parseJsonLines(await res.text());
  }

  async stream(logsql: string, opts: { limit?: number } = {}): Promise<ReadableStream<Uint8Array>> {
    const body = this.form(logsql);
    if (opts.limit) body.set('limit', String(opts.limit));
    const res = await this.fetch('/select/logsql/query', body, 60_000);
    if (!res.body) throw new LogsStoreError('logs store returned no body');
    return res.body;
  }

  async hits(
    logsql: string,
    opts: { start: Date; end: Date; stepMs: number; field?: string }
  ): Promise<{ fields: Record<string, string>; timestamps: string[]; values: number[] }[]> {
    const body = this.form(logsql);
    body.set('start', opts.start.toISOString());
    body.set('end', opts.end.toISOString());
    body.set('step', `${Math.max(1, Math.round(opts.stepMs / 1000))}s`);
    if (opts.field) body.set('field', opts.field);
    const text = await (await this.fetch('/select/logsql/hits', body)).text();
    try {
      const parsed = JSON.parse(text) as {
        hits?: { fields?: Record<string, string>; timestamps?: string[]; values?: number[] }[];
      };
      return (parsed.hits ?? []).map((h) => ({
        fields: h.fields ?? {},
        timestamps: h.timestamps ?? [],
        values: h.values ?? []
      }));
    } catch {
      throw new LogsStoreError('logs store returned an unreadable hits response');
    }
  }

  private async fetch(path: string, body: URLSearchParams, timeoutMs = QUERY_TIMEOUT_MS) {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      const reason = (err as Error).message;
      this.logger.warn(`logs store unreachable: ${reason}`);
      throw new LogsStoreError(`logs store unreachable: ${reason}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      this.logger.warn(`logs store ${res.status}: ${text.slice(0, 300)}`);
      throw new LogsStoreError(`logs store answered ${res.status}`);
    }
    return res;
  }
}

@Injectable()
export class VictoriaLogsService {
  private readonly logger = new Logger(VictoriaLogsService.name);

  private readonly base = (process.env.VICTORIALOGS_URL || DEFAULT_URL).replace(/\/$/, '');

  get configured(): boolean {
    return !!process.env.VICTORIALOGS_URL;
  }

  in(scope: StoreScope): LogsReader {
    return new LogsReader(this.base, this.logger, scope);
  }

  async reachable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.base}/health`, { signal: AbortSignal.timeout(2_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}

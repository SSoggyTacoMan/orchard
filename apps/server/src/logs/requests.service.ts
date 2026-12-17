import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  LogsStoreError,
  VictoriaLogsService,
  type LogRow,
  type LogsReader
} from './victoria-logs.service';
import { StoreScopeService } from '../metrics/store-scope.service';
import {
  buildAccessPresence,
  buildClients,
  buildLatencySeries,
  buildRecent,
  type RecentFilters,
  buildRouteStats,
  buildSlowest,
  type AccessOptions
} from './logsql';

export interface RequestRow {
  t: string;
  method: string;
  host: string;
  path: string;
  route: string;
  status: number;
  durationMs: number;
  bytes: number | null;
  clientIp: string;
  userAgent: string;
  pod: string | null;
}

export interface RouteStat {
  id: string;
  label: string;
  service: string;
  requestRate: number;
  errorRate: number;
  errorPercent: number;
  latencyMs: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  requests: number;
}

type Point = { x: number; y: number };

export const ACCESS_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const RECORDED_TTL_MS = 2 * 60 * 1000;

const num = (v: string | undefined): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function toRequest(row: LogRow): RequestRow {
  return {
    t: row._time,
    method: row.method ?? '',
    host: row.host ?? '',
    path: row.path ?? '',
    route: row.route ?? row.path ?? '',
    status: num(row.status) ?? 0,
    durationMs: num(row.duration_ms) ?? 0,
    bytes: num(row.bytes),
    clientIp: row.client_ip ?? '',
    userAgent: row.user_agent ?? '',
    pod: row.ingress_pod ?? null
  };
}

export function toRouteStats(rows: LogRow[], service: string, seconds: number): RouteStat[] {
  return rows.flatMap((r) => {
    const requests = num(r.requests) ?? 0;
    if (requests <= 0) return [];
    const errors = num(r.errors) ?? 0;
    const label = `${r.host ?? ''}${r.route ?? ''}`;
    return [
      {
        id: label,
        label,
        service,
        requestRate: requests / Math.max(1, seconds),
        errorRate: errors / Math.max(1, seconds),
        errorPercent: (errors / requests) * 100,
        latencyMs: num(r.p95),
        p50: num(r.p50),
        p95: num(r.p95),
        p99: num(r.p99),
        requests
      }
    ];
  });
}

export function toLatency(rows: LogRow[]): { p50: Point[]; p95: Point[]; p99: Point[] } {
  const out = { p50: [] as Point[], p95: [] as Point[], p99: [] as Point[] };
  for (const r of rows) {
    const x = Date.parse(r._time);
    if (!Number.isFinite(x)) continue;
    for (const k of ['p50', 'p95', 'p99'] as const) {
      const y = num(r[k]);
      if (y != null) out[k].push({ x, y });
    }
  }
  return out;
}

@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: VictoriaLogsService,
    private readonly scopes: StoreScopeService
  ) {}

  async logsFor(namespace: string): Promise<LogsReader> {
    return this.store.in(await this.scopes.forNamespace(namespace));
  }

  private readonly recordedCache = new Map<string, { value: boolean; at: number }>();

  get available(): boolean {
    return this.store.configured;
  }

  async recorded(deploymentId: string): Promise<boolean> {
    if (!this.store.configured) return false;
    const cached = this.recordedCache.get(deploymentId);
    if (cached && Date.now() - cached.at < RECORDED_TTL_MS) return cached.value;
    const end = Date.now();
    const value = await this.scope(deploymentId, end - ACCESS_LOOKBACK_MS, end)
      .then(async (opts) =>
        (await this.logsFor(opts.namespace)).query(buildAccessPresence(opts), { timeoutMs: 5_000 })
      )
      .then((rows) => rows.length > 0)
      .catch(() => false);
    if (this.recordedCache.size > 5_000) this.recordedCache.clear();
    this.recordedCache.set(deploymentId, { value, at: Date.now() });
    return value;
  }

  private async scope(deploymentId: string, start: number, end: number): Promise<AccessOptions> {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { name: true, namespace: true }
    });
    if (!deployment?.namespace) throw new LogsStoreError('deployment has no namespace');
    return { namespace: deployment.namespace, app: deployment.name, start, end };
  }

  async routes(deploymentId: string, start: number, end: number, limit = 50): Promise<RouteStat[]> {
    const opts = await this.scope(deploymentId, start, end);
    const rows = await (
      await this.logsFor(opts.namespace)
    ).query(buildRouteStats({ ...opts, limit }));
    return toRouteStats(rows, opts.app, (end - start) / 1000);
  }

  async latency(deploymentId: string, start: number, end: number, stepMs: number) {
    const opts = await this.scope(deploymentId, start, end);
    return toLatency(
      await (await this.logsFor(opts.namespace)).query(buildLatencySeries(opts, stepMs))
    );
  }

  async slowest(deploymentId: string, start: number, end: number, n = 20): Promise<RequestRow[]> {
    const opts = await this.scope(deploymentId, start, end);
    return (await (await this.logsFor(opts.namespace)).query(buildSlowest(opts, n))).map(toRequest);
  }

  async recent(
    deploymentId: string,
    start: number,
    end: number,
    n = 100,
    filters: RecentFilters = {}
  ): Promise<RequestRow[]> {
    const opts = await this.scope(deploymentId, start, end);
    const logs = await this.logsFor(opts.namespace);
    return (await logs.query(buildRecent(opts, n, filters))).map(toRequest);
  }

  async clients(deploymentId: string, start: number, end: number, n = 10) {
    const opts = await this.scope(deploymentId, start, end);
    const q = buildClients(opts, n);
    const logs = await this.logsFor(opts.namespace);
    const [ips, agents] = await Promise.all([logs.query(q.ips), logs.query(q.agents)]);
    return {
      ips: ips.map((r) => ({ value: r.client_ip ?? '', count: num(r.hits) ?? 0 })),
      agents: agents.map((r) => ({ value: r.user_agent ?? '', count: num(r.hits) ?? 0 }))
    };
  }
}

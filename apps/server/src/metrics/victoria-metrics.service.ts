import { Injectable, Logger } from '@nestjs/common';
import { metricsScopeFilter, type StoreScope } from './store-scope';

export interface SeriesPoint {
  x: number;
  y: number;
}

export interface GroupedSeries {
  key: string;
  points: SeriesPoint[];
}

export type InstantResult = { ok: true; value: number | null } | { ok: false; reason: string };

interface PromVector {
  status: string;
  data?: {
    resultType: string;
    result: { metric?: Record<string, string>; value: [number, string] }[];
  };
}

interface PromMatrix {
  status: string;
  data?: {
    resultType: string;
    result: { metric: Record<string, string>; values: [number, string][] }[];
  };
}

const QUERY_TIMEOUT_MS = 30_000;

export class MetricsStoreError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'MetricsStoreError';
  }
}

export function escapeLabel(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class MetricsReader {
  constructor(
    private readonly base: string,
    private readonly logger: Logger,
    readonly scope: StoreScope
  ) {}

  private url(path: string, params: URLSearchParams): string {
    const filter = metricsScopeFilter(this.scope);
    if (filter) params.set('extra_filters', filter);
    return `${this.base}${path}?${params}`;
  }

  async queryInstant(promql: string, timeSec?: number): Promise<number | null> {
    const result = await this.queryInstantStrict(promql, timeSec);
    return result.ok ? result.value : null;
  }

  async queryInstantStrict(promql: string, timeSec?: number): Promise<InstantResult> {
    const params = new URLSearchParams({ query: promql });
    if (timeSec != null) params.set('time', String(timeSec));
    const url = this.url('/api/v1/query', params);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(QUERY_TIMEOUT_MS) });
      if (!res.ok) {
        const text = await res.text();
        this.logger.warn(`VM query ${res.status}: ${text}`);
        return { ok: false, reason: `metrics store answered ${res.status}` };
      }
      const body = (await res.json()) as PromVector;
      if (body.status !== 'success') {
        return { ok: false, reason: `metrics store returned ${body.status}` };
      }
      if (!body.data?.result?.length) return { ok: true, value: null };
      const v = Number(body.data.result[0].value[1]);
      return { ok: true, value: Number.isFinite(v) ? v : null };
    } catch (err) {
      const reason = (err as Error).message;
      this.logger.warn(`VM query failed: ${reason}`);
      return { ok: false, reason: `metrics store unreachable: ${reason}` };
    }
  }

  async queryInstantGrouped(
    promql: string,
    label: string,
    timeoutMs = QUERY_TIMEOUT_MS
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const r of await this.queryInstantVector(promql, timeoutMs)) {
      const key = r.metric[label];
      if (key) out.set(key, r.value);
    }
    return out;
  }

  async queryInstantVector(
    promql: string,
    timeoutMs = QUERY_TIMEOUT_MS
  ): Promise<{ metric: Record<string, string>; value: number }[]> {
    const url = this.url('/api/v1/query', new URLSearchParams({ query: promql }));
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const reason = (err as Error).message;
      this.logger.warn(`VM query failed: ${reason}`);
      throw new MetricsStoreError(`metrics store unreachable: ${reason}`);
    }
    if (!res.ok) {
      this.logger.warn(`VM query ${res.status}: ${await res.text()}`);
      throw new MetricsStoreError(`metrics store answered ${res.status}`);
    }
    const body = (await res.json()) as PromVector;
    if (body.status !== 'success') {
      throw new MetricsStoreError(`metrics store returned ${body.status}`);
    }
    const out: { metric: Record<string, string>; value: number }[] = [];
    for (const r of body.data?.result ?? []) {
      const v = Number(r.value[1]);
      if (Number.isFinite(v)) out.push({ metric: r.metric ?? {}, value: v });
    }
    return out;
  }

  async queryRange(
    promql: string,
    startSec: number,
    endSec: number,
    stepSec: number
  ): Promise<SeriesPoint[]> {
    const grouped = await this.queryRangeGrouped(promql, startSec, endSec, stepSec, null);
    return grouped[0]?.points ?? [];
  }

  async queryRangeGrouped(
    promql: string,
    startSec: number,
    endSec: number,
    stepSec: number,
    label: string | null
  ): Promise<GroupedSeries[]> {
    const url = this.url(
      '/api/v1/query_range',
      new URLSearchParams({
        query: promql,
        start: String(startSec),
        end: String(endSec),
        step: String(stepSec)
      })
    );
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(QUERY_TIMEOUT_MS) });
    } catch (err) {
      const reason = (err as Error).message;
      this.logger.warn(`VM query_range failed: ${reason}`);
      throw new MetricsStoreError(`metrics store unreachable: ${reason}`);
    }
    if (!res.ok) {
      const text = await res.text();
      this.logger.warn(`VM query_range ${res.status}: ${text}`);
      throw new MetricsStoreError(`metrics store answered ${res.status}`);
    }
    const body = (await res.json()) as PromMatrix;
    if (body.status !== 'success') {
      throw new MetricsStoreError(`metrics store returned ${body.status}`);
    }
    if (!body.data?.result?.length) return [];
    const series = body.data.result.map((r) => ({
      key: label ? (r.metric?.[label] ?? 'unknown') : '',
      points: r.values.map(([t, v]) => ({ x: t * 1000, y: Number(v) }))
    }));
    return label ? series.sort((a, b) => a.key.localeCompare(b.key)) : series;
  }
}

@Injectable()
export class VictoriaMetricsService {
  private readonly logger = new Logger(VictoriaMetricsService.name);

  readonly base =
    process.env.VICTORIAMETRICS_URL ??
    'http://victoriametrics.orchard-metrics.svc.cluster.local:8428';

  in(scope: StoreScope): MetricsReader {
    return new MetricsReader(this.base, this.logger, scope);
  }
}

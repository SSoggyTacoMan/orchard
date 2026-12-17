import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { InstanceConfigService } from '../instance-config/instance-config.service';
import { TUNNEL } from '../instance-config/instance-config.sections';

const API = 'https://api.cloudflare.com/client/v4';
const FRESH_MS = 5 * 60_000;
const FAILED_MS = 60_000;
const TIMEOUT_MS = 10_000;

export interface CloudflareZone {
  id: string;
  name: string;
  plan: string;
}

export interface CloudflareQuota {
  allocated: number;
  used: number;
  hardCap: number;
}

export interface CloudflareFallbackOrigin {
  host: string;
  status: string;
}

export interface CloudflareSnapshot {
  zone: CloudflareZone | null;
  quota: CloudflareQuota | null;
  fallbackOrigin: CloudflareFallbackOrigin | null;
  failed: { zone: boolean; quota: boolean; fallbackOrigin: boolean };
  errors: string[];
  fetchedAt: number;
}

export interface CloudflareCall<T> {
  status: number;
  ok: boolean;
  result: T | null;
  resultInfo: { cursors?: { after?: string } } | null;
  errors: { code: number; message: string }[];
}

export class CloudflareApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors: { code: number; message: string }[] = []
  ) {
    super(message);
  }
}

interface Cached {
  key: string;
  expires: number;
  value: CloudflareSnapshot;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

@Injectable()
export class EdgeCloudflareClient {
  private readonly logger = new Logger(EdgeCloudflareClient.name);

  private cached: Cached | null = null;

  private inFlight: { key: string; promise: Promise<CloudflareSnapshot> } | null = null;

  constructor(private readonly config: InstanceConfigService) {}

  credentials(): { token: string; zoneId: string; accountId: string | null } | null {
    const token = (this.config.value(TUNNEL, 'apiToken') || '').trim();
    const zoneId = (this.config.value(TUNNEL, 'zoneId') || '').trim();
    const accountId = (this.config.value(TUNNEL, 'accountId') || '').trim() || null;
    return token && zoneId ? { token, zoneId, accountId } : null;
  }

  private requireCreds(needAccount = false) {
    const creds = this.credentials();
    if (!creds) throw new Error("Cloudflare isn't connected");
    if (needAccount && !creds.accountId) throw new Error('Cloudflare account id is missing');
    return creds as { token: string; zoneId: string; accountId: string };
  }

  async call<T>(method: string, path: string, body?: unknown): Promise<CloudflareCall<T>> {
    const creds = this.requireCreds();
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${creds.token}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
    } catch (e: any) {
      throw new Error(`couldn't reach Cloudflare (${e?.name || 'network error'})`);
    }
    const payload = (await response.json().catch(() => null)) as any;
    const errors: { code: number; message: string }[] = Array.isArray(payload?.errors)
      ? payload.errors.map((e: any) => ({
          code: Number(e?.code) || 0,
          message: String(e?.message ?? '')
        }))
      : [];
    return {
      status: response.status,
      ok: response.ok && payload?.success !== false,
      result: (payload?.result ?? null) as T | null,
      resultInfo: payload?.result_info ?? null,
      errors
    };
  }

  async must<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (!r.ok) {
      const detail = r.errors.map((e) => `${e.code} ${e.message}`).join('; ');
      throw new CloudflareApiError(
        r.status,
        detail || `Cloudflare answered HTTP ${r.status}`,
        r.errors
      );
    }
    return r.result as T;
  }

  zonePath(): string {
    return `/zones/${encodeURIComponent(this.requireCreds().zoneId)}`;
  }

  accountPath(): string {
    return `/accounts/${encodeURIComponent(this.requireCreds(true).accountId)}`;
  }

  isConfigured(): boolean {
    return this.credentials() !== null;
  }

  private static cacheKey(token: string, zoneId: string): string {
    return `${zoneId}:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
  }

  async snapshot(opts: { force?: boolean } = {}): Promise<CloudflareSnapshot | null> {
    const creds = this.credentials();
    if (!creds) return null;
    const key = EdgeCloudflareClient.cacheKey(creds.token, creds.zoneId);
    if (!opts.force && this.cached?.key === key && this.cached.expires > Date.now()) {
      return this.cached.value;
    }
    if (this.inFlight?.key === key) return this.inFlight.promise;

    const promise = this.load(creds.token, creds.zoneId)
      .then((value) => {
        const ttl = value.errors.length > 0 ? FAILED_MS : FRESH_MS;
        this.cached = { key, expires: Date.now() + ttl, value };
        return value;
      })
      .finally(() => {
        if (this.inFlight?.key === key) this.inFlight = null;
      });
    this.inFlight = { key, promise };
    return promise;
  }

  private async load(token: string, zoneId: string): Promise<CloudflareSnapshot> {
    const zonePath = `/zones/${encodeURIComponent(zoneId)}`;
    const errors: string[] = [];
    const failed = { zone: false, quota: false, fallbackOrigin: false };
    const settle = async <T>(
      part: keyof typeof failed,
      what: string,
      run: () => Promise<T | null>
    ): Promise<T | null> => {
      try {
        return await run();
      } catch (e: any) {
        failed[part] = true;
        const message = `${what}: ${e?.message || 'Cloudflare request failed'}`;
        errors.push(message);
        this.logger.warn(`edge cloudflare read failed, ${message}`);
        return null;
      }
    };

    const [zone, quota, fallbackOrigin] = await Promise.all([
      settle('zone', 'zone', async () => {
        const r = await this.get<any>(token, zonePath);
        if (!r) return null;
        return {
          id: String(r.id ?? zoneId),
          name: String(r.name ?? ''),
          plan: String(r.plan?.name ?? r.plan?.legacy_id ?? '')
        } satisfies CloudflareZone;
      }),
      settle('quota', 'custom hostname quota', async () => {
        const r = await this.get<any>(token, `${zonePath}/custom_hostnames/quota`);
        if (!r) return null;
        const q = r.quota ?? r;
        return {
          allocated: num(q.allocated),
          used: num(q.used),
          hardCap: num(q.hard_cap ?? q.hardCap)
        } satisfies CloudflareQuota;
      }),
      settle('fallbackOrigin', 'fallback origin', async () => {
        const r = await this.get<any>(token, `${zonePath}/custom_hostnames/fallback_origin`);
        if (!r?.origin) return null;
        return {
          host: String(r.origin),
          status: String(r.status ?? 'unknown')
        } satisfies CloudflareFallbackOrigin;
      })
    ]);

    return { zone, quota, fallbackOrigin, failed, errors, fetchedAt: Date.now() };
  }

  private async get<T>(token: string, path: string): Promise<T | null> {
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
    } catch (e: any) {
      throw new Error(`couldn't reach Cloudflare (${e?.name || 'network error'})`);
    }
    if (response.status === 404) return null;
    const payload = (await response.json().catch(() => null)) as any;
    if (!response.ok || !payload?.success) {
      const detail = Array.isArray(payload?.errors)
        ? payload.errors
            .map((e: any) => e?.message)
            .filter(Boolean)
            .join('; ')
        : '';
      throw new Error(detail || `Cloudflare answered HTTP ${response.status}`);
    }
    return (payload.result ?? null) as T | null;
  }
}

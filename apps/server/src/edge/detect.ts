import { promises as dnsPromises } from 'dns';
import { request as httpsRequest } from 'https';
import { isIP } from 'net';
import ipaddr from 'ipaddr.js';
import { isCloudflareAddress, isCollapsedAddress } from '../auth/client-ip';
import type { EdgeKind, EdgeOrigin, EdgePath, EdgeRecordHint } from './edge.types';
import type { DomainFacts } from './policy';

export interface DnsLookup {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
  resolveCname?(host: string): Promise<string[]>;
}

export interface Answers {
  addresses: string[];
  failed: boolean;
  error: string | null;
}

const EMPTY_ANSWER_CODES = new Set(['ENOTFOUND', 'ENODATA']);
const MAX_CHAIN = 8;

export const DNS_TIMEOUT_MS = 3_000;
export const PROBE_TIMEOUT_MS = 4_000;
export const EDGE_PROBE_PATH = '/.well-known/orchard-edge';

export function systemDns(timeoutMs = DNS_TIMEOUT_MS): DnsLookup {
  const resolver = new dnsPromises.Resolver({ timeout: timeoutMs, tries: 2 });
  return {
    resolve4: (host) => resolver.resolve4(host),
    resolve6: (host) => resolver.resolve6(host),
    resolveCname: (host) => resolver.resolveCname(host)
  };
}

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '');
}

const PLAIN_HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

export function isPlainHost(host: string): boolean {
  return PLAIN_HOST.test(host);
}

function canonicalIp(value: string): string {
  try {
    return ipaddr.process(value).toString();
  } catch {
    return value.toLowerCase();
  }
}

async function family(
  resolve: (host: string) => Promise<string[]>,
  host: string
): Promise<{ addresses: string[]; error: string | null }> {
  try {
    return { addresses: await resolve(host), error: null };
  } catch (e: any) {
    if (EMPTY_ANSWER_CODES.has(e?.code)) return { addresses: [], error: null };
    return { addresses: [], error: String(e?.code || e?.message || 'lookup failed') };
  }
}

export async function lookupHost(host: string, dns: DnsLookup): Promise<Answers> {
  const name = normalizeHost(host);
  if (isIP(name)) return { addresses: [name], failed: false, error: null };
  if (!name || name.includes('*')) {
    return { addresses: [], failed: true, error: 'not a resolvable hostname' };
  }
  const [v4, v6] = await Promise.all([
    family((h) => dns.resolve4(h), name),
    family((h) => dns.resolve6(h), name)
  ]);
  const error = v4.error ?? v6.error;
  return { addresses: [...v4.addresses, ...v6.addresses], failed: error !== null, error };
}

export async function cnameChain(
  host: string,
  dns: DnsLookup
): Promise<{ chain: string[]; failed: boolean }> {
  if (!dns.resolveCname) return { chain: [], failed: false };
  const chain: string[] = [];
  const seen = new Set<string>();
  let current = normalizeHost(host);
  for (let i = 0; i < MAX_CHAIN; i++) {
    if (seen.has(current)) break;
    seen.add(current);
    let targets: string[];
    try {
      targets = await dns.resolveCname(current);
    } catch (e: any) {
      if (EMPTY_ANSWER_CODES.has(e?.code)) break;
      return { chain, failed: true };
    }
    if (targets.length === 0) break;
    current = normalizeHost(targets[0]);
    chain.push(current);
  }
  return { chain, failed: false };
}

export async function originAddresses(
  targets: (string | null | undefined)[],
  dns: DnsLookup
): Promise<Answers> {
  const names = [...new Set(targets.map((t) => normalizeHost(t || '')).filter(Boolean))];
  const results = await Promise.all(names.map((name) => lookupHost(name, dns)));
  const addresses = [...new Set(results.flatMap((r) => r.addresses))];
  const failure = results.find((r) => r.failed);
  return { addresses, failed: Boolean(failure), error: failure?.error ?? null };
}

const VERCEL_NAME = /(^|\.)(vercel-dns(-\d+)?\.com|vercel\.app|vercel-dns\.net)$/;

export function isVercelName(name: string): boolean {
  return VERCEL_NAME.test(normalizeHost(name));
}

export function classifyPath(answers: Answers, origin: Answers, chain: string[] = []): EdgePath {
  if (answers.addresses.length === 0) return answers.failed ? 'unknown' : 'unresolved';
  if (answers.addresses.some((a) => isCloudflareAddress(a))) return 'cloudflare';
  const known = new Set(origin.addresses.map(canonicalIp));
  if (answers.addresses.some((a) => known.has(canonicalIp(a)))) return 'direct';
  if (chain.some(isVercelName)) return 'vercel';
  if (origin.failed || origin.addresses.length === 0) return 'unknown';
  return 'elsewhere';
}

export async function detectPath(
  host: string,
  origin: Answers,
  dns: DnsLookup
): Promise<{ path: EdgePath; error: string | null }> {
  const answers = await lookupHost(host, dns);
  const { chain } = await cnameChain(host, dns);
  const path = classifyPath(answers, origin, chain);
  const error =
    path === 'unknown' ? (answers.error ?? origin.error ?? 'origin addresses unknown') : null;
  return { path, error };
}

export interface ProbeResult {
  reached: boolean;
  status: number | null;
  cloudflare: boolean;
  vercel: boolean;
  via: string | null;
  ip: string | null;
  ms: number | null;
  error: string | null;
}

export type HttpProbe = (host: string, address: string, path: string) => Promise<ProbeResult>;

export function isProbeableAddress(address: string): boolean {
  if (isIP(address) === 0 || isCollapsedAddress(address)) return false;
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

export const httpsProbe: HttpProbe = (host, address, path) =>
  new Promise((resolve) => {
    const started = Date.now();
    const done = (r: Partial<ProbeResult>) =>
      resolve({
        reached: false,
        status: null,
        cloudflare: false,
        vercel: false,
        via: null,
        ip: null,
        ms: Date.now() - started,
        error: null,
        ...r
      });
    if (!isProbeableAddress(address)) {
      done({ error: 'not a public address' });
      return;
    }
    const req = httpsRequest(
      {
        host: address,
        port: 443,
        method: 'GET',
        path,
        servername: isIP(host) ? undefined : host,
        headers: { host, 'user-agent': 'orchard-edge-probe', accept: 'application/json' },
        rejectUnauthorized: false,
        timeout: PROBE_TIMEOUT_MS
      },
      (res) => {
        const headers = res.headers;
        const cloudflare = Boolean(headers['cf-ray']);
        const vercel = Boolean(headers['x-vercel-id']);
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (body.length < 2048) body += chunk;
        });
        res.on('end', () => {
          let via: string | null = null;
          let ip: string | null = null;
          if ((res.statusCode ?? 0) === 200) {
            try {
              const parsed = JSON.parse(body) as { via?: unknown; ip?: unknown };
              via = typeof parsed.via === 'string' ? parsed.via.slice(0, 32) : null;
              ip = typeof parsed.ip === 'string' ? parsed.ip.slice(0, 64) : null;
            } catch {
              via = null;
            }
          }
          done({
            reached: via !== null,
            status: res.statusCode ?? null,
            cloudflare,
            vercel,
            via,
            ip
          });
        });
        res.on('error', (e) => done({ error: e.message }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => done({ error: e.message }));
    req.end();
  });

export interface ZoneRecord {
  type: string;
  content: string;
  proxied: boolean;
}

export type ZoneRecordLookup = (host: string) => Promise<ZoneRecord | null | undefined>;

export interface FactsContext {
  dns: DnsLookup;
  origin: Answers;
  originNames: string[];
  probe: HttpProbe | null;
  zoneRecord: ZoneRecordLookup | null;
  kind: EdgeKind;
}

export interface DetectedFacts extends DomainFacts {
  chain: string[];
  definitive: boolean;
  error: string | null;
  probe: ProbeResult | null;
}

function chainHitsOrigin(chain: string[], originNames: string[]): boolean {
  const names = new Set(originNames.map(normalizeHost).filter(Boolean));
  return chain.some((name) => names.has(name));
}

async function recordOrigin(record: ZoneRecord, ctx: FactsContext): Promise<EdgeOrigin> {
  const content = normalizeHost(record.content);
  if (isVercelName(content)) return 'vercel';
  if (ctx.originNames.map(normalizeHost).includes(content)) return 'orchard';
  const answers = await lookupHost(content, ctx.dns);
  if (answers.failed) return 'unknown';
  const known = new Set(ctx.origin.addresses.map(canonicalIp));
  if (answers.addresses.some((a) => known.has(canonicalIp(a)))) return 'orchard';
  const { chain } = await cnameChain(content, ctx.dns);
  if (chain.some(isVercelName)) return 'vercel';
  if (chainHitsOrigin(chain, ctx.originNames)) return 'orchard';
  return answers.addresses.length > 0 ? 'other' : 'unknown';
}

export async function detectFacts(host: string, ctx: FactsContext): Promise<DetectedFacts> {
  const name = normalizeHost(host);
  const [answers, chainResult] = await Promise.all([
    lookupHost(name, ctx.dns),
    cnameChain(name, ctx.dns)
  ]);
  const chain = chainResult.chain;
  const path = classifyPath(answers, ctx.origin, chain);

  let probe: ProbeResult | null = null;
  const target = answers.addresses.find(isProbeableAddress);
  if (ctx.probe && target && path !== 'unresolved') {
    probe = await ctx.probe(name, target, EDGE_PROBE_PATH);
  }

  const seenCloudflare = path === 'cloudflare' || Boolean(probe?.cloudflare);
  const seenVercel = path === 'vercel' || chain.some(isVercelName) || Boolean(probe?.vercel);

  let origin: EdgeOrigin = 'unknown';
  let lookupFailed = answers.failed && answers.addresses.length === 0;
  let record: ZoneRecord | null = null;
  if (path === 'cloudflare' && ctx.zoneRecord) {
    try {
      record = (await ctx.zoneRecord(name)) ?? null;
    } catch {
      lookupFailed = true;
    }
  }
  if (path === 'direct') origin = 'orchard';
  else if (seenVercel) origin = 'vercel';
  else if (record) {
    origin = await recordOrigin(record, ctx);
    if (origin === 'unknown') lookupFailed = true;
  } else if (chainHitsOrigin(chain, ctx.originNames)) origin = 'orchard';
  else if (!lookupFailed && probe?.reached) origin = 'orchard';
  else if (path === 'elsewhere') origin = 'other';

  const definitive = path !== 'unknown' && !chainResult.failed && !lookupFailed;
  const error =
    path === 'unknown'
      ? (answers.error ?? ctx.origin.error ?? 'origin addresses unknown')
      : chainResult.failed
        ? 'CNAME lookup failed'
        : lookupFailed
          ? 'could not read where this record points'
          : null;

  return {
    path,
    origin,
    seenCloudflare,
    seenVercel,
    kind: ctx.kind,
    chain,
    definitive,
    error,
    probe
  };
}

export interface KindContext {
  zoneName: string | null;
  zoneKnown: boolean;
  fallbackActive: boolean;
  fallbackKnown: boolean;
}

export function inZone(host: string, zoneName: string | null): boolean {
  if (!zoneName) return false;
  const name = normalizeHost(host);
  const zone = normalizeHost(zoneName);
  return name === zone || name.endsWith(`.${zone}`);
}

export function edgeKind(host: string, ctx: KindContext, stored: EdgeKind | null = null): EdgeKind {
  if (ctx.zoneKnown && inZone(host, ctx.zoneName)) return 'zone';
  if (!ctx.zoneKnown || !ctx.fallbackKnown) return stored ?? 'unsupported';
  return ctx.fallbackActive ? 'saas' : 'unsupported';
}

export interface RecordContext {
  zoneName: string | null;
  edgeTarget: string | null;
  directTarget: string | null;
}

export const HACKCLUB_ZONE = 'hackclub.com';

export function recordHints(
  host: string,
  kind: EdgeKind,
  isAutoGenerated: boolean,
  ctx: RecordContext
): { toCloudflare: EdgeRecordHint | null; toDirect: EdgeRecordHint | null } {
  const name = normalizeHost(host);
  const direct = ctx.directTarget ? normalizeHost(ctx.directTarget) : null;
  const edge = ctx.edgeTarget ? normalizeHost(ctx.edgeTarget) : null;

  if (kind === 'zone') {
    const where =
      ctx.zoneName && normalizeHost(ctx.zoneName) === HACKCLUB_ZONE ? 'hackclub-dns' : 'your-dns';
    return {
      toCloudflare: direct ? { type: 'CNAME', name, value: direct, proxied: true, where } : null,
      toDirect: direct ? { type: 'CNAME', name, value: direct, proxied: false, where } : null
    };
  }

  const where = isAutoGenerated ? 'instance-admin' : 'your-dns';
  return {
    toCloudflare:
      kind === 'saas' && edge ? { type: 'CNAME', name, value: edge, proxied: null, where } : null,
    toDirect: direct ? { type: 'CNAME', name, value: direct, proxied: null, where } : null
  };
}

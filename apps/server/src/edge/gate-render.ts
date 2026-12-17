import { createHash } from 'crypto';
import { CLOUDFLARE_RANGES } from '../auth/client-ip';
import { isPlainHost, normalizeHost } from './detect';
import type { EdgeProvider, LockMode } from './edge.types';

export const GATE_KEYS = [
  'lock-cloudflare',
  'observe-cloudflare',
  'lock-vercel',
  'observe-vercel',
  'vercel-hosts',
  'vercel.map',
  'cloudflare-ips'
] as const;

export type GateKey = (typeof GATE_KEYS)[number];
export type GateData = Record<GateKey, string>;

export interface GateRow {
  host: string;
  provider: EdgeProvider;
  appliedProvider: EdgeProvider | null;
  lockMode: LockMode;
}

export interface GateVercel {
  originHost: string;
  tokenHash: string;
  domains: { host: string; lockMode: LockMode }[];
}

const LOCK_RANK: Record<LockMode, number> = { off: 0, observe: 1, enforce: 2 };

export const ADD_BATCH_MS = 10 * 60_000;
export const MAX_RELOADS_PER_HOUR = 6;
const HOUR_MS = 60 * 60_000;
const HASH = /^[0-9a-f]{64}$/;

function lines(values: Iterable<string>): string {
  const sorted = [...new Set(values)].sort();
  return sorted.length ? `${sorted.join('\n')}\n` : '';
}

export function renderGate(rows: GateRow[], vercel: GateVercel[], killSwitch: boolean): GateData {
  const lockCf = new Set<string>();
  const observeCf = new Set<string>();
  const lockVercel = new Set<string>();
  const observeVercel = new Set<string>();
  const vercelHosts = new Set<string>();
  const vercelMap = new Map<string, string>();

  const place = (host: string, lock: LockMode, enforce: Set<string>, observe: Set<string>) => {
    if (lock === 'enforce' && !killSwitch) enforce.add(host);
    else if (lock !== 'off') observe.add(host);
  };

  for (const row of rows) {
    const host = normalizeHost(row.host);
    if (!isPlainHost(host)) continue;
    if (row.provider === 'cloudflare' && row.appliedProvider === 'cloudflare') {
      place(host, row.lockMode, lockCf, observeCf);
    }
  }

  for (const project of vercel) {
    const origin = normalizeHost(project.originHost);
    if (!isPlainHost(origin) || !HASH.test(project.tokenHash)) continue;
    const domains = project.domains
      .map((d) => ({ host: normalizeHost(d.host), lockMode: d.lockMode }))
      .filter((d) => isPlainHost(d.host));
    if (domains.length === 0) continue;
    vercelMap.set(origin, project.tokenHash);
    vercelHosts.add(origin);
    let strongest: LockMode = 'off';
    for (const d of domains) {
      vercelHosts.add(d.host);
      vercelMap.set(d.host, project.tokenHash);
      place(d.host, d.lockMode, lockVercel, observeVercel);
      if (LOCK_RANK[d.lockMode] > LOCK_RANK[strongest]) strongest = d.lockMode;
    }
    place(origin, strongest, lockVercel, observeVercel);
  }

  for (const host of [...lockVercel, ...observeVercel, ...vercelHosts]) {
    lockCf.delete(host);
    observeCf.delete(host);
  }

  const map = [...vercelMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([h, hash]) => `${h} ${hash}`);

  return {
    'lock-cloudflare': lines(lockCf),
    'observe-cloudflare': lines(observeCf),
    'lock-vercel': lines(lockVercel),
    'observe-vercel': lines(observeVercel),
    'vercel-hosts': lines(vercelHosts),
    'vercel.map': map.length ? `${map.join('\n')}\n` : '',
    'cloudflare-ips': lines(CLOUDFLARE_RANGES)
  };
}

export function gateHash(data: GateData): string {
  const h = createHash('sha256');
  for (const key of GATE_KEYS) h.update(`${key}\0${data[key]}\0`);
  return h.digest('hex');
}

function entries(text: string | undefined): Set<string> {
  return new Set((text ?? '').split('\n').filter(Boolean));
}

export function loosens(prev: GateData | null, next: GateData): boolean {
  if (!prev) return false;
  for (const key of ['lock-cloudflare', 'lock-vercel'] as const) {
    const before = entries(prev[key]);
    const after = entries(next[key]);
    for (const host of before) if (!after.has(host)) return true;
  }
  const beforeMap = entries(prev['vercel.map']);
  const afterMap = entries(next['vercel.map']);
  for (const line of beforeMap) if (!afterMap.has(line)) return true;
  return false;
}

export interface GateDecisionInput {
  prev: GateData | null;
  next: GateData;
  prevHash: string | null;
  lastAppliedAt: Date | null;
  reloads: Date[];
  now: Date;
}

export type GateDecision =
  | { apply: true; reason: 'first' | 'loosen' | 'batch' }
  | { apply: false; reason: 'same' | 'waiting' | 'capped' };

export function decideGate(input: GateDecisionInput): GateDecision {
  const nextHash = gateHash(input.next);
  if (nextHash === input.prevHash) return { apply: false, reason: 'same' };
  if (!input.prevHash) return { apply: true, reason: 'first' };
  if (loosens(input.prev, input.next)) return { apply: true, reason: 'loosen' };
  const recent = input.reloads.filter((t) => input.now.getTime() - t.getTime() < HOUR_MS);
  if (recent.length >= MAX_RELOADS_PER_HOUR) return { apply: false, reason: 'capped' };
  const since = input.lastAppliedAt
    ? input.now.getTime() - input.lastAppliedAt.getTime()
    : Infinity;
  if (since < ADD_BATCH_MS) return { apply: false, reason: 'waiting' };
  return { apply: true, reason: 'batch' };
}

export function recentReloads(reloads: Date[], now: Date): Date[] {
  return reloads.filter((t) => now.getTime() - t.getTime() < HOUR_MS);
}

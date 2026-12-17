import { normalizeHost } from './detect';
import type { EdgePresets, RateLimitTier } from './edge.types';

export const ORCHARD_RULE_PREFIX = 'orchard_';
export const CUSTOM_PHASE = 'http_request_firewall_custom';
export const RATELIMIT_PHASE = 'http_ratelimit';

export const RATE_LIMITS: Record<Exclude<RateLimitTier, 'off'>, number> = {
  standard: 600,
  strict: 120
};

export interface AppRules {
  deploymentId: string;
  hosts: string[];
  presets: EdgePresets;
}

export interface RuleSpec {
  ref: string;
  description: string;
  expression: string;
  action: 'managed_challenge' | 'block';
  enabled: boolean;
  ratelimit?: {
    characteristics: string[];
    period: number;
    requests_per_period: number;
    mitigation_timeout: number;
  };
}

export interface BuiltRules {
  custom: RuleSpec[];
  ratelimit: RuleSpec[];
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function ruleRef(deploymentId: string, kind: string): string {
  return `${ORCHARD_RULE_PREFIX}${deploymentId.replace(/-/g, '')}_${kind}`;
}

export function isOrchardRef(ref: string | undefined | null): boolean {
  return typeof ref === 'string' && ref.startsWith(ORCHARD_RULE_PREFIX);
}

function scope(hosts: string[], allow: string[]): string {
  const set = hosts.map((h) => quote(normalizeHost(h))).join(' ');
  const base = `http.host in {${set}}`;
  return allow.length > 0 ? `(${base} and not ip.src in {${allow.join(' ')}})` : `(${base})`;
}

export function buildCloudflareRules(apps: AppRules[], killSwitch: boolean): BuiltRules {
  const custom: RuleSpec[] = [];
  const ratelimit: RuleSpec[] = [];
  for (const app of apps) {
    const hosts = [
      ...new Set(app.hosts.map(normalizeHost).filter((h) => h && !h.includes('*')))
    ].sort();
    if (hosts.length === 0) continue;
    const p = app.presets;
    const where = scope(hosts, p.ipAllow);
    const enabled = !killSwitch;
    const label = `Orchard ${app.deploymentId}`;
    if (p.ipDeny.length > 0) {
      custom.push({
        ref: ruleRef(app.deploymentId, 'ip_deny'),
        description: `${label}: blocked IPs`,
        expression: `${where} and ip.src in {${p.ipDeny.join(' ')}}`,
        action: 'block',
        enabled
      });
    }
    if (p.blockCountries.length > 0) {
      custom.push({
        ref: ruleRef(app.deploymentId, 'countries'),
        description: `${label}: blocked countries`,
        expression: `${where} and ip.src.country in {${p.blockCountries.map(quote).join(' ')}}`,
        action: 'block',
        enabled
      });
    }
    if (p.attackMode) {
      custom.push({
        ref: ruleRef(app.deploymentId, 'attack'),
        description: `${label}: attack mode`,
        expression: where,
        action: 'managed_challenge',
        enabled
      });
    } else if (p.botChallenge) {
      custom.push({
        ref: ruleRef(app.deploymentId, 'bots'),
        description: `${label}: challenge bots`,
        expression: `${where} and cf.bot_management.score lt 30 and not cf.bot_management.verified_bot`,
        action: 'managed_challenge',
        enabled
      });
    }
    if (p.rateLimit !== 'off') {
      ratelimit.push({
        ref: ruleRef(app.deploymentId, 'rate'),
        description: `${label}: rate limit (${p.rateLimit})`,
        expression: where,
        action: 'block',
        enabled,
        ratelimit: {
          characteristics: ['ip.src', 'cf.colo.id'],
          period: 60,
          requests_per_period: RATE_LIMITS[p.rateLimit],
          mitigation_timeout: 60
        }
      });
    }
  }
  return { custom, ratelimit };
}

export interface ExistingRule {
  id: string;
  ref?: string;
  description?: string;
  expression?: string;
  action?: string;
  enabled?: boolean;
  ratelimit?: RuleSpec['ratelimit'];
}

export interface RulePlan {
  add: RuleSpec[];
  update: { id: string; spec: RuleSpec }[];
  remove: string[];
}

function same(existing: ExistingRule, spec: RuleSpec): boolean {
  if (existing.expression !== spec.expression) return false;
  if (existing.action !== spec.action) return false;
  if ((existing.enabled ?? true) !== spec.enabled) return false;
  if (existing.description !== spec.description) return false;
  if (spec.ratelimit) {
    const r = existing.ratelimit;
    if (!r) return false;
    if (r.period !== spec.ratelimit.period) return false;
    if (r.requests_per_period !== spec.ratelimit.requests_per_period) return false;
    if (r.mitigation_timeout !== spec.ratelimit.mitigation_timeout) return false;
    if (
      [...(r.characteristics ?? [])].sort().join(',') !==
      [...spec.ratelimit.characteristics].sort().join(',')
    ) {
      return false;
    }
  }
  return true;
}

export function planRules(existing: ExistingRule[], desired: RuleSpec[]): RulePlan {
  const mine = existing.filter((r) => isOrchardRef(r.ref));
  const byRef = new Map(mine.map((r) => [r.ref as string, r]));
  const wanted = new Set(desired.map((d) => d.ref));
  const plan: RulePlan = { add: [], update: [], remove: [] };
  for (const spec of desired) {
    const current = byRef.get(spec.ref);
    if (!current) plan.add.push(spec);
    else if (!same(current, spec)) plan.update.push({ id: current.id, spec });
  }
  for (const rule of mine) {
    if (!wanted.has(rule.ref as string)) plan.remove.push(rule.id);
  }
  return plan;
}

import { normalizeHost } from './detect';
import type { EdgePresets } from './edge.types';
import { RATE_LIMITS } from './cloudflare-rules';

export interface VercelCondition {
  type: string;
  op: string;
  value: string | string[];
  neg?: boolean;
}

export interface VercelRule {
  name: string;
  description: string;
  active: boolean;
  conditionGroup: { conditions: VercelCondition[] }[];
  action: {
    mitigate: {
      action: 'deny' | 'challenge' | 'rate_limit';
      rateLimit?: {
        algo: 'fixed_window';
        window: number;
        limit: number;
        keys: string[];
        action: 'deny';
      };
      actionDuration?: string | null;
    };
  };
}

export interface VercelFirewall {
  firewallEnabled: boolean;
  rules: VercelRule[];
  ips: never[];
  managedRules: {
    owasp: { active: boolean; action: 'deny' };
    bot_protection: { active: boolean; action: 'challenge' };
  };
}

export function buildVercelFirewall(
  hosts: string[],
  presets: EdgePresets,
  killSwitch: boolean
): VercelFirewall {
  const live = [...new Set(hosts.map(normalizeHost).filter((h) => h && !h.includes('*')))].sort();
  const on = !killSwitch && live.length > 0;
  const base: VercelCondition[] = [{ type: 'host', op: 'inc', value: live }];
  if (presets.ipAllow.length > 0) {
    base.push({ type: 'ip_address', op: 'inc', value: presets.ipAllow, neg: true });
  }
  const rules: VercelRule[] = [];
  const rule = (
    name: string,
    extra: VercelCondition[],
    mitigate: VercelRule['action']['mitigate']
  ): VercelRule => ({
    name,
    description: 'Managed by Orchard',
    active: on,
    conditionGroup: [{ conditions: [...base, ...extra] }],
    action: { mitigate }
  });

  if (live.length > 0) {
    if (presets.ipDeny.length > 0) {
      rules.push(
        rule('Orchard: blocked IPs', [{ type: 'ip_address', op: 'inc', value: presets.ipDeny }], {
          action: 'deny'
        })
      );
    }
    if (presets.blockCountries.length > 0) {
      rules.push(
        rule(
          'Orchard: blocked countries',
          [{ type: 'geo_country', op: 'inc', value: presets.blockCountries }],
          {
            action: 'deny'
          }
        )
      );
    }
    if (presets.attackMode) {
      rules.push(rule('Orchard: attack mode', [], { action: 'challenge' }));
    }
    if (presets.rateLimit !== 'off') {
      rules.push(
        rule('Orchard: rate limit', [], {
          action: 'rate_limit',
          rateLimit: {
            algo: 'fixed_window',
            window: 60,
            limit: RATE_LIMITS[presets.rateLimit],
            keys: ['ip'],
            action: 'deny'
          },
          actionDuration: '1m'
        })
      );
    }
  }

  return {
    firewallEnabled: true,
    rules,
    ips: [],
    managedRules: {
      owasp: { active: on && presets.managedWaf, action: 'deny' },
      bot_protection: {
        active: on && presets.botChallenge && !presets.attackMode,
        action: 'challenge'
      }
    }
  };
}

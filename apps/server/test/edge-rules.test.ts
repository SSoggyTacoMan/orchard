import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCloudflareRules,
  isOrchardRef,
  planRules,
  ruleRef,
  type ExistingRule
} from '../src/edge/cloudflare-rules';
import { buildVercelFirewall } from '../src/edge/vercel-firewall';
import { DEFAULT_PRESETS, type EdgePresets } from '../src/edge/edge.types';

const DEP = '0f8fad5b-d9cb-469f-a165-70867728950e';

function presets(p: Partial<EdgePresets> = {}): EdgePresets {
  return { ...DEFAULT_PRESETS, ...p };
}

test('cloudflare: defaults produce no rules', () => {
  const built = buildCloudflareRules(
    [{ deploymentId: DEP, hosts: ['a.example.com'], presets: presets() }],
    false
  );
  assert.deepEqual(built, { custom: [], ratelimit: [] });
});

test('cloudflare: every rule is scoped to the app hosts and owned by orchard', () => {
  const built = buildCloudflareRules(
    [
      {
        deploymentId: DEP,
        hosts: ['B.example.com.', 'a.example.com', '*.wild.example.com'],
        presets: presets({
          attackMode: true,
          blockCountries: ['KP'],
          ipDeny: ['192.0.2.1'],
          rateLimit: 'standard'
        })
      }
    ],
    false
  );
  const all = [...built.custom, ...built.ratelimit];
  assert.equal(all.length, 4);
  for (const rule of all) {
    assert.ok(
      rule.expression.startsWith('(http.host in {"a.example.com" "b.example.com"})'),
      rule.expression
    );
    assert.ok(isOrchardRef(rule.ref));
    assert.ok(rule.ref.includes(DEP.replace(/-/g, '')));
    assert.equal(rule.enabled, true);
  }
  assert.equal(built.ratelimit[0].ratelimit?.requests_per_period, 600);
  assert.match(
    built.custom.find((r) => r.ref.endsWith('countries'))!.expression,
    /ip\.src\.country in \{"KP"\}/
  );
});

test('cloudflare: allowed IPs are an exemption inside each rule, never a skip', () => {
  const built = buildCloudflareRules(
    [
      {
        deploymentId: DEP,
        hosts: ['a.example.com'],
        presets: presets({ attackMode: true, ipAllow: ['198.51.100.0/24'] })
      }
    ],
    false
  );
  assert.equal(
    built.custom[0].expression,
    '(http.host in {"a.example.com"} and not ip.src in {198.51.100.0/24})'
  );
  assert.notEqual(built.custom[0].action, 'skip' as never);
});

test('cloudflare: attack mode wins over bot challenge, kill switch disables everything', () => {
  const both = buildCloudflareRules(
    [
      {
        deploymentId: DEP,
        hosts: ['a.example.com'],
        presets: presets({ attackMode: true, botChallenge: true })
      }
    ],
    false
  );
  assert.deepEqual(
    both.custom.map((r) => r.ref),
    [ruleRef(DEP, 'attack')]
  );
  const bots = buildCloudflareRules(
    [{ deploymentId: DEP, hosts: ['a.example.com'], presets: presets({ botChallenge: true }) }],
    false
  );
  assert.match(
    bots.custom[0].expression,
    /cf\.bot_management\.score lt 30 and not cf\.bot_management\.verified_bot/
  );
  const killed = buildCloudflareRules(
    [
      {
        deploymentId: DEP,
        hosts: ['a.example.com'],
        presets: presets({ attackMode: true, rateLimit: 'strict' })
      }
    ],
    true
  );
  assert.ok([...killed.custom, ...killed.ratelimit].every((r) => r.enabled === false));
});

test('cloudflare: an app with no live hosts gets no rules', () => {
  assert.deepEqual(
    buildCloudflareRules(
      [{ deploymentId: DEP, hosts: [], presets: presets({ attackMode: true }) }],
      false
    ),
    { custom: [], ratelimit: [] }
  );
});

test('plan: only orchard rules are ever added, changed or removed', () => {
  const hq: ExistingRule[] = [
    { id: 'hq1', ref: 'hq_block_scanners', expression: 'true', action: 'block', enabled: true },
    { id: 'hq2', expression: 'ip.src in $hq_servers', action: 'skip', enabled: true }
  ];
  const desired = buildCloudflareRules(
    [
      {
        deploymentId: DEP,
        hosts: ['a.example.com'],
        presets: presets({ attackMode: true, ipDeny: ['192.0.2.1'] })
      }
    ],
    false
  ).custom;
  const first = planRules(hq, desired);
  assert.equal(first.add.length, 2);
  assert.deepEqual(first.update, []);
  assert.deepEqual(first.remove, []);

  const existing: ExistingRule[] = [
    ...hq,
    { id: 'o1', ...desired[0] },
    { id: 'o2', ...desired[1], expression: 'stale' },
    { id: 'o3', ref: ruleRef(DEP, 'countries'), expression: 'old', action: 'block', enabled: true }
  ];
  const next = planRules(existing, desired);
  assert.deepEqual(next.add, []);
  assert.deepEqual(
    next.update.map((u) => u.id),
    ['o2']
  );
  assert.deepEqual(next.remove, ['o3']);

  const clear = planRules(existing, []);
  assert.deepEqual(clear.remove.sort(), ['o1', 'o2', 'o3']);
});

test('vercel: firewall scopes rules to live hosts and maps managed rulesets', () => {
  const fw = buildVercelFirewall(
    ['www.example.com', 'shop.example.com'],
    presets({
      managedWaf: true,
      botChallenge: true,
      blockCountries: ['KP'],
      ipAllow: ['198.51.100.0/24'],
      rateLimit: 'strict'
    }),
    false
  );
  assert.equal(fw.firewallEnabled, true);
  assert.deepEqual(fw.managedRules, {
    owasp: { active: true, action: 'deny' },
    bot_protection: { active: true, action: 'challenge' }
  });
  for (const rule of fw.rules) {
    assert.deepEqual(rule.conditionGroup[0].conditions[0], {
      type: 'host',
      op: 'inc',
      value: ['shop.example.com', 'www.example.com']
    });
    assert.deepEqual(rule.conditionGroup[0].conditions[1], {
      type: 'ip_address',
      op: 'inc',
      value: ['198.51.100.0/24'],
      neg: true
    });
  }
  const rate = fw.rules.find((r) => r.action.mitigate.action === 'rate_limit');
  assert.deepEqual(rate?.action.mitigate.rateLimit, {
    algo: 'fixed_window',
    window: 60,
    limit: 120,
    keys: ['ip'],
    action: 'deny'
  });
});

test('vercel: kill switch or no live hosts turns every rule and managed ruleset off', () => {
  const p = presets({ managedWaf: true, botChallenge: true, attackMode: true });
  const killed = buildVercelFirewall(['www.example.com'], p, true);
  assert.ok(killed.rules.every((r) => r.active === false));
  assert.equal(killed.managedRules.owasp.active, false);
  assert.equal(killed.managedRules.bot_protection.active, false);
  const paused = buildVercelFirewall([], p, false);
  assert.deepEqual(paused.rules, []);
  assert.equal(paused.managedRules.owasp.active, false);
});

test('hostile hostnames never reach Cloudflare expressions or Vercel rules', () => {
  const built = buildCloudflareRules(
    [
      {
        deploymentId: DEP,
        hosts: ['ok.example.com', 'x"} or true or {"y.com', 'a b.com'],
        presets: presets({ attackMode: true })
      }
    ],
    false
  );
  assert.equal(built.custom[0].expression, '(http.host in {"ok.example.com"})');
  const fw = buildVercelFirewall(
    ['ok.example.com', 'x"y.com'],
    presets({ attackMode: true }),
    false
  );
  assert.deepEqual(fw.rules[0].conditionGroup[0].conditions[0].value, ['ok.example.com']);
});

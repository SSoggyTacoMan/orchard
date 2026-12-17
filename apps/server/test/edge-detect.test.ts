import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPath,
  detectPath,
  edgeKind,
  lookupHost,
  originAddresses,
  recordHints,
  type DnsLookup,
  type KindContext
} from '../src/edge/detect';
import { selectGate, guessedGate } from '../src/edge/gate';
import { mergePresets, parsePresetsPatch } from '../src/edge/presets';
import { DEFAULT_PRESETS } from '../src/edge/edge.types';

function dnsError(code: string): Error {
  return Object.assign(new Error(`query failed ${code}`), { code });
}

type Answer = string[] | string;

function fakeDns(table: Record<string, { v4?: Answer; v6?: Answer }>): DnsLookup {
  const answer = (value: Answer | undefined) => {
    if (value === undefined) return Promise.reject(dnsError('ENODATA'));
    if (typeof value === 'string') return Promise.reject(dnsError(value));
    return Promise.resolve(value);
  };
  return {
    resolve4: (host) =>
      table[host] ? answer(table[host].v4) : Promise.reject(dnsError('ENOTFOUND')),
    resolve6: (host) =>
      table[host] ? answer(table[host].v6) : Promise.reject(dnsError('ENOTFOUND'))
  };
}

const ORIGIN_IP = '203.0.113.10';

const dns = fakeDns({
  'a.ingress.example.net': { v4: [ORIGIN_IP] },
  'proxied.hackclub.com': { v4: ['104.21.3.4', '172.67.1.2'], v6: ['2606:4700:3030::6815:304'] },
  'direct.hackclub.com': { v4: [ORIGIN_IP] },
  'v6direct.example.org': { v6: ['2001:db8::1'] },
  'vercel.example.org': { v4: ['76.76.21.21'] },
  'empty.example.org': {},
  'flaky.example.org': { v4: 'ETIMEOUT', v6: 'ETIMEOUT' },
  'servfail.example.org': { v4: 'ESERVFAIL', v6: 'ENODATA' },
  'halfbroken.example.org': { v4: ['104.16.0.1'], v6: 'ETIMEOUT' }
});

async function origin(targets: string[] = ['a.ingress.example.net']) {
  return originAddresses(targets, dns);
}

test('answers in Cloudflare ranges are cloudflare, even beside other answers', async () => {
  const o = await origin();
  assert.equal((await detectPath('proxied.hackclub.com', o, dns)).path, 'cloudflare');
  assert.equal((await detectPath('halfbroken.example.org', o, dns)).path, 'cloudflare');
  assert.equal(
    classifyPath({ addresses: [ORIGIN_IP, '104.16.0.1'], failed: false, error: null }, o),
    'cloudflare'
  );
});

test('answers matching the origin are direct, including a public IP literal', async () => {
  const o = await origin();
  assert.equal((await detectPath('direct.hackclub.com', o, dns)).path, 'direct');
  const withIp = await origin(['a.ingress.example.net', '2001:0db8:0000::1']);
  assert.equal((await detectPath('v6direct.example.org', withIp, dns)).path, 'direct');
});

test('other answers are elsewhere', async () => {
  const o = await origin();
  assert.equal((await detectPath('vercel.example.org', o, dns)).path, 'elsewhere');
});

test('NXDOMAIN and empty answers are unresolved', async () => {
  const o = await origin();
  assert.equal((await detectPath('missing.example.org', o, dns)).path, 'unresolved');
  assert.equal((await detectPath('empty.example.org', o, dns)).path, 'unresolved');
});

test('a lookup failure is unknown, never unresolved', async () => {
  const o = await origin();
  const timeout = await detectPath('flaky.example.org', o, dns);
  assert.equal(timeout.path, 'unknown');
  assert.equal(timeout.error, 'ETIMEOUT');
  assert.equal((await detectPath('servfail.example.org', o, dns)).path, 'unknown');
  assert.equal((await detectPath('*.wild.example.org', o, dns)).path, 'unknown');
});

test('a non-Cloudflare answer is unknown when the origin itself could not be resolved', async () => {
  const broken = await origin(['flaky.example.org']);
  assert.equal(broken.failed, true);
  assert.equal((await detectPath('vercel.example.org', broken, dns)).path, 'unknown');
  assert.equal((await detectPath('proxied.hackclub.com', broken, dns)).path, 'cloudflare');
  const none = await origin([]);
  assert.equal((await detectPath('vercel.example.org', none, dns)).path, 'unknown');
});

test('lookupHost treats a thrown resolver as a failure', async () => {
  const throwing: DnsLookup = {
    resolve4: () => Promise.reject(new Error('socket hang up')),
    resolve6: () => Promise.reject(dnsError('ENODATA'))
  };
  const answers = await lookupHost('anything.example.org', throwing);
  assert.equal(answers.failed, true);
  assert.equal(classifyPath(answers, await origin()), 'unknown');
});

const known: KindContext = {
  zoneName: 'hackclub.com',
  zoneKnown: true,
  fallbackActive: true,
  fallbackKnown: true
};

test('kind: zone hosts, saas when the fallback origin is active, unsupported otherwise', () => {
  assert.equal(edgeKind('hackclub.com', known), 'zone');
  assert.equal(edgeKind('app.HackClub.com.', known), 'zone');
  assert.equal(edgeKind('nothackclub.com', known), 'saas');
  assert.equal(edgeKind('foo.k.hackclub.dev', known), 'saas');
  assert.equal(edgeKind('foo.k.hackclub.dev', { ...known, fallbackActive: false }), 'unsupported');
});

test('kind keeps the stored value while Cloudflare cannot be read', () => {
  const unread = { ...known, zoneKnown: false, zoneName: null };
  assert.equal(edgeKind('app.hackclub.com', unread, 'zone'), 'zone');
  assert.equal(edgeKind('app.hackclub.com', unread), 'unsupported');
  assert.equal(edgeKind('myapp.com', { ...known, fallbackKnown: false }, 'saas'), 'saas');
});

test('zone records: proxied toggle, hackclub-dns for hackclub.com', () => {
  const hints = recordHints('app.hackclub.com', 'zone', false, {
    zoneName: 'hackclub.com',
    edgeTarget: 'fallback.tier2.infra.hackclub.com',
    directTarget: 'a.ingress.tier2.infra.hackclub.com.'
  });
  assert.deepEqual(hints.toCloudflare, {
    type: 'CNAME',
    name: 'app.hackclub.com',
    value: 'a.ingress.tier2.infra.hackclub.com',
    proxied: true,
    where: 'hackclub-dns'
  });
  assert.deepEqual(hints.toDirect, { ...hints.toCloudflare, proxied: false });

  const other = recordHints('app.example.com', 'zone', false, {
    zoneName: 'example.com',
    edgeTarget: null,
    directTarget: 'origin.example.com'
  });
  assert.equal(other.toCloudflare?.where, 'your-dns');
});

test('saas records: edge and direct targets, instance-admin for generated hosts', () => {
  const ctx = {
    zoneName: 'hackclub.com',
    edgeTarget: 'fallback.tier2.infra.hackclub.com',
    directTarget: 'a.ingress.tier2.infra.hackclub.com'
  };
  const tenant = recordHints('myapp.com', 'saas', false, ctx);
  assert.deepEqual(tenant.toCloudflare, {
    type: 'CNAME',
    name: 'myapp.com',
    value: 'fallback.tier2.infra.hackclub.com',
    proxied: null,
    where: 'your-dns'
  });
  assert.deepEqual(tenant.toDirect, {
    type: 'CNAME',
    name: 'myapp.com',
    value: 'a.ingress.tier2.infra.hackclub.com',
    proxied: null,
    where: 'your-dns'
  });
  const generated = recordHints('foo.k.hackclub.dev', 'saas', true, ctx);
  assert.equal(generated.toCloudflare?.where, 'instance-admin');
  assert.equal(generated.toDirect?.where, 'instance-admin');
});

test('records are null without a target, and unsupported hosts get no Cloudflare record', () => {
  const none = recordHints('myapp.com', 'saas', false, {
    zoneName: null,
    edgeTarget: null,
    directTarget: null
  });
  assert.deepEqual(none, { toCloudflare: null, toDirect: null });
  const unsupported = recordHints('myapp.com', 'unsupported', false, {
    zoneName: null,
    edgeTarget: 'fallback.example.com',
    directTarget: 'origin.example.com'
  });
  assert.equal(unsupported.toCloudflare, null);
  assert.equal(unsupported.toDirect?.value, 'origin.example.com');
});

test('only haproxy can lock or check Vercel tokens', () => {
  assert.deepEqual(selectGate('haproxy').supports(), { mtls: true, header: true, observe: true });
  assert.deepEqual(selectGate('traefik').supports(), {
    mtls: false,
    header: false,
    observe: false
  });
  assert.deepEqual(selectGate('none').supports(), { mtls: false, header: false, observe: false });
});

test('gate adapter follows the ingress class unless overridden', () => {
  assert.equal(guessedGate({ K8S_INGRESS_CLASS: 'traefik' }).id, 'traefik');
  assert.equal(guessedGate({ K8S_INGRESS_CLASS: 'haproxy-tenant' }).id, 'haproxy');
  assert.equal(guessedGate({}).id, 'haproxy');
  assert.equal(guessedGate({ K8S_INGRESS_CLASS: 'nginx' }).id, 'none');
  assert.equal(selectGate('traefik', { K8S_INGRESS_CLASS: 'haproxy' }).id, 'traefik');
  assert.equal(selectGate('bogus', { K8S_INGRESS_CLASS: 'nginx' }).id, 'none');
});

test('presets: validated, normalized and merged', () => {
  const patch = parsePresetsPatch({
    attackMode: true,
    blockCountries: ['us', 'T1', 'US'],
    ipDeny: ['2001:0db8::1', '198.51.100.0/24']
  });
  assert.deepEqual(patch, {
    attackMode: true,
    blockCountries: ['US', 'T1'],
    ipDeny: ['2001:db8::1', '198.51.100.0/24']
  });
  const merged = mergePresets(DEFAULT_PRESETS, patch);
  assert.equal(merged.rateLimit, 'off');
  assert.equal(merged.attackMode, true);
  assert.throws(() => parsePresetsPatch({ rateLimit: 'turbo' }), /rateLimit/);
  assert.throws(() => parsePresetsPatch({ attackMode: 'yes' }), /attackMode/);
  assert.throws(() => parsePresetsPatch({ ipAllow: ['not-an-ip'] }), /isn't an IP/);
  assert.throws(() => parsePresetsPatch({ blockCountries: ['USA'] }), /country code/);
  assert.throws(() => parsePresetsPatch({ surprise: true }), /Unknown preset/);
  assert.throws(
    () => mergePresets(merged, parsePresetsPatch({ ipAllow: ['198.51.100.0/24'] })),
    /both allowed and blocked/
  );
});

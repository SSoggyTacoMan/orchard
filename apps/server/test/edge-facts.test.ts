import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cnameChain,
  detectFacts,
  isProbeableAddress,
  isVercelName,
  originAddresses,
  type DnsLookup,
  type FactsContext,
  type HttpProbe,
  type ProbeResult
} from '../src/edge/detect';
import {
  listReadiness,
  wildcardCandidates,
  originRuleExpression
} from '../src/edge/cloudflare-edge';
import { probeTarget } from '../src/edge/edge-probe.service';
import { firstPem, parseLeaf } from '../src/edge/edge-sync.service';
import { VercelApiError, vercelConfig } from '../src/edge/vercel.client';
import {
  NO_ORIGIN,
  deployedHash,
  domainRecords,
  isApex,
  tenantMessage,
  vercelProjectName
} from '../src/edge/edge-vercel-sync.service';

const ORIGIN = '46.225.195.181';

function dnsError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

function fakeDns(
  a: Record<string, string[] | string>,
  cname: Record<string, string[] | string> = {}
): DnsLookup {
  const pick = (table: Record<string, string[] | string>, host: string) => {
    const v = table[host];
    if (v === undefined) return Promise.reject(dnsError('ENOTFOUND'));
    if (typeof v === 'string') return Promise.reject(dnsError(v));
    return Promise.resolve(v);
  };
  return {
    resolve4: (h) => pick(a, h),
    resolve6: () => Promise.reject(dnsError('ENODATA')),
    resolveCname: (h) =>
      cname[h] === undefined ? Promise.reject(dnsError('ENODATA')) : pick(cname, h)
  };
}

const dns = fakeDns(
  {
    'a.ingress.example.net': [ORIGIN],
    'fallback.example.net': ['104.18.28.137'],
    'direct.example.com': [ORIGIN],
    'saas.example.com': ['104.18.28.137'],
    'vercel.example.com': ['76.76.21.142'],
    'cname.vercel-dns.com': ['76.76.21.142'],
    'vercel-a.example.com': ['66.33.60.66'],
    'proxied.hackclub.test': ['104.21.3.4'],
    'stacked.hackclub.test': ['104.21.3.5'],
    'flaky.example.com': 'ETIMEOUT',
    'other.example.com': ['198.51.100.7'],
    'private.example.com': ['10.0.0.5']
  },
  {
    'saas.example.com': ['fallback.example.net'],
    'vercel.example.com': ['cname.vercel-dns.com'],
    'cname-fail.example.com': 'ESERVFAIL'
  }
);

function probeStub(map: Record<string, Partial<ProbeResult>>): HttpProbe {
  return async (host) => ({
    reached: false,
    status: 404,
    cloudflare: false,
    vercel: false,
    via: null,
    ip: null,
    ms: 10,
    error: null,
    ...(map[host] ?? {})
  });
}

async function ctx(overrides: Partial<FactsContext> = {}): Promise<FactsContext> {
  return {
    dns,
    origin: await originAddresses(['a.ingress.example.net'], dns),
    originNames: ['a.ingress.example.net', 'fallback.example.net'],
    probe: null,
    zoneRecord: null,
    kind: 'saas',
    ...overrides
  };
}

test('vercel names and chains are recognised', async () => {
  assert.equal(isVercelName('cname.vercel-dns.com'), true);
  assert.equal(isVercelName('cname.vercel-dns-0.com.'), true);
  assert.equal(isVercelName('foo.vercel.app'), true);
  assert.equal(isVercelName('notvercel-dns.com.evil.com'), false);
  assert.deepEqual((await cnameChain('vercel.example.com', dns)).chain, ['cname.vercel-dns.com']);
  assert.equal((await cnameChain('cname-fail.example.com', dns)).failed, true);
});

test('facts: direct, SaaS through our fallback, and Vercel by CNAME', async () => {
  const direct = await detectFacts('direct.example.com', await ctx());
  assert.deepEqual([direct.path, direct.origin, direct.definitive], ['direct', 'orchard', true]);

  const saas = await detectFacts('saas.example.com', await ctx());
  assert.deepEqual([saas.path, saas.origin, saas.seenCloudflare], ['cloudflare', 'orchard', true]);

  const vercel = await detectFacts('vercel.example.com', await ctx());
  assert.deepEqual([vercel.path, vercel.origin, vercel.seenVercel], ['vercel', 'vercel', true]);
});

test('facts: an A record to Vercel is only caught by the probe header', async () => {
  const noProbe = await detectFacts('vercel-a.example.com', await ctx());
  assert.deepEqual(
    [noProbe.path, noProbe.origin, noProbe.seenVercel],
    ['elsewhere', 'other', false]
  );
  const probed = await detectFacts(
    'vercel-a.example.com',
    await ctx({ probe: probeStub({ 'vercel-a.example.com': { vercel: true } }) })
  );
  assert.deepEqual([probed.origin, probed.seenVercel], ['vercel', true]);
});

test('facts: a proxied zone record is resolved through the Cloudflare record', async () => {
  const toOrchard = await detectFacts(
    'proxied.hackclub.test',
    await ctx({
      kind: 'zone',
      zoneRecord: async () => ({ type: 'CNAME', content: 'a.ingress.example.net', proxied: true })
    })
  );
  assert.deepEqual(
    [toOrchard.path, toOrchard.origin, toOrchard.definitive],
    ['cloudflare', 'orchard', true]
  );

  const toVercel = await detectFacts(
    'proxied.hackclub.test',
    await ctx({
      kind: 'zone',
      zoneRecord: async () => ({ type: 'CNAME', content: 'cname.vercel-dns.com', proxied: true })
    })
  );
  assert.equal(toVercel.origin, 'vercel');

  const toOther = await detectFacts(
    'proxied.hackclub.test',
    await ctx({
      kind: 'zone',
      zoneRecord: async () => ({ type: 'A', content: '198.51.100.7', proxied: true })
    })
  );
  assert.equal(toOther.origin, 'other');
});

test('facts: Cloudflare in front of Vercel shows up through the probe headers', async () => {
  const stacked = await detectFacts(
    'stacked.hackclub.test',
    await ctx({
      kind: 'zone',
      probe: probeStub({ 'stacked.hackclub.test': { cloudflare: true, vercel: true } }),
      zoneRecord: async () => ({ type: 'A', content: '198.51.100.7', proxied: true })
    })
  );
  assert.deepEqual(
    [stacked.seenCloudflare, stacked.seenVercel, stacked.origin],
    [true, true, 'vercel']
  );
});

test('facts: failures are never definitive', async () => {
  const flaky = await detectFacts('flaky.example.com', await ctx());
  assert.equal(flaky.definitive, false);
  const record = await detectFacts(
    'proxied.hackclub.test',
    await ctx({
      kind: 'zone',
      zoneRecord: async () => {
        throw new Error('cloudflare down');
      }
    })
  );
  assert.equal(record.definitive, false);
  assert.equal(record.origin, 'unknown');
  const chain = await detectFacts('cname-fail.example.com', await ctx());
  assert.equal(chain.definitive, false);
});

test('facts: the probe only ever targets public addresses', async () => {
  let called = false;
  await detectFacts(
    'private.example.com',
    await ctx({
      probe: async () => {
        called = true;
        return {
          reached: false,
          status: null,
          cloudflare: false,
          vercel: false,
          via: null,
          ip: null,
          ms: null,
          error: null
        };
      }
    })
  );
  assert.equal(called, false);
  assert.equal(isProbeableAddress('10.0.0.5'), false);
  assert.equal(isProbeableAddress('127.0.0.1'), false);
  assert.equal(isProbeableAddress('169.254.169.254'), false);
  assert.equal(isProbeableAddress('100.64.0.1'), false);
  assert.equal(isProbeableAddress('224.0.0.1'), false);
  assert.equal(isProbeableAddress('::1'), false);
  assert.equal(isProbeableAddress('fd00::1'), false);
  assert.equal(isProbeableAddress('::ffff:10.0.0.1'), false);
  assert.equal(isProbeableAddress('not-an-ip'), false);
  assert.equal(isProbeableAddress('104.18.28.137'), true);
});

test('probe targets: provider must match and locked hosts must be refused directly', async () => {
  const origin = [ORIGIN];
  const cfOk = probeStub({ 'saas.example.com': { status: 200, via: 'cloudflare', reached: true } });
  assert.equal(
    (
      await probeTarget(
        {
          host: 'saas.example.com',
          provider: 'cloudflare',
          lockMode: 'observe',
          originHost: null
        },
        origin,
        dns,
        cfOk
      )
    ).ok,
    true
  );

  const wrongVia = probeStub({ 'saas.example.com': { status: 200, via: 'direct', reached: true } });
  const bad = await probeTarget(
    { host: 'saas.example.com', provider: 'cloudflare', lockMode: 'off', originHost: null },
    origin,
    dns,
    wrongVia
  );
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? '', /arrived direct/);

  const leaking: HttpProbe = async (host, address) => ({
    reached: true,
    status: 200,
    cloudflare: false,
    vercel: false,
    via: address === ORIGIN ? 'direct' : 'cloudflare',
    ip: null,
    ms: 5,
    error: null
  });
  const leak = await probeTarget(
    {
      host: 'saas.example.com',
      provider: 'cloudflare',
      lockMode: 'enforce',
      originHost: null
    },
    origin,
    dns,
    leaking
  );
  assert.equal(leak.ok, false);
  assert.match(leak.error ?? '', /still answers/);

  const sealed: HttpProbe = async (host, address) =>
    address === ORIGIN
      ? {
          reached: false,
          status: 403,
          cloudflare: false,
          vercel: false,
          via: null,
          ip: null,
          ms: 5,
          error: null
        }
      : {
          reached: true,
          status: 200,
          cloudflare: true,
          vercel: false,
          via: 'cloudflare',
          ip: null,
          ms: 5,
          error: null
        };
  assert.equal(
    (
      await probeTarget(
        {
          host: 'saas.example.com',
          provider: 'cloudflare',
          lockMode: 'enforce',
          originHost: null
        },
        origin,
        dns,
        sealed
      )
    ).ok,
    true
  );

  const vercelLocked: HttpProbe = async (host, address) =>
    address === ORIGIN
      ? {
          reached: false,
          status: host === 'origin.k.hackclub.dev' ? 403 : 200,
          cloudflare: false,
          vercel: false,
          via: null,
          ip: null,
          ms: 5,
          error: null
        }
      : {
          reached: true,
          status: 200,
          cloudflare: false,
          vercel: true,
          via: 'vercel',
          ip: null,
          ms: 5,
          error: null
        };
  assert.equal(
    (
      await probeTarget(
        {
          host: 'saas.example.com',
          provider: 'vercel',
          lockMode: 'enforce',
          originHost: 'origin.k.hackclub.dev'
        },
        origin,
        dns,
        vercelLocked
      )
    ).ok,
    true,
    'a locked vercel domain checks that the origin refuses its origin host'
  );
  const blind = await probeTarget(
    {
      host: 'saas.example.com',
      provider: 'cloudflare',
      lockMode: 'enforce',
      originHost: null
    },
    ['10.0.0.1'],
    dns,
    sealed
  );
  assert.equal(
    blind.ok,
    false,
    'an enforced lock is never reported healthy without checking the origin'
  );
});

test('cloudflare helpers: wildcard candidates stay inside the zone, rule expression uses the list', () => {
  assert.deepEqual(wildcardCandidates('a.b.review.hackclub.com', 'hackclub.com'), [
    '*.b.review.hackclub.com',
    '*.review.hackclub.com',
    '*.hackclub.com'
  ]);
  assert.deepEqual(wildcardCandidates('app.hackclub.com', 'hackclub.com'), ['*.hackclub.com']);
  assert.equal(originRuleExpression(), '(http.host in $orchard_edge and ssl)');
});

test('vercel.json routes each public domain with the env token and its own host', () => {
  const parsed = JSON.parse(
    vercelConfig('app.k.hackclub.dev', ['WWW.example.com.', 'shop.example.com', 'x"y.com'])
  );
  assert.equal(parsed.routes.length, 3);
  assert.deepEqual(
    parsed.routes.slice(0, 2).map((r: { has: { value: string }[] }) => r.has[0].value),
    ['shop.example.com', 'www.example.com']
  );
  const www = parsed.routes[1];
  assert.deepEqual(www.has, [{ type: 'host', value: 'www.example.com' }]);
  assert.equal(www.dest, 'https://app.k.hackclub.dev/$1');
  assert.deepEqual(www.headers, { 'x-vercel-enable-rewrite-caching': '0' });
  assert.deepEqual(www.transforms, [
    {
      type: 'request.headers',
      op: 'set',
      target: { key: 'x-orchard-origin' },
      args: '$ORCHARD_ORIGIN_TOKEN',
      env: ['ORCHARD_ORIGIN_TOKEN']
    },
    {
      type: 'request.headers',
      op: 'set',
      target: { key: 'x-orchard-host' },
      args: 'www.example.com'
    }
  ]);
  assert.deepEqual(parsed.routes[2], { src: '/(.*)', status: 404 });
});

test('vercel records: CNAME for subdomains, A for apex, TXT for verification', () => {
  const config = {
    misconfigured: true,
    recommendedCNAME: [
      { rank: 1, value: '96781f307ae60c7e.vercel-dns-017.com.' },
      { rank: 2, value: 'cname.vercel-dns.com.' }
    ],
    recommendedIPv4: [
      { rank: 1, value: ['216.198.79.1', '64.29.17.1'] },
      { rank: 2, value: ['76.76.21.21'] }
    ]
  };
  assert.deepEqual(domainRecords('www.example.com', {}, config), [
    { type: 'CNAME', name: 'www.example.com', value: '96781f307ae60c7e.vercel-dns-017.com' }
  ]);
  assert.deepEqual(domainRecords('example.com', {}, config), [
    { type: 'A', name: 'example.com', value: '216.198.79.1' },
    { type: 'A', name: 'example.com', value: '64.29.17.1' }
  ]);
  assert.deepEqual(
    domainRecords(
      'shop.example.co.uk',
      {
        apexName: 'example.co.uk',
        verification: [
          { type: 'TXT', domain: '_vercel.example.co.uk', value: 'vc-domain-verify=x' }
        ]
      },
      null
    ),
    [
      { type: 'CNAME', name: 'shop.example.co.uk', value: 'cname.vercel-dns.com' },
      { type: 'TXT', name: '_vercel.example.co.uk', value: 'vc-domain-verify=x' }
    ]
  );
  assert.equal(isApex('example.co.uk', 'example.co.uk'), true);
  assert.equal(isApex('www.example.com'), false);
  assert.ok(isVercelName('96781f307ae60c7e.vercel-dns-017.com'));
});

test('vercel project names and deploy hashes are deterministic', () => {
  assert.equal(
    vercelProjectName('0f8fad5b-d9cb-469f-a165-70867728950e'),
    'orchard-edge-0f8fad5b-d9cb-469f-a165-70867728950e'
  );
  assert.equal(
    deployedHash('A.example.com.', 'x', ['b.com', 'A.com']),
    deployedHash('a.example.com', 'x', ['a.com', 'b.com'])
  );
  assert.notEqual(deployedHash('a.example.com', 'x', []), deployedHash('a.example.com', 'y', []));
  assert.notEqual(
    deployedHash('a.example.com', 'x', ['a.com']),
    deployedHash('a.example.com', 'x', ['a.com', 'b.com'])
  );
});

test('leaf parsing: first certificate only, refuses CAs and missing keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'edge-pki-'));
  try {
    const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
    run([
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      'ca.key',
      '-out',
      'ca.pem',
      '-days',
      '2',
      '-subj',
      '/CN=test ca',
      '-addext',
      'basicConstraints=critical,CA:TRUE'
    ]);
    run([
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      'leaf.key',
      '-out',
      'leaf.csr',
      '-subj',
      '/CN=leaf'
    ]);
    run([
      'x509',
      '-req',
      '-sha256',
      '-in',
      'leaf.csr',
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-out',
      'leaf.pem',
      '-days',
      '2'
    ]);
    const leaf = readFileSync(join(dir, 'leaf.pem'), 'utf8');
    const ca = readFileSync(join(dir, 'ca.pem'), 'utf8');
    const key = readFileSync(join(dir, 'leaf.key'), 'utf8');
    const parsed = parseLeaf(leaf + ca, key);
    assert.ok(parsed);
    assert.equal(parsed!.pem, firstPem(leaf));
    assert.ok(parsed!.expiresAt.getTime() > Date.now());
    assert.equal(parseLeaf(ca, key), null);
    assert.equal(parseLeaf(leaf, 'nope'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tenants never see raw Vercel errors', () => {
  assert.equal(tenantMessage(new Error(NO_ORIGIN)), NO_ORIGIN);
  assert.equal(
    tenantMessage(
      new VercelApiError(
        409,
        'The domain a.example.com is already assigned to project hq-site',
        'domain_already_in_use'
      )
    ),
    'This domain is already on another Vercel project.'
  );
  const generic = tenantMessage(
    new VercelApiError(500, 'team hackclub quota exceeded for project orchard-edge-123')
  );
  assert.ok(!generic.includes('hackclub') && !generic.includes('orchard-edge'));
});

test('malicious tenant: a faked orchard-edge answer never beats the Cloudflare record', async () => {
  const faked = probeStub({
    'proxied.hackclub.test': { reached: true, status: 200, cloudflare: true, via: 'direct' }
  });
  const coolify = await detectFacts(
    'proxied.hackclub.test',
    await ctx({
      kind: 'zone',
      probe: faked,
      zoneRecord: async () => ({ type: 'A', content: '198.51.100.7', proxied: true })
    })
  );
  assert.deepEqual([coolify.origin, coolify.definitive], ['other', true]);

  const unreadable = await detectFacts(
    'proxied.hackclub.test',
    await ctx({
      kind: 'zone',
      probe: faked,
      zoneRecord: async () => {
        throw new Error('cloudflare down');
      }
    })
  );
  assert.deepEqual([unreadable.origin, unreadable.definitive], ['unknown', false]);

  const outside = await detectFacts('saas.example.com', await ctx({ probe: faked }));
  assert.equal(outside.origin, 'orchard');
});

test('a domain joins the edge list only after its origin pull certificate settles', () => {
  const now = Date.parse('2026-12-17T21:20:00Z');
  const attached = new Map([
    [
      'settled.example.com',
      {
        hostname: 'settled.example.com',
        cert_id: 'c1',
        enabled: true,
        updated_at: '2026-12-17T21:17:00Z'
      }
    ],
    [
      'fresh.example.com',
      {
        hostname: 'fresh.example.com',
        cert_id: 'c1',
        enabled: true,
        updated_at: '2026-12-17T21:19:30Z'
      }
    ],
    [
      'oldcert.example.com',
      {
        hostname: 'oldcert.example.com',
        cert_id: 'c0',
        enabled: true,
        updated_at: '2026-12-17T20:00:00Z'
      }
    ],
    [
      'off.example.com',
      {
        hostname: 'off.example.com',
        cert_id: 'c1',
        enabled: null,
        updated_at: '2026-12-17T20:00:00Z'
      }
    ]
  ]);
  const plan = listReadiness(
    [
      'settled.example.com',
      'fresh.example.com',
      'oldcert.example.com',
      'off.example.com',
      'new.example.com'
    ],
    attached,
    'c1',
    now
  );
  assert.deepEqual(plan.ready, ['settled.example.com']);
  assert.deepEqual(plan.attach.sort(), [
    'new.example.com',
    'off.example.com',
    'oldcert.example.com'
  ]);
});

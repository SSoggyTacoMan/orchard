import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADD_BATCH_MS,
  MAX_RELOADS_PER_HOUR,
  decideGate,
  gateHash,
  loosens,
  renderGate,
  type GateRow,
  type GateVercel
} from '../src/edge/gate-render';

const HASH = 'a'.repeat(64);

function row(overrides: Partial<GateRow>): GateRow {
  return {
    host: 'app.example.com',
    provider: 'direct',
    appliedProvider: 'direct',
    lockMode: 'off',
    ...overrides
  };
}

function project(overrides: Partial<GateVercel> = {}): GateVercel {
  return {
    originHost: 'abc.k.hackclub.dev',
    tokenHash: HASH,
    domains: [{ host: 'www.example.com', lockMode: 'off' }],
    ...overrides
  };
}

test('cloudflare locks only list applied hosts, kill switch turns enforce into observe', () => {
  const rows = [
    row({
      host: 'Locked.Example.com.',
      provider: 'cloudflare',
      appliedProvider: 'cloudflare',
      lockMode: 'enforce'
    }),
    row({
      host: 'watch.example.com',
      provider: 'cloudflare',
      appliedProvider: 'cloudflare',
      lockMode: 'observe'
    }),
    row({
      host: 'pending.example.com',
      provider: 'cloudflare',
      appliedProvider: null,
      lockMode: 'enforce'
    }),
    row({ host: 'open.example.com', provider: 'cloudflare', appliedProvider: 'cloudflare' })
  ];
  const data = renderGate(rows, [], false);
  assert.equal(data['lock-cloudflare'], 'locked.example.com\n');
  assert.equal(data['observe-cloudflare'], 'watch.example.com\n');
  const killed = renderGate(rows, [], true);
  assert.equal(killed['lock-cloudflare'], '');
  assert.equal(killed['observe-cloudflare'], 'locked.example.com\nwatch.example.com\n');
});

test('vercel: the token keys on the origin and each public domain, locks cover both', () => {
  const data = renderGate(
    [],
    [
      project({
        domains: [
          { host: 'www.example.com', lockMode: 'enforce' },
          { host: 'shop.example.com', lockMode: 'observe' }
        ]
      })
    ],
    false
  );
  assert.equal(
    data['vercel.map'],
    `abc.k.hackclub.dev ${HASH}\nshop.example.com ${HASH}\nwww.example.com ${HASH}\n`
  );
  assert.equal(data['vercel-hosts'], 'abc.k.hackclub.dev\nshop.example.com\nwww.example.com\n');
  assert.equal(data['lock-vercel'], 'abc.k.hackclub.dev\nwww.example.com\n');
  assert.equal(data['observe-vercel'], 'shop.example.com\n');
});

test('vercel projects without domains, a bad hash or a wildcard origin are dropped', () => {
  for (const p of [
    project({ domains: [] }),
    project({ tokenHash: 'nothex' }),
    project({ originHost: '*.k.hackclub.dev' })
  ]) {
    const data = renderGate([], [p], false);
    assert.equal(data['vercel.map'], '');
    assert.equal(data['vercel-hosts'], '');
  }
});

test('a host is never on both providers: vercel wins over a stale cloudflare row', () => {
  const data = renderGate(
    [
      row({
        host: 'www.example.com',
        provider: 'cloudflare',
        appliedProvider: 'cloudflare',
        lockMode: 'enforce'
      })
    ],
    [project({ domains: [{ host: 'www.example.com', lockMode: 'enforce' }] })],
    false
  );
  assert.equal(data['lock-cloudflare'], '');
  assert.equal(data['observe-cloudflare'], '');
  assert.ok(data['lock-vercel'].includes('www.example.com'));
});

test('wildcards and blanks never reach the pattern files', () => {
  const data = renderGate(
    [
      row({
        host: '*.example.com',
        provider: 'cloudflare',
        appliedProvider: 'cloudflare',
        lockMode: 'enforce'
      }),
      row({ host: '  ' })
    ],
    [],
    false
  );
  assert.equal(data['lock-cloudflare'], '');
});

test('cloudflare ranges are always rendered for the O2O guard', () => {
  const data = renderGate([], [], false);
  assert.ok(data['cloudflare-ips'].includes('173.245.48.0/20'));
  assert.ok(data['cloudflare-ips'].includes('2606:4700::/32'));
});

test('rendering is stable regardless of row order', () => {
  const a = row({
    host: 'a.example.com',
    provider: 'cloudflare',
    appliedProvider: 'cloudflare',
    lockMode: 'enforce'
  });
  const b = row({
    host: 'b.example.com',
    provider: 'cloudflare',
    appliedProvider: 'cloudflare',
    lockMode: 'enforce'
  });
  assert.equal(gateHash(renderGate([a, b], [], false)), gateHash(renderGate([b, a], [], false)));
});

test('removing a lock or a vercel token counts as loosening', () => {
  const locked = renderGate(
    [
      row({
        host: 'x.example.com',
        provider: 'cloudflare',
        appliedProvider: 'cloudflare',
        lockMode: 'enforce'
      })
    ],
    [],
    false
  );
  const open = renderGate([], [], false);
  assert.equal(loosens(locked, open), true);
  assert.equal(loosens(open, locked), false);
  const v1 = renderGate([], [project()], false);
  const v2 = renderGate([], [project({ tokenHash: 'b'.repeat(64) })], false);
  assert.equal(loosens(v1, v2), true);
});

test('decisions: same is a no-op, first and loosen apply now, additions batch and cap', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  const empty = renderGate([], [], false);
  const locked = renderGate(
    [
      row({
        host: 'x.example.com',
        provider: 'cloudflare',
        appliedProvider: 'cloudflare',
        lockMode: 'enforce'
      })
    ],
    [],
    false
  );

  assert.deepEqual(
    decideGate({
      prev: empty,
      next: empty,
      prevHash: gateHash(empty),
      lastAppliedAt: now,
      reloads: [],
      now
    }),
    { apply: false, reason: 'same' }
  );
  assert.deepEqual(
    decideGate({ prev: null, next: locked, prevHash: null, lastAppliedAt: null, reloads: [], now }),
    { apply: true, reason: 'first' }
  );
  const full = Array.from(
    { length: MAX_RELOADS_PER_HOUR },
    (_, i) => new Date(now.getTime() - i * 60_000)
  );
  assert.deepEqual(
    decideGate({
      prev: locked,
      next: empty,
      prevHash: gateHash(locked),
      lastAppliedAt: now,
      reloads: full,
      now
    }),
    { apply: true, reason: 'loosen' },
    'unlocks are never delayed or capped'
  );
  const justNow = new Date(now.getTime() - 60_000);
  assert.deepEqual(
    decideGate({
      prev: empty,
      next: locked,
      prevHash: gateHash(empty),
      lastAppliedAt: justNow,
      reloads: [justNow],
      now
    }),
    { apply: false, reason: 'waiting' }
  );
  const longAgo = new Date(now.getTime() - ADD_BATCH_MS - 1);
  assert.deepEqual(
    decideGate({
      prev: empty,
      next: locked,
      prevHash: gateHash(empty),
      lastAppliedAt: longAgo,
      reloads: [longAgo],
      now
    }),
    { apply: true, reason: 'batch' }
  );
  assert.deepEqual(
    decideGate({
      prev: empty,
      next: locked,
      prevHash: gateHash(empty),
      lastAppliedAt: longAgo,
      reloads: full,
      now
    }),
    { apply: false, reason: 'capped' }
  );
});

test('hostile hostnames never reach pattern files', () => {
  const evil = [
    'a.example.com\nlock.example.com',
    'a b.example.com',
    '-x.example.com',
    'x..example.com',
    '*.example.com',
    ''
  ];
  const data = renderGate(
    evil.map((host) =>
      row({ host, provider: 'cloudflare', appliedProvider: 'cloudflare', lockMode: 'enforce' })
    ),
    [
      project({
        originHost: 'origin.example.com\nevil',
        domains: [{ host: 'ok.example.com', lockMode: 'enforce' }]
      })
    ],
    false
  );
  assert.equal(data['lock-cloudflare'], '');
  assert.equal(data['vercel.map'], '');
});

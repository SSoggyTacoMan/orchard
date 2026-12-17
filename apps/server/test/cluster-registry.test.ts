import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLUSTER_SETTING_KEYS,
  ClusterRegistryService,
  HOME_CLUSTER,
  MEMBER_SETTING_DEFAULTS,
  parseMemberKubeConfig,
  resolveClusterSetting
} from '../src/kubernetes/cluster-registry.service';

function kubeconfig(user: Record<string, unknown>, cluster: Record<string, unknown> = {}) {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'c',
    clusters: [{ name: 'c', cluster: { server: 'https://10.0.0.1:6443', ...cluster } }],
    users: [{ name: 'u', user }],
    contexts: [{ name: 'c', context: { cluster: 'c', user: 'u' } }]
  });
}

test('accepts token and embedded client certificate users', () => {
  assert.ok(parseMemberKubeConfig(kubeconfig({ token: 'abc' })));
  assert.ok(
    parseMemberKubeConfig(
      kubeconfig({ 'client-certificate-data': 'Y2VydA==', 'client-key-data': 'a2V5' })
    )
  );
});

test('rejects exec plugins, file references and empty users', () => {
  assert.throws(() =>
    parseMemberKubeConfig(
      kubeconfig({ exec: { apiVersion: 'client.authentication.k8s.io/v1', command: 'aws' } })
    )
  );
  assert.throws(() =>
    parseMemberKubeConfig(kubeconfig({ 'client-certificate': '/a', 'client-key': '/b' }))
  );
  assert.throws(() =>
    parseMemberKubeConfig(kubeconfig({ token: 'abc' }, { 'certificate-authority': '/ca' }))
  );
  assert.throws(() => parseMemberKubeConfig(kubeconfig({})));
  assert.throws(() => parseMemberKubeConfig('not: [valid'));
});

function registry(rows: any[], envs: Record<string, string> = {}) {
  const prisma: any = {
    cluster: { findMany: async () => rows },
    environment: {
      findUnique: async ({ where }: any) =>
        envs[where.namespace] ? { clusterId: envs[where.namespace] } : null
    }
  };
  const crypto: any = { decrypt: (v: string) => v };
  const kubernetes: any = { kc: { home: true } };
  return new ClusterRegistryService(kubernetes, prisma, crypto);
}

test('resolves namespaces to their stamped cluster and unknown ones to home', async () => {
  const r = registry([], { 'acme-web-abc123': 'fra' });
  assert.equal(await r.clusterOf('acme-web-abc123'), 'fra');
  assert.equal(await r.clusterOf('orchard-builders'), HOME_CLUSTER);
  assert.equal(await r.clusterOf(null), HOME_CLUSTER);
});

const SENTINEL = 'sentinel-from-home-env';

function withSentinelEnv(fn: () => Promise<void>) {
  return async () => {
    const saved = new Map<string, string | undefined>();
    for (const key of CLUSTER_SETTING_KEYS) {
      const name = ClusterRegistryService.envFor(key);
      saved.set(name, process.env[name]);
      process.env[name] = key === 'ciliumEnabled' ? 'true' : `${SENTINEL}-${key}`;
    }
    try {
      await fn();
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };
}

function homeAndMember(memberSettings: Record<string, unknown> = {}) {
  const now = new Date();
  return registry([
    { id: 'home', name: 'Home', isDefault: false, status: 'ready', settings: {}, updatedAt: now },
    {
      id: 'fra',
      name: 'Frankfurt',
      isDefault: true,
      status: 'ready',
      kubeconfig: kubeconfig({ token: 't' }),
      settings: memberSettings,
      updatedAt: now
    }
  ]);
}

test(
  'a member never inherits any setting from the home environment',
  withSentinelEnv(async () => {
    const r = homeAndMember();
    await r.refresh();
    assert.equal(r.defaultClusterId(), 'fra');
    assert.ok(r.kc('fra'));
    for (const key of CLUSTER_SETTING_KEYS) {
      const value = r.setting('fra', key);
      assert.equal(value, MEMBER_SETTING_DEFAULTS[key], key);
      assert.ok(!String(value ?? '').includes(SENTINEL), key);
    }
    assert.equal(r.setting('fra', 'ciliumEnabled'), undefined);
  })
);

test('member defaults leave classes and the issuer to the cluster', () => {
  assert.deepEqual(MEMBER_SETTING_DEFAULTS, {
    ingressNamespaces: 'network',
    cnpgOperatorNamespace: 'postgresql',
    publicHttpPort: '80',
    publicHttpsPort: '443'
  });
  for (const key of [
    'ingressClass',
    'storageClass',
    'tenantRuntimeClass',
    'certIssuer',
    'ciliumEnabled'
  ] as const) {
    assert.equal(resolveClusterSetting('fra', {}, key, {}), undefined, key);
  }
});

test(
  "a member's own settings win over its defaults",
  withSentinelEnv(async () => {
    const r = homeAndMember({
      storageClass: 'local-path',
      ingressClass: 'traefik',
      publicHttpsPort: 8443,
      ciliumEnabled: false
    });
    await r.refresh();
    assert.equal(r.setting('fra', 'storageClass'), 'local-path');
    assert.equal(r.setting('fra', 'ingressClass'), 'traefik');
    assert.equal(r.setting('fra', 'publicHttpsPort'), '8443');
    assert.equal(r.setting('fra', 'publicHttpPort'), '80');
    assert.equal(r.setting('fra', 'ciliumEnabled'), 'false');
  })
);

test(
  'home reads its own setting, then the environment, then the built-in default',
  withSentinelEnv(async () => {
    const r = homeAndMember();
    await r.refresh();
    for (const key of CLUSTER_SETTING_KEYS) {
      const expected = key === 'ciliumEnabled' ? 'true' : `${SENTINEL}-${key}`;
      assert.equal(r.setting(HOME_CLUSTER, key), expected, key);
    }
    const bare = {};
    assert.equal(resolveClusterSetting(HOME_CLUSTER, {}, 'ingressClass', bare), 'haproxy');
    assert.equal(
      resolveClusterSetting(HOME_CLUSTER, {}, 'ingressNamespaces', bare),
      'network,orchard'
    );
    assert.equal(resolveClusterSetting(HOME_CLUSTER, {}, 'certIssuer', bare), 'letsencrypt-prod');
    assert.equal(
      resolveClusterSetting(HOME_CLUSTER, {}, 'cnpgOperatorNamespace', bare),
      'postgresql'
    );
    for (const key of [
      'storageClass',
      'tenantRuntimeClass',
      'publicHttpPort',
      'publicHttpsPort',
      'ciliumEnabled'
    ] as const) {
      assert.equal(resolveClusterSetting(HOME_CLUSTER, {}, key, bare), undefined, key);
    }
    assert.equal(
      resolveClusterSetting(HOME_CLUSTER, { storageClass: 'own' }, 'storageClass'),
      'own'
    );
  })
);

test('a mismatched or disabled cluster has no client', async () => {
  const now = new Date();
  const r = registry([
    {
      id: 'fra',
      name: 'F',
      isDefault: false,
      status: 'mismatch',
      kubeconfig: kubeconfig({ token: 't' }),
      settings: {},
      updatedAt: now
    },
    {
      id: 'ams',
      name: 'A',
      isDefault: false,
      status: 'disabled',
      kubeconfig: kubeconfig({ token: 't' }),
      settings: {},
      updatedAt: now
    }
  ]);
  await r.refresh();
  assert.equal(r.kc('fra'), null);
  assert.equal(r.kc('ams'), null);
  assert.throws(() => r.require('fra'));
});

test('a namespace that has no environment yet is never cached as home', async () => {
  const envs: Record<string, string> = {};
  const r = registry([], envs);
  assert.equal(await r.clusterOf('acme-api-ffffff'), HOME_CLUSTER);
  envs['acme-api-ffffff'] = 'fra';
  assert.equal(await r.clusterOf('acme-api-ffffff'), 'fra');
});

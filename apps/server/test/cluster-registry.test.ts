import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ClusterRegistryService,
  HOME_CLUSTER,
  parseMemberKubeConfig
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

test('member clusters do not inherit local settings from the environment', async () => {
  const prev = { ip: process.env.PUBLIC_EXPOSURE_IP, cls: process.env.K8S_INGRESS_CLASS };
  process.env.PUBLIC_EXPOSURE_IP = '1.2.3.4';
  process.env.K8S_INGRESS_CLASS = 'haproxy';
  try {
    const now = new Date();
    const r = registry([
      { id: 'home', name: 'Home', isDefault: false, status: 'ready', settings: {}, updatedAt: now },
      {
        id: 'fra',
        name: 'Frankfurt',
        isDefault: true,
        status: 'ready',
        kubeconfig: kubeconfig({ token: 't' }),
        settings: { storageClass: 'longhorn' },
        updatedAt: now
      }
    ]);
    await r.refresh();
    assert.equal(r.defaultClusterId(), 'fra');
    assert.equal(r.setting(HOME_CLUSTER, 'publicExposureIp'), '1.2.3.4');
    assert.equal(r.setting('fra', 'publicExposureIp'), undefined);
    assert.equal(r.setting('fra', 'ingressClass'), 'haproxy');
    assert.equal(r.setting('fra', 'storageClass'), 'longhorn');
    assert.ok(r.kc('fra'));
  } finally {
    process.env.PUBLIC_EXPOSURE_IP = prev.ip;
    process.env.K8S_INGRESS_CLASS = prev.cls;
    if (prev.ip === undefined) delete process.env.PUBLIC_EXPOSURE_IP;
    if (prev.cls === undefined) delete process.env.K8S_INGRESS_CLASS;
  }
});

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

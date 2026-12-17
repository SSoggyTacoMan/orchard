import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { K8sCnpgService } from '../src/kubernetes/k8s-cnpg.service';
import {
  CROSS_CLUSTER_COPY_MESSAGE,
  DatabaseOperationsService,
  DRILL_HOME_ONLY_MESSAGE
} from '../src/projects/database-operations.service';
import { fakeClusterRegistry } from './support/cnpg-cluster-registry';

function fakeKc(name: string, calls: string[], cluster: Record<string, any> = {}) {
  const custom = {
    getNamespacedCustomObject: async (
      _g: string,
      _v: string,
      ns: string,
      _p: string,
      n: string
    ) => {
      calls.push(`${name}:get:${ns}/${n}`);
      if (!cluster[`${ns}/${n}`])
        throw Object.assign(new Error('nf'), { response: { statusCode: 404 } });
      return { body: cluster[`${ns}/${n}`] };
    },
    createNamespacedCustomObject: async (
      _g: string,
      _v: string,
      ns: string,
      _p: string,
      body: any
    ) => {
      calls.push(`${name}:create:${ns}:${JSON.stringify(body)}`);
      return {};
    },
    patchNamespacedCustomObject: async (
      _g: string,
      _v: string,
      ns: string,
      _p: string,
      n: string
    ) => {
      calls.push(`${name}:patch:${ns}/${n}`);
      return {};
    },
    listClusterCustomObject: async () => {
      calls.push(`${name}:list`);
      return { body: { items: cluster.__items ?? [] } };
    }
  };
  const core = {
    readNamespacedSecret: async (n: string, ns: string) => {
      calls.push(`${name}:readSecret:${ns}/${n}`);
      return { body: { type: 'Opaque', data: { a: 'b' } } };
    },
    replaceNamespacedSecret: async (n: string, ns: string) => {
      calls.push(`${name}:replaceSecret:${ns}/${n}`);
      return {};
    },
    createNamespacedSecret: async (ns: string) => {
      calls.push(`${name}:createSecret:${ns}`);
      return {};
    },
    listNamespacedPersistentVolumeClaim: async () => ({ body: { items: [] } }),
    listNamespacedPod: async () => ({ body: { items: [] } })
  };
  return {
    makeApiClient: (cls: any) => (cls.name === 'CustomObjectsApi' ? custom : core)
  };
}

function cnpg(registry: any, extra: Record<string, unknown> = {}) {
  const svc = Object.create(K8sCnpgService.prototype) as any;
  Object.assign(svc, {
    registry,
    logger: { warn() {}, log() {} },
    kubernetes: { isCiliumAvailable: async () => true, kc: null },
    CNPG_GROUP: 'postgresql.cnpg.io',
    CNPG_VERSION: 'v1',
    CNPG_PLURAL: 'clusters',
    CNPG_BACKUP_PLURAL: 'backups',
    CNPG_SCHEDULED_BACKUP_PLURAL: 'scheduledbackups',
    PUBLIC_TLS_BASE_DOMAIN: 'db.example.com',
    PUBLIC_TLS_MODE: 'wildcard',
    PUBLIC_TLS_ISSUER_NAME: '',
    PUBLIC_TLS_LOCAL_SECRET: 'wildcard-db-tls',
    PUBLIC_TLS_SOURCE_NAMESPACE: 'network',
    PUBLIC_TLS_SOURCE_SECRET: 'wildcard-db-orchard-my-tls',
    pluginProbes: new Map(),
    ...extra
  });
  return svc;
}

test('reads and writes for a database go to the cluster its namespace lives on', async () => {
  const calls: string[] = [];
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls, { 'ns-a/pg': { spec: {} } }),
    clusters: { fra: fakeKc('fra', calls, { 'ns-b/pg': { spec: {} } }) },
    namespaces: { 'ns-b': 'fra' }
  });
  const svc = cnpg(registry);
  assert.ok(await svc.readCluster('ns-a', 'pg'));
  assert.ok(await svc.readCluster('ns-b', 'pg'));
  await svc.patchCluster('ns-b', 'pg', {});
  assert.deepEqual(calls, ['home:get:ns-a/pg', 'fra:get:ns-b/pg', 'fra:patch:ns-b/pg']);
});

test('a database on a disconnected cluster fails instead of falling back to home', async () => {
  const calls: string[] = [];
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls, { 'ns-b/pg': { spec: {} } }),
    namespaces: { 'ns-b': 'fra' }
  });
  const svc = cnpg(registry);
  await assert.rejects(svc.readCluster('ns-b', 'pg'), /fra is not connected/);
  assert.deepEqual(calls, []);
});

test('the operator allow names the operator namespace of the database cluster', async () => {
  const calls: string[] = [];
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls),
    clusters: { fra: fakeKc('fra', calls) },
    namespaces: { 'ns-b': 'fra' },
    settings: { fra: { cnpgOperatorNamespace: 'cnpg-system', ciliumEnabled: true } }
  });
  const svc = cnpg(registry);
  await svc.ensureCnpgOperatorIngress('ns-b');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^fra:create:ns-b:/);
  assert.match(calls[0], /"io\.kubernetes\.pod\.namespace":"cnpg-system"/);
});

test('cluster defaults run per connected cluster and leave a disconnected one alone', async () => {
  const calls: string[] = [];
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls, { 'ns-a/pg': { spec: {} } }),
    clusters: { fra: fakeKc('fra', calls, { 'ns-b/pg': { spec: {} } }), ams: null },
    namespaces: { 'ns-b': 'fra', 'ns-c': 'ams' }
  });
  const svc = cnpg(registry, {
    canRunClusterWide: () => true,
    prisma: {
      database: {
        findMany: async () => [
          { namespace: 'ns-a', clusterName: 'pg', publicEnabled: false },
          { namespace: 'ns-b', clusterName: 'pg', publicEnabled: false },
          { namespace: 'ns-c', clusterName: 'pg', publicEnabled: false }
        ]
      }
    }
  });
  const result = await svc.reconcileClusterDefaults();
  assert.equal(result.failed, 0);
  assert.ok(calls.includes('home:get:ns-a/pg'));
  assert.ok(calls.includes('fra:get:ns-b/pg'));
  assert.ok(!calls.some((c) => c.includes('ns-c')));
  assert.ok(!calls.some((c) => c.startsWith('home:') && c.includes('ns-b')));
});

test('the shared database certificate never leaves the home cluster', async () => {
  const calls: string[] = [];
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls),
    clusters: { fra: fakeKc('fra', calls) },
    namespaces: { 'ns-b': 'fra' }
  });
  const svc = cnpg(registry);
  assert.equal(await svc.publicTlsAvailable('ns-a'), true);
  assert.equal(await svc.publicTlsAvailable('ns-b'), false);
  assert.equal(await svc.syncPublicTlsSecret('ns-b'), false);
  await assert.rejects(svc.patchCnpgClusterTls('ns-b', 'pg'), /home cluster/);
  assert.deepEqual(calls, []);
  svc.PUBLIC_TLS_MODE = 'per-database';
  svc.PUBLIC_TLS_ISSUER_NAME = 'dns01';
  assert.equal(await svc.publicTlsAvailable('ns-b'), true);
});

test('secrets are not copied between clusters', async () => {
  const calls: string[] = [];
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls),
    clusters: { fra: fakeKc('fra', calls) },
    namespaces: { 'ns-b': 'fra' }
  });
  const svc = cnpg(registry);
  await assert.rejects(svc.copySecret('ns-a', 's', 'ns-b', 't'), /between clusters/);
  assert.deepEqual(calls, []);
});

test('fleet listings only keep objects whose namespace belongs to the cluster that reported them', async () => {
  const calls: string[] = [];
  const own = { metadata: { namespace: 'ns-b', name: 'pg' } };
  const spoofed = { metadata: { namespace: 'ns-a', name: 'pg' } };
  const registry = fakeClusterRegistry({
    kc: fakeKc('home', calls, { __items: [] }),
    clusters: { fra: fakeKc('fra', calls, { __items: [own, spoofed] }), ams: null },
    namespaces: { 'ns-b': 'fra' }
  });
  const svc = cnpg(registry);
  const fleet = await svc.listFleet('clusters');
  assert.deepEqual(fleet.items, [own]);
  assert.deepEqual([...fleet.read].sort(), ['fra', 'home']);
});

test('stuck replica cleanup skips a disconnected cluster', async () => {
  const registry = fakeClusterRegistry({
    kc: null,
    clusters: { fra: null },
    namespaces: { 'ns-b': 'fra' }
  });
  const svc = cnpg(registry, {
    canRunClusterWide: () => true,
    prisma: {
      database: { findMany: async () => [{ namespace: 'ns-b', clusterName: 'pg' }] }
    }
  });
  assert.deepEqual(await svc.clearStuckReplicas(), []);
});

function operations(envs: Record<string, string>, registry: any) {
  const prisma = {
    project: {
      findUnique: async () => ({
        id: 'p1',
        namespace: 'ns-a',
        organizationId: 'o1',
        ownerId: 'u1',
        organization: {}
      })
    },
    environment: {
      findUnique: async ({ where }: any) =>
        envs[where.namespace] ? { clusterId: envs[where.namespace] } : null
    },
    database: { findFirst: async () => null },
    $transaction: async () => assert.fail('nothing is created')
  };
  return new DatabaseOperationsService(
    prisma as any,
    {} as any,
    { createNamespace: async () => assert.fail('no drill namespace') } as any,
    {} as any,
    { seal: (v: string) => v, open: (v: string) => v } as any,
    {
      resolvePodResources: async () => ({ cpuMilli: 1, memoryBytes: 1 }),
      enforceOrgCapForNewPod: async () => {},
      enforceProjectCapForNewPod: async () => {},
      enforceMemberAllowanceForNewPod: async () => {}
    } as any,
    { resolveEnvironment: async () => null } as any,
    { get: () => ({ generatePassword: () => 'pw' }) } as any,
    registry
  );
}

const source = {
  databaseId: 'src',
  trashId: null,
  projectId: 'p1',
  environmentId: null,
  namespace: 'ns-b',
  clusterName: 'pg',
  name: 'appdb',
  dbName: 'appdb',
  dbUser: 'u',
  dbPassword: 'x',
  pgMajor: 17,
  storageSize: '1Gi',
  replicas: 1
};

test('a fork into an environment on another cluster is refused', async () => {
  const registry = fakeClusterRegistry({ namespaces: { 'ns-b': 'fra' } });
  const service = operations({ 'ns-a': 'home', 'ns-b': 'fra' }, registry);
  await assert.rejects(
    (service as any).plan({ id: 'op', kind: 'fork', mode: 'fork', request: {}, source }),
    (e: any) => e.message === CROSS_CLUSTER_COPY_MESSAGE
  );
});

test('a restore check of a database on a member cluster is refused', async () => {
  const registry = fakeClusterRegistry({ namespaces: { 'ns-b': 'fra' } });
  const service = operations({ 'ns-b': 'fra' }, registry);
  await assert.rejects(
    (service as any).plan({ id: 'op', kind: 'drill', mode: null, request: {}, source }),
    (e: any) => e.message === DRILL_HOME_ONLY_MESSAGE
  );
});

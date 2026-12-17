import test from 'node:test';
import assert from 'node:assert/strict';
import { ClusterBinding, bindResource } from '../src/engine/cluster-binding';
import { buildEngineShards } from '../src/engine/shards';
import { NamespaceConsumer } from '../src/engine/consumers/namespace.consumer';
import { JobConsumer } from '../src/engine/consumers/job.consumer';
import { EventConsumer } from '../src/engine/consumers/event.consumer';
import { readLive, readLiveIn } from '../src/engine/consumers/live-object';
import { PrismaGuardDesired } from '../src/engine/guard/desired';
import { clusterOfShard, shardLease, shardName } from '../src/engine/clusters';
import { TENANT_DENY_POLICY } from '../src/kubernetes/security-policies';

const HOME_DEPLOYMENT = '11111111-1111-4111-8111-111111111111';
const FRA_DEPLOYMENT = '22222222-2222-4222-8222-222222222222';
const HOME_JOB = '33333333-3333-4333-8333-333333333333';
const OLD = new Date(Date.now() - 60 * 60 * 1000);

const ENVIRONMENTS = [
  { id: 'e-home', name: 'prod', namespace: 'acme', clusterId: 'home', createdAt: OLD },
  { id: 'e-fra', name: 'prod', namespace: 'globex', clusterId: 'fra', createdAt: OLD }
];

function world() {
  const writes: string[] = [];
  const prisma: any = {
    deployment: {
      findUnique: async ({ where }: any) =>
        ({
          [HOME_DEPLOYMENT]: { namespace: 'acme' },
          [FRA_DEPLOYMENT]: { namespace: 'globex' }
        })[where.id as string] ?? null,
      update: async (args: any) => writes.push(`deployment:${args.where.id}`)
    },
    database: { findUnique: async () => null },
    project: {
      findUnique: async () => null,
      findFirst: async () => null,
      findMany: async () => []
    },
    job: {
      findUnique: async ({ where }: any) =>
        where.id === HOME_JOB ? { project: { namespace: 'acme' }, environment: null } : null
    },
    environment: {
      findUnique: async ({ where }: any) =>
        ENVIRONMENTS.find((e) => e.namespace === where.namespace) ?? null,
      findMany: async ({ where }: any = {}) =>
        ENVIRONMENTS.filter(
          (e) =>
            (where?.clusterId?.not === undefined || e.clusterId !== where.clusterId.not) &&
            (where?.createdAt?.lt === undefined || e.createdAt < where.createdAt.lt)
        )
    }
  };
  const registry: any = {
    clusterOf: async (namespace: string | null) =>
      ENVIRONMENTS.find((e) => e.namespace === namespace)?.clusterId ?? 'home',
    kc: (id: string) => (id === 'home' ? { home: true } : null)
  };
  return { prisma, registry, writes, binding: new ClusterBinding(prisma, registry) };
}

function labelTrusting(writes: string[]) {
  return {
    kind: 'Deployment',
    apiVersion: 'apps/v1',
    watchPath: '/apis/apps/v1/deployments',
    list: async () => ({ items: [], resourceVersion: '1' }),
    mapRefs: async (obj: any) => ({
      deploymentId: obj.metadata.labels['orchard.my/deployment-id']
    }),
    onEvent: async (_type: string, obj: any) => {
      writes.push(`deployment:${obj.metadata.labels['orchard.my/deployment-id']}`);
    }
  };
}

const labelled = (namespace: string, deploymentId: string) => ({
  metadata: {
    name: 'web',
    namespace,
    uid: 'u1',
    labels: { 'orchard.my/deployment-id': deploymentId }
  }
});

test('an object on fra carrying the id of a home deployment binds to nothing and changes nothing', async () => {
  const { binding, writes } = world();
  const resource = bindResource(labelTrusting(writes) as any, 'fra', binding);
  const forged = labelled('globex', HOME_DEPLOYMENT);
  assert.deepEqual(await resource.mapRefs!(forged), {});
  await resource.onEvent!('update', forged);
  assert.deepEqual(writes, []);
});

test('an object on fra in a namespace that lives on home binds to nothing', async () => {
  const { binding, writes } = world();
  const resource = bindResource(labelTrusting(writes) as any, 'fra', binding);
  const stray = labelled('acme', HOME_DEPLOYMENT);
  assert.deepEqual(await resource.mapRefs!(stray), {});
  await resource.onEvent!('update', stray);
  assert.deepEqual(writes, []);
});

test('an object on its own cluster with a matching id still binds', async () => {
  const { binding, writes } = world();
  const fra = bindResource(labelTrusting(writes) as any, 'fra', binding);
  assert.deepEqual(await fra.mapRefs!(labelled('globex', FRA_DEPLOYMENT)), {
    deploymentId: FRA_DEPLOYMENT
  });
  await fra.onEvent!('update', labelled('globex', FRA_DEPLOYMENT));
  const home = bindResource(labelTrusting(writes) as any, 'home', binding);
  assert.deepEqual(await home.mapRefs!(labelled('acme', HOME_DEPLOYMENT)), {
    deploymentId: HOME_DEPLOYMENT
  });
  assert.deepEqual(await home.mapRefs!(labelled('globex', FRA_DEPLOYMENT)), {});
  assert.deepEqual(writes, [`deployment:${FRA_DEPLOYMENT}`]);
});

test('member shards are named and leased per cluster and namespaces only bind on their own cluster', async () => {
  const { binding } = world();
  const deps = {
    certManager: false,
    cilium: { networkPolicies: false, envoyConfigs: false },
    guard: { forCluster: () => ({}) },
    namespaceRefs: async (ns: string) => ({ projectId: ns === 'globex' ? 'p-fra' : 'p-home' }),
    namespaces: { onEvent: async () => {} },
    binding
  } as any;
  const home = buildEngineShards(deps);
  const fra = buildEngineShards(deps, 'fra');
  assert.deepEqual(
    home.map((s) => s.lease),
    home.map((s) => `orchard-mirror-${s.name}`)
  );
  assert.ok(
    fra.every((s) => s.name.startsWith('fra/') && s.lease.startsWith('orchard-mirror-fra-'))
  );
  assert.ok(home.some((s) => s.name === 'scans'));
  assert.ok(!fra.some((s) => s.name === 'fra/scans'));
  const tenancy = fra.find((s) => s.name === 'fra/tenancy')!.resources[0];
  assert.deepEqual(await tenancy.mapRefs!({ metadata: { name: 'acme' } }), {});
  assert.deepEqual(await tenancy.mapRefs!({ metadata: { name: 'kube-system' } }), {});
  const homeTenancy = home.find((s) => s.name === 'tenancy')!.resources[0];
  assert.deepEqual(await homeTenancy.mapRefs!({ metadata: { name: 'globex' } }), {});
  assert.equal(shardName('home', 'pods'), 'pods');
  assert.equal(shardLease('fra', 'pods'), 'orchard-mirror-fra-pods');
  assert.equal(clusterOfShard('fra/pods'), 'fra');
  assert.equal(clusterOfShard('pods'), 'home');
});

function namespaces(live: Record<string, 'present' | 'absent' | 'unknown'>) {
  const { prisma } = world();
  const removed: string[] = [];
  const reads: string[] = [];
  const moduleRef = {
    get: () => ({
      deleteEnvironmentFromCluster: async (id: string) => removed.push(id),
      deleteProjectFromCluster: async (id: string) => removed.push(id)
    })
  };
  const consumer = new NamespaceConsumer(prisma, {} as any, moduleRef as any);
  (consumer as any).confirmAfterMs = 0;
  (consumer as any).liveState = async (ns: string) => {
    reads.push(ns);
    return live[ns] ?? 'absent';
  };
  (consumer as any).observed = async (names: string[]) => new Set(names);
  return { consumer, removed, reads };
}

test('a namespace list from fra never removes environments that live on home', async () => {
  const { consumer, removed, reads } = namespaces({});
  const seen = [{ namespace: '', name: 'globex', refs: {} }];
  await consumer.pruneMissing(seen, 'fra');
  await consumer.pruneMissing(seen, 'fra');
  assert.deepEqual(removed, []);
  assert.deepEqual(reads, []);
  consumer.onModuleDestroy();
});

test('a namespace list from home never removes environments that live on fra', async () => {
  const { consumer, removed, reads } = namespaces({});
  const seen = [{ namespace: '', name: 'acme', refs: {} }];
  await consumer.pruneMissing(seen, 'home');
  await consumer.pruneMissing(seen, 'home');
  assert.deepEqual(removed, []);
  assert.deepEqual(reads, []);
  consumer.onModuleDestroy();
});

test('a namespace really gone from fra is removed from fra only', async () => {
  const { consumer, removed, reads } = namespaces({});
  const seen = [{ namespace: '', name: 'kube-system', refs: {} }];
  await consumer.pruneMissing(seen, 'fra');
  await consumer.pruneMissing(seen, 'fra');
  assert.deepEqual(removed, ['e-fra']);
  assert.ok(reads.every((ns) => ns === 'globex'));
  consumer.onModuleDestroy();
});

test('a cluster with no client is unknown, never answered by home', async () => {
  const { registry } = world();
  const asked: unknown[] = [];
  const logger = { warn: () => {} } as any;
  const read = async (kc: unknown) => {
    asked.push(kc);
  };
  assert.equal(await readLive(registry, 'fra', logger, read), 'unknown');
  assert.equal(await readLiveIn(registry, 'globex', logger, read), 'unknown');
  assert.deepEqual(asked, []);
  assert.equal(await readLiveIn(registry, 'acme', logger, read), 'present');
  assert.deepEqual(asked, [{ home: true }]);
  const broken = { ...registry, clusterOf: async () => Promise.reject(new Error('db down')) };
  assert.equal(await readLiveIn(broken, 'acme', logger, read), 'unknown');
});

test('a job on fra carrying a home job id is ignored', async () => {
  const { prisma, registry } = world();
  const touched: string[] = [];
  prisma.jobRunStep = {
    findUnique: async () => {
      touched.push('step');
      return null;
    }
  };
  const orchestrator = {
    materializeCronRun: async () => touched.push('materialize'),
    handleStepTerminal: async () => touched.push('terminal'),
    finishRun: async () => touched.push('finish')
  };
  const consumer = new JobConsumer(prisma, orchestrator as any, registry);
  const job = (namespace: string) =>
    ({
      metadata: {
        uid: 'u1',
        name: 'cron-1',
        namespace,
        labels: { 'orchard/job-id': HOME_JOB }
      },
      status: { conditions: [{ type: 'Complete', status: 'True' }] }
    }) as any;
  await consumer.processJob('update', job('globex'), 'fra');
  await consumer.processJob('update', job('acme'), 'fra');
  assert.deepEqual(touched, []);
  await consumer.processJob('update', job('acme'), 'home');
  assert.deepEqual(touched, ['step', 'materialize', 'step']);
});

test('member cluster events are keyed apart and cannot point at another namespace', async () => {
  const upserts: any[] = [];
  const prisma: any = {
    pod: { findFirst: async () => ({ deploymentId: FRA_DEPLOYMENT }) },
    clusterEvent: { upsert: async (args: any) => upserts.push(args) }
  };
  const consumer = new EventConsumer(prisma);
  const ev = (namespace: string, involved: string) =>
    ({
      metadata: { uid: 'ev1', namespace },
      reason: 'Evicted',
      involvedObject: { kind: 'Pod', name: 'web-1-abc', namespace: involved }
    }) as any;
  await consumer.onEvent('add', ev('globex', 'acme'), 'fra');
  assert.equal(upserts.length, 0);
  await consumer.onEvent('add', ev('globex', 'globex'), 'fra');
  await consumer.onEvent('add', ev('acme', 'acme'), 'home');
  assert.deepEqual(
    upserts.map((u) => u.where.key),
    ['fra:event:ev1', 'event:ev1']
  );
});

test('the guard on each cluster only expects policies for its own namespaces', async () => {
  const prisma: any = {
    project: {
      findMany: async () => [
        { namespace: 'acme', environments: [{ namespace: 'acme', clusterId: 'home' }] },
        { namespace: 'globex', environments: [{ namespace: 'globex', clusterId: 'fra' }] }
      ]
    },
    environment: {
      findUnique: async ({ where }: any) =>
        ENVIRONMENTS.find((e) => e.namespace === where.namespace) ?? null
    },
    servicePort: { findMany: async () => [] },
    database: { findMany: async () => [], count: async () => 0 },
    ingress: { count: async () => 0 }
  };
  const home = new PrismaGuardDesired(prisma, async () => false, {} as any);
  const fra = new PrismaGuardDesired(
    prisma,
    async () => false,
    {} as any,
    async () => null,
    async () => [],
    'fra'
  );
  const namespacesOf = async (desired: PrismaGuardDesired) =>
    (await desired.expected('NetworkPolicy')).map((key) => key.namespace);
  assert.deepEqual(await namespacesOf(home), ['acme']);
  assert.deepEqual(await namespacesOf(fra), ['globex']);
  const key = (namespace: string) => ({
    kind: 'NetworkPolicy' as const,
    namespace,
    name: TENANT_DENY_POLICY
  });
  assert.equal(await home.desired(key('globex'), null), null);
  assert.equal(await fra.desired(key('acme'), null), null);
});

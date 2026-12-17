import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { NodePoolsService } from '../src/nodes/node-pools.service';
import { NodesService, poolAppliesToCluster } from '../src/nodes/nodes.service';
import { K8sNodeInformerService } from '../src/kubernetes/k8s-node-informer.service';

function registry(opts: { kcs?: Record<string, unknown>; namespaces?: Record<string, string> }) {
  const kcs = opts.kcs ?? {};
  return {
    usableIds: () => Object.keys(kcs).filter((id) => kcs[id] !== null),
    kc: (id: string) => (kcs[id] as any) ?? null,
    require: (id: string) => {
      const kc = kcs[id];
      if (!kc) throw new Error(`cluster ${id} not connected`);
      return kc;
    },
    clusterOf: async (ns: string) => opts.namespaces?.[ns] ?? 'home',
    clusterForOrg: async () => 'home',
    name: (id: string) => id
  };
}

function nodesService(prisma: any, reg: any, k8s: any = {}) {
  const authz = { isUnrestrictedSuperAdmin: async () => true };
  return new NodesService(
    prisma,
    k8s,
    authz as any,
    {} as any,
    { log: async () => undefined } as any,
    reg
  );
}

test('a pool bound to one cluster does not apply on another', () => {
  assert.equal(poolAppliesToCluster(null, 'fra'), true);
  assert.equal(poolAppliesToCluster('fra', 'fra'), true);
  assert.equal(poolAppliesToCluster('fra', 'home'), false);
  assert.equal(poolAppliesToCluster('fra', null), false);
  assert.equal(poolAppliesToCluster(null, null), true);
});

test('upserting a node row keys it by cluster and name', async () => {
  const wheres: any[] = [];
  const prisma = {
    node: {
      findUnique: async (args: any) => {
        wheres.push(args.where);
        return null;
      },
      upsert: async (args: any) => {
        wheres.push(args.where);
        assert.equal(args.create.clusterId, 'fra');
        return {};
      }
    }
  };
  const service = nodesService(prisma, registry({}));
  await service.upsertNodeRow(
    { name: 'n1', labels: {}, taints: [], schedulable: true },
    new Date(),
    'fra'
  );
  assert.deepEqual(wheres, [
    { clusterId_name: { clusterId: 'fra', name: 'n1' } },
    { clusterId_name: { clusterId: 'fra', name: 'n1' } }
  ]);
});

test('removing a node only deletes the row on its own cluster', async () => {
  const deletes: any[] = [];
  const prisma = { node: { deleteMany: async (args: any) => deletes.push(args.where) } };
  const service = nodesService(prisma, registry({}));
  await service.removeNodeByName('n1', 'fra');
  assert.deepEqual(deletes, [{ clusterId: 'fra', name: 'n1' }]);
});

test('org placement only names nodes on the workload cluster', async () => {
  const rows = [
    { mode: 'allow', node: { clusterId: 'home', name: 'h1' } },
    { mode: 'allow', node: { clusterId: 'fra', name: 'f1' } },
    { mode: 'deny', node: { clusterId: 'fra', name: 'f2' } }
  ];
  const prisma = {
    orgNodeAssignment: {
      findMany: async (args: any) =>
        rows
          .filter((r) => !args.where.node || r.node.clusterId === args.where.node.clusterId)
          .map((r) => ({ ...r, cpuLimit: null, memoryLimit: null, maxServices: null }))
    }
  };
  const service = nodesService(prisma, registry({ namespaces: { 'app-fra': 'fra' } }));
  const fra = await service.getPlacementForOrg('org1', { namespace: 'app-fra' });
  assert.deepEqual(fra.allowedNodes, ['f1']);
  assert.deepEqual(fra.deniedNodes, ['f2']);
  const home = await service.getPlacementForOrg('org1');
  assert.deepEqual(home.allowedNodes, ['h1']);
  assert.deepEqual(home.deniedNodes, []);
});

test('placement ignores a pool bound to another cluster', async () => {
  const prisma = {
    nodePool: {
      findUnique: async () => ({
        clusterId: 'fra',
        slug: 'gpu',
        nodeSelector: [{ key: 'gpu', operator: 'Exists' }],
        tolerations: [],
        affinityMode: 'required'
      })
    }
  };
  const service = nodesService(prisma, registry({ namespaces: { 'app-fra': 'fra' } }));
  assert.equal(await service.resolvePool('p1', { clusterId: 'home' }), null);
  assert.notEqual(await service.resolvePool('p1', { namespace: 'app-fra' }), null);
  assert.equal(await service.resolvePool('p1'), null);
});

test('assigning a pool bound to another cluster is a 400', async () => {
  const prisma = { nodePool: { findUnique: async () => ({ clusterId: 'fra' }) } };
  const service = nodesService(prisma, registry({}));
  await assert.rejects(
    service.assertPoolAssignable({ nodePoolId: 'p1', userId: 'u1', namespace: 'app-home' }),
    (e: unknown) => e instanceof BadRequestException
  );
  await service.assertPoolAssignable({ nodePoolId: 'p1', userId: 'u1', clusterId: 'fra' });
});

test('cordon goes to the cluster that owns the node', async () => {
  const patched: string[] = [];
  const memberKc = {
    makeApiClient: () => ({
      patchNode: async (name: string, patch: any) => {
        patched.push(`fra/${name}`);
        return { body: { metadata: { name }, spec: { unschedulable: patch.spec.unschedulable } } };
      }
    })
  };
  const prisma = {
    node: {
      findUnique: async () => ({ id: 'n1', clusterId: 'fra', name: 'n1', schedulable: true }),
      upsert: async (args: any) => {
        assert.deepEqual(args.where, { clusterId_name: { clusterId: 'fra', name: 'n1' } });
        return {};
      },
      update: async () => ({})
    },
    pod: { findMany: async () => [] }
  };
  const k8s = {
    patchNode: async () => {
      throw new Error('home must not be patched');
    }
  };
  const service = nodesService(prisma, registry({ kcs: { fra: memberKc } }), k8s);
  await service.updateNode('n1', { schedulable: false });
  assert.deepEqual(patched, ['fra/n1']);
});

class FakeInformer extends EventEmitter {
  started = 0;

  stoppedCount = 0;

  async start() {
    this.started += 1;
  }

  async stop() {
    this.stoppedCount += 1;
  }
}

function informerHarness(kcs: Record<string, unknown>) {
  const removed: string[] = [];
  const reg = registry({ kcs });
  const informers = new Map<unknown, FakeInformer>();
  const service = new K8sNodeInformerService(
    reg as any,
    { isLeader: () => true } as any,
    {
      removeNodeByName: async (name: string, clusterId: string) =>
        removed.push(`${clusterId}/${name}`),
      upsertNodeRow: async () => undefined
    } as any
  );
  (service as any).makeInformer = (kc: unknown) => {
    const inf = new FakeInformer();
    informers.set(kc, inf);
    return inf;
  };
  (service as any).removeAfterMs = 5;
  return { service, removed, informers, kcs };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test('the node informer runs one watch per usable cluster and follows the registry', async () => {
  const home = {};
  const fra = {};
  const { service, informers, kcs } = informerHarness({ home, fra });
  await service.reconcile();
  assert.deepEqual(service.watchedClusters().sort(), ['fra', 'home']);
  delete kcs.fra;
  await service.reconcile();
  assert.deepEqual(service.watchedClusters(), ['home']);
  assert.equal(informers.get(fra)!.stoppedCount, 1);
  await service.onModuleDestroy();
});

test('a node deleted on one cluster is removed only from that cluster', async () => {
  const kcs = {
    home: { makeApiClient: () => ({ readNode: async () => ({}) }) },
    fra: {
      makeApiClient: () => ({
        readNode: async () => {
          throw Object.assign(new Error('not found'), { statusCode: 404 });
        }
      })
    }
  };
  const { service, removed } = informerHarness(kcs);
  await (service as any).onNodeEvent('delete', { metadata: { name: 'n1' } }, 'fra');
  await (service as any).onNodeEvent('delete', { metadata: { name: 'n1' } }, 'home');
  await settle();
  assert.deepEqual(removed, ['fra/n1']);
  await service.onModuleDestroy();
});

test('an unreachable cluster never prunes its nodes', async () => {
  const { service, removed } = informerHarness({ fra: null });
  await (service as any).onNodeEvent('delete', { metadata: { name: 'n1' } }, 'fra');
  await settle();
  assert.deepEqual(removed, []);
  await service.onModuleDestroy();
});

function poolsService(opts: { pool?: any; elsewhere?: number; clusters?: string[] }) {
  const updates: any[] = [];
  const count = async () => opts.elsewhere ?? 0;
  const prisma = {
    cluster: {
      findUnique: async (args: any) =>
        (opts.clusters ?? ['home', 'fra']).includes(args.where.id) ? { id: args.where.id } : null
    },
    nodePool: {
      findUnique: async () => opts.pool ?? { id: 'p1', clusterId: null },
      update: async (args: any) => {
        updates.push(args.data);
        return { id: 'p1', ...args.data };
      }
    },
    deployment: { count },
    job: { count },
    database: { count }
  };
  return { service: new NodePoolsService(prisma as any), updates };
}

test('a pool binds only to a cluster that exists, and null means any cluster', async () => {
  const { service, updates } = poolsService({});
  await assert.rejects(
    service.update('p1', { clusterId: 'nope' }),
    (e: unknown) => e instanceof BadRequestException
  );
  await service.update('p1', { clusterId: 'fra' });
  await service.update('p1', { clusterId: null });
  assert.deepEqual(updates, [
    { cluster: { connect: { id: 'fra' } } },
    { cluster: { disconnect: true } }
  ]);
});

test('rebinding a pool used on other clusters is a 409 that counts the workloads', async () => {
  const { service, updates } = poolsService({ elsewhere: 1 });
  await assert.rejects(
    service.update('p1', { clusterId: 'fra' }),
    (e: unknown) => e instanceof ConflictException && /3 workloads/.test((e as Error).message)
  );
  assert.deepEqual(updates, []);
});

function allowListService(rows: { mode: string; clusterId: string; name: string }[]) {
  const prisma = {
    orgNodeAssignment: {
      findMany: async () =>
        rows.map((r) => ({
          mode: r.mode,
          node: { clusterId: r.clusterId, name: r.name },
          cpuLimit: null,
          memoryLimit: null,
          maxServices: null
        }))
    },
    nodePool: { findUnique: async () => null }
  };
  return nodesService(prisma, registry({ namespaces: { 'app-fra': 'fra' } }));
}

test('an org allowed only on another cluster fails closed at deploy time', async () => {
  const service = allowListService([
    { mode: 'allow', clusterId: 'home', name: 'h1' },
    { mode: 'deny', clusterId: 'fra', name: 'f2' }
  ]);
  await assert.rejects(
    service.getPlacementForOrg('org1', { namespace: 'app-fra' }),
    (e: unknown) =>
      e instanceof ConflictException &&
      /restricted to nodes on home, and none of them are on fra/.test((e as Error).message)
  );
  const home = await service.getPlacementForOrg('org1', { namespace: 'app-home' });
  assert.deepEqual(home.allowedNodes, ['h1']);
  assert.deepEqual(home.deniedNodes, []);
});

test('deny rows on other clusters never restrict a workload', async () => {
  const service = allowListService([{ mode: 'deny', clusterId: 'home', name: 'h1' }]);
  const fra = await service.getPlacementForOrg('org1', { namespace: 'app-fra' });
  assert.equal(fra.allowedNodes, null);
  assert.deepEqual(fra.deniedNodes, []);
});

test('assigning placement for an org allowed only elsewhere is refused', async () => {
  const service = allowListService([{ mode: 'allow', clusterId: 'home', name: 'h1' }]);
  await assert.rejects(
    service.assertPoolAssignable({
      nodePoolId: null,
      userId: 'u1',
      namespace: 'app-fra',
      organizationId: 'org1'
    }),
    (e: unknown) => e instanceof ConflictException
  );
  await service.assertPoolAssignable({
    userId: 'u1',
    namespace: 'app-fra',
    organizationId: 'org1'
  });
  await assert.rejects(
    service.assertOrgPlaceable({ namespace: 'app-fra', organizationId: 'org1' }),
    (e: unknown) => e instanceof ConflictException
  );
});

function tenantPools(opts: {
  projectEnvs?: string[];
  orgCluster?: string;
  memberships?: string[];
}) {
  const where: any[] = [];
  const viewed: string[] = [];
  const prisma = {
    project: {
      findUnique: async () => ({
        organizationId: 'org1',
        environments: (opts.projectEnvs ?? []).map((clusterId) => ({ clusterId }))
      })
    },
    organizationMember: {
      findMany: async () => (opts.memberships ?? []).map((organizationId) => ({ organizationId }))
    },
    nodePool: {
      findMany: async (args: any) => {
        where.push(args.where);
        return [];
      }
    }
  };
  const authz = {
    requireProjectView: async (projectId: string) => {
      viewed.push(projectId);
      return {};
    }
  };
  const reg = {
    clusterForOrg: async (org: string) => (org === 'org2' ? 'fra' : (opts.orgCluster ?? 'home'))
  };
  return { service: new NodePoolsService(prisma as any, authz as any, reg as any), where, viewed };
}

test('tenants only see pools for their project cluster or for any cluster', async () => {
  const { service, where, viewed } = tenantPools({ projectEnvs: ['fra'] });
  await service.listSelectable(await service.callerClusters('u1', 'p1'));
  assert.deepEqual(viewed, ['p1']);
  assert.deepEqual(where[0], {
    userSelectable: true,
    OR: [{ clusterId: null }, { clusterId: { in: ['fra'] } }]
  });
});

test('without a project, tenants see pools for the clusters of their orgs', async () => {
  const { service } = tenantPools({ memberships: ['org1', 'org2'] });
  assert.deepEqual((await service.callerClusters('u1', null)).sort(), ['fra', 'home']);
});

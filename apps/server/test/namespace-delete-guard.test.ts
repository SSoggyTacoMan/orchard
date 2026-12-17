import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { EnvironmentsService } from '../src/projects/environments.service';
import { ProjectsService } from '../src/projects/projects.service';
import { AdminService } from '../src/admin/admin.service';
import { K8sNamespaceService } from '../src/kubernetes/k8s-namespace.service';
import { fakeClusterRegistry } from './support/cluster-registry-fake';

const STAGING = {
  id: 'e2',
  projectId: 'p1',
  name: 'Staging',
  slug: 'staging',
  namespace: 'acme-shop-staging',
  clusterId: 'fra',
  isDefault: false,
  isProduction: false,
  project: { id: 'p1', organizationId: 'o1', namespace: 'acme-shop' }
};

function coreDeleting(outcome: 'ok' | '404' | 'error', calls: string[]) {
  return {
    makeApiClient: () => ({
      deleteNamespace: async (name: string) => {
        calls.push(name);
        if (outcome === '404') throw { response: { statusCode: 404, body: {} } };
        if (outcome === 'error') {
          throw { response: { statusCode: 500, body: { message: 'etcd timeout' } } };
        }
        return {};
      }
    })
  };
}

function world(
  opts: {
    fra?: 'ready' | 'unreachable';
    fraDelete?: 'ok' | '404' | 'error';
    homeDelete?: 'ok' | '404' | 'error';
  } = {}
) {
  const k8sCalls: string[] = [];
  const homeKc = coreDeleting(opts.homeDelete ?? 'ok', k8sCalls);
  const fraKc = coreDeleting(opts.fraDelete ?? 'ok', k8sCalls);
  const registry = fakeClusterRegistry(homeKc, {
    namespaces: { 'acme-shop': 'home', 'acme-shop-staging': 'fra' },
    members: {
      fra: { kc: opts.fra === 'unreachable' ? null : fraKc, status: opts.fra ?? 'ready' }
    }
  });
  const writes: string[] = [];
  const envRows = new Map<string, any>([
    [
      'e1',
      {
        ...STAGING,
        id: 'e1',
        name: 'Production',
        slug: 'production',
        namespace: 'acme-shop',
        clusterId: 'home',
        isDefault: true,
        isProduction: true
      }
    ],
    ['e2', { ...STAGING }]
  ]);
  const projects = new Map<string, any>([
    ['p1', { id: 'p1', name: 'Shop', slug: 'shop', namespace: 'acme-shop', organizationId: 'o1' }]
  ]);
  const orgs = new Map<string, any>([['o1', { id: 'o1', name: 'Acme', slug: 'acme' }]]);
  const prisma: any = {
    environment: {
      findUnique: async ({ where }: any) => envRows.get(where.id) ?? null,
      count: async () => envRows.size,
      findFirst: async ({ where }: any) =>
        [...envRows.values()].find(
          (e) => e.projectId === where.projectId && !where.namespace.notIn.includes(e.namespace)
        ) ?? null,
      deleteMany: async ({ where }: any) => {
        writes.push(`environment.delete:${where.id}`);
        envRows.delete(where.id);
        return { count: 1 };
      }
    },
    project: {
      findUnique: async ({ where }: any) => {
        const project = projects.get(where.id);
        if (!project) return null;
        return {
          ...project,
          organization: orgs.get(project.organizationId),
          environments: [...envRows.values()]
            .filter((e) => e.projectId === project.id)
            .map((e) => ({ namespace: e.namespace, clusterId: e.clusterId }))
        };
      },
      findMany: async ({ where }: any) =>
        [...projects.values()]
          .filter((p) => p.organizationId === where.organizationId)
          .map((p) => ({
            id: p.id,
            namespace: p.namespace,
            environments: [...envRows.values()]
              .filter((e) => e.projectId === p.id)
              .map((e) => ({ namespace: e.namespace, clusterId: e.clusterId }))
          })),
      findFirst: async ({ where }: any) =>
        [...projects.values()].find((p) => p.organizationId === where.organizationId) ?? null,
      deleteMany: async ({ where }: any) => {
        writes.push(`project.delete:${where.id}`);
        projects.delete(where.id);
        for (const [id, env] of envRows) if (env.projectId === where.id) envRows.delete(id);
        return { count: 1 };
      }
    },
    organization: {
      findUnique: async ({ where }: any) => orgs.get(where.id) ?? null,
      delete: async ({ where }: any) => {
        writes.push(`organization.delete:${where.id}`);
        orgs.delete(where.id);
      }
    },
    projectMember: { findMany: async () => [], count: async () => 0 },
    organizationMember: { deleteMany: async () => ({ count: 0 }) },
    apiToken: { deleteMany: async () => ({ count: 0 }) }
  };
  prisma.$transaction = async (fn: (tx: any) => Promise<unknown>) => fn(prisma);

  const k8sNamespace = new K8sNamespaceService(
    prisma,
    { kc: homeKc } as any,
    { canCoordinate: false } as any,
    registry
  );
  (k8sNamespace as any).applyProjectDatabaseIngress = async () => {};
  const teardown = {
    teardown: async (scope: any) => {
      writes.push(`teardown:${scope.namespace}`);
      return { failures: [] };
    }
  };
  const audit = { log: async () => {} };
  const environments = new EnvironmentsService(
    prisma,
    k8sNamespace,
    {} as any,
    audit as any,
    { emit: () => {} } as any,
    {} as any,
    teardown as any,
    registry
  );
  const projectsService = Object.create(ProjectsService.prototype) as any;
  Object.assign(projectsService, {
    prisma,
    teardown,
    k8sNamespace,
    registry,
    audit,
    tailscaleService: { cleanupNamespace: async () => {} },
    membershipCache: { revoked: () => {} }
  });
  const admin = Object.create(AdminService.prototype) as any;
  Object.assign(admin, {
    prisma,
    registry,
    audit,
    moduleRef: { get: () => projectsService }
  });
  return {
    environments,
    projects: projectsService as ProjectsService,
    admin: admin as AdminService,
    writes,
    k8sCalls,
    envRows,
    projectRows: projects,
    orgRows: orgs
  };
}

const ACTOR = { userId: 'u1' };

test('deleting an environment on a down member cluster is refused before anything changes', async () => {
  const w = world({ fra: 'unreachable' });
  await assert.rejects(
    () => w.environments.deleteEnvironment('e2', ACTOR, 'Staging'),
    (err: any) =>
      err instanceof ServiceUnavailableException &&
      /fra is unreachable, so the Staging environment can't be deleted until it's back/.test(
        (err.getResponse() as any).message
      )
  );
  assert.deepEqual(w.writes, []);
  assert.deepEqual(w.k8sCalls, []);
  assert.ok(w.envRows.has('e2'));
});

test('a member that is connected but not ready also refuses the delete', async () => {
  const w = world();
  const clusters: Map<string, any> = (w.environments as any).registry.clusters;
  clusters.get('fra').status = 'connecting';
  await assert.rejects(
    () => w.environments.deleteEnvironment('e2', ACTOR, 'Staging'),
    ServiceUnavailableException
  );
  assert.deepEqual(w.writes, []);
  assert.deepEqual(w.k8sCalls, []);
});

test('a failed namespace delete keeps the environment row', async () => {
  const w = world({ fraDelete: 'error' });
  await assert.rejects(
    () => w.environments.deleteEnvironment('e2', ACTOR, 'Staging'),
    BadRequestException
  );
  assert.deepEqual(w.k8sCalls, ['acme-shop-staging']);
  assert.ok(w.envRows.has('e2'));
  assert.ok(!w.writes.includes('environment.delete:e2'));
});

test('a live 404 for the namespace removes the environment row', async () => {
  const w = world({ fraDelete: '404' });
  const result = await w.environments.deleteEnvironment('e2', ACTOR, 'Staging');
  assert.equal(result.success, true);
  assert.deepEqual(w.k8sCalls, ['acme-shop-staging']);
  assert.ok(!w.envRows.has('e2'));
  assert.deepEqual(w.writes, ['teardown:acme-shop-staging', 'environment.delete:e2']);
});

test('a successful namespace delete removes the environment row', async () => {
  const w = world();
  await w.environments.deleteEnvironment('e2', ACTOR, 'Staging');
  assert.ok(!w.envRows.has('e2'));
});

test('the cluster-side removal path is refused while the member is down', async () => {
  const w = world({ fra: 'unreachable' });
  await assert.rejects(
    () =>
      w.environments.deleteEnvironmentFromCluster('e2', {
        reason: 'k8s',
        source: 'mirror.watch',
        namespace: 'acme-shop-staging'
      }),
    ServiceUnavailableException
  );
  assert.deepEqual(w.writes, []);
  assert.ok(w.envRows.has('e2'));
});

test('deleting a project with an environment on a down member is refused before anything changes', async () => {
  const w = world({ fra: 'unreachable' });
  await assert.rejects(
    () =>
      w.projects.deleteProjectFromCluster('p1', {
        reason: 'k8s',
        source: 'mirror.watch',
        namespace: 'acme-shop'
      }),
    (err: any) =>
      err instanceof ServiceUnavailableException &&
      /fra is unreachable, so the Shop project can't be deleted/.test(
        (err.getResponse() as any).message
      )
  );
  assert.deepEqual(w.writes, []);
  assert.deepEqual(w.k8sCalls, []);
  assert.ok(w.projectRows.has('p1'));
  assert.equal(w.envRows.size, 2);
});

test('a project is kept when a non-default environment namespace fails to delete', async () => {
  const w = world({ fraDelete: 'error' });
  await assert.rejects(() =>
    w.projects.deleteProjectFromCluster('p1', {
      reason: 'k8s',
      source: 'mirror.watch',
      namespace: 'acme-shop'
    })
  );
  assert.ok(w.projectRows.has('p1'));
  assert.equal(w.envRows.size, 2);
  assert.ok(!w.writes.some((entry) => entry.startsWith('project.delete')));
});

test('a project is kept when its home namespace fails to delete', async () => {
  const w = world({ homeDelete: 'error' });
  await assert.rejects(() =>
    w.projects.deleteProjectFromCluster('p1', {
      reason: 'k8s',
      source: 'mirror.watch',
      namespace: 'acme-shop'
    })
  );
  assert.ok(w.projectRows.has('p1'));
  assert.deepEqual(w.k8sCalls, ['acme-shop']);
});

test('a project is removed once every namespace is deleted or already gone', async () => {
  const w = world({ homeDelete: '404' });
  await w.projects.deleteProjectFromCluster('p1', {
    reason: 'k8s',
    source: 'mirror.watch',
    namespace: 'acme-shop'
  });
  assert.deepEqual(w.k8sCalls.sort(), ['acme-shop', 'acme-shop-staging']);
  assert.ok(!w.projectRows.has('p1'));
});

test('deleting an org with an environment on a down member is refused before anything changes', async () => {
  const w = world({ fra: 'unreachable' });
  await assert.rejects(
    () => w.admin.deleteOrganization('o1', 'u1'),
    (err: any) =>
      err instanceof ServiceUnavailableException &&
      /fra is unreachable, so the Acme organization can't be deleted/.test(
        (err.getResponse() as any).message
      )
  );
  assert.deepEqual(w.writes, []);
  assert.deepEqual(w.k8sCalls, []);
  assert.ok(w.orgRows.has('o1'));
});

test('deleting an org deletes every namespace before the org row', async () => {
  const w = world();
  await w.admin.deleteOrganization('o1', 'u1');
  assert.deepEqual(w.k8sCalls.sort(), ['acme-shop', 'acme-shop-staging']);
  assert.deepEqual(w.writes.slice(-2), ['project.delete:p1', 'organization.delete:o1']);
  assert.ok(!w.orgRows.has('o1'));
});

test('an org is kept when one of its namespaces fails to delete', async () => {
  const w = world({ fraDelete: 'error' });
  await assert.rejects(() => w.admin.deleteOrganization('o1', 'u1'));
  assert.ok(w.orgRows.has('o1'));
  assert.ok(w.projectRows.has('p1'));
  assert.equal(w.envRows.size, 2);
});

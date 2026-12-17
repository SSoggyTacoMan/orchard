import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import {
  K8sNamespaceService,
  NAMESPACE_ENVIRONMENT_ANNOTATION
} from '../src/kubernetes/k8s-namespace.service';
import { fakeClusterRegistry } from './support/cluster-registry-fake';

function namespaceService(policy: () => Promise<void>) {
  const calls: string[] = [];
  const core = {
    createNamespace: async () => {
      calls.push('create');
    },
    deleteNamespace: async (name: string) => {
      calls.push(`delete:${name}`);
    }
  };
  const kubernetes: any = {
    kc: { makeApiClient: () => core },
    ensureKubeConfig: () => {},
    isCiliumAvailable: async () => false,
    tenantExceptCidrs: async () => []
  };
  const prisma: any = { environment: { findUnique: async () => null } };
  const service: any = new K8sNamespaceService(
    prisma,
    kubernetes,
    { canCoordinate: false } as any,
    fakeClusterRegistry(kubernetes.kc)
  );
  service.policyRetryDelaysMs = [0, 0];
  service.createNetworkPolicy = async () => {
    calls.push('policy');
    await policy();
  };
  service.bootstrapTenantSecretsRbac = async () => {
    calls.push('rbac');
  };
  return { service: service as K8sNamespaceService, calls };
}

test('a namespace whose default-deny cannot be applied is removed and the call fails', async () => {
  const { service, calls } = namespaceService(async () => {
    throw new Error('apiserver unavailable');
  });
  await assert.rejects(() => service.createNamespace('acme-web'), ServiceUnavailableException);
  assert.deepEqual(calls, ['create', 'policy', 'policy', 'policy', 'delete:acme-web']);
});

test('a failed removal still fails the call', async () => {
  const { service, calls } = namespaceService(async () => {
    throw new Error('apiserver unavailable');
  });
  (service as any).kubernetes.kc.makeApiClient = () => ({
    createNamespace: async () => {},
    deleteNamespace: async () => {
      calls.push('delete-failed');
      throw new Error('gone');
    }
  });
  await assert.rejects(() => service.createNamespace('acme-web'), ServiceUnavailableException);
  assert.ok(calls.includes('delete-failed'));
  assert.ok(!calls.includes('rbac'));
});

test('a transient policy failure is retried and the namespace is kept', async () => {
  let attempts = 0;
  const { service, calls } = namespaceService(async () => {
    attempts += 1;
    if (attempts < 3) throw new Error('flaky');
  });
  const result = await service.createNamespace('acme-web');
  assert.equal(result.created, true);
  assert.deepEqual(calls, ['create', 'policy', 'policy', 'policy', 'rbac']);
});

test('the policy is applied before the service reports the namespace as created', async () => {
  const { service, calls } = namespaceService(async () => {});
  await service.createNamespace('acme-web');
  assert.ok(calls.indexOf('policy') > calls.indexOf('create'));
  assert.ok(calls.indexOf('policy') < calls.indexOf('rbac'));
});

function existingNamespaceService(opts: {
  existing: { labels?: Record<string, string>; annotations?: Record<string, string> };
  envs?: Record<string, { id: string; clusterId: string }>;
  members?: Record<string, unknown>;
}) {
  const calls: string[] = [];
  const core = {
    createNamespace: async () => {
      calls.push('create');
      throw Object.assign(new Error('exists'), { response: { statusCode: 409 } });
    },
    readNamespace: async (name: string) => ({
      body: {
        metadata: { name, labels: opts.existing.labels, annotations: opts.existing.annotations }
      }
    }),
    patchNamespace: async (_name: string, patch: any) => {
      calls.push(`patch:${JSON.stringify(patch.metadata.annotations)}`);
    },
    deleteNamespace: async (name: string) => {
      calls.push(`delete:${name}`);
    }
  };
  const kc = { makeApiClient: () => core };
  const envs = opts.envs ?? {};
  const prisma: any = {
    environment: { findUnique: async ({ where }: any) => envs[where.namespace] ?? null }
  };
  const members = Object.fromEntries(Object.keys(opts.members ?? {}).map((id) => [id, { kc }]));
  const service: any = new K8sNamespaceService(
    prisma,
    { kc, ensureKubeConfig: () => {} } as any,
    { canCoordinate: false } as any,
    fakeClusterRegistry(kc, {
      namespaces: Object.fromEntries(Object.entries(envs).map(([ns, e]) => [ns, e.clusterId])),
      members
    })
  );
  service.bootstrapTenantSecretsRbac = async () => {
    calls.push('rbac');
  };
  return { service: service as K8sNamespaceService, calls };
}

test('a namespace Orchard did not create is refused and left alone', async () => {
  const { service, calls } = existingNamespaceService({ existing: { labels: {} } });
  await assert.rejects(
    () => service.createNamespace('acme-web', undefined, {}, { environmentId: 'env-1' }),
    ConflictException
  );
  assert.deepEqual(calls, ['create']);
});

test('a managed namespace stamped for another environment is refused', async () => {
  const { service, calls } = existingNamespaceService({
    existing: {
      labels: { 'orchard.my/managed': 'true' },
      annotations: { [NAMESPACE_ENVIRONMENT_ANNOTATION]: 'env-other' }
    }
  });
  await assert.rejects(
    () => service.createNamespace('acme-web', undefined, {}, { environmentId: 'env-1' }),
    ConflictException
  );
  assert.deepEqual(calls, ['create']);
});

test('a member namespace without the environment stamp is refused', async () => {
  const { service } = existingNamespaceService({
    existing: { labels: { 'orchard.my/managed': 'true' } },
    envs: { 'acme-web': { id: 'env-1', clusterId: 'fra' } },
    members: { fra: true }
  });
  await assert.rejects(
    () => service.createNamespace('acme-web', undefined, {}, { environmentId: 'env-1' }),
    ConflictException
  );
});

test('our own stamped namespace is accepted', async () => {
  const { service, calls } = existingNamespaceService({
    existing: {
      labels: { 'orchard.my/managed': 'true' },
      annotations: { [NAMESPACE_ENVIRONMENT_ANNOTATION]: 'env-1' }
    },
    envs: { 'acme-web': { id: 'env-1', clusterId: 'fra' } },
    members: { fra: true }
  });
  const result = await service.createNamespace(
    'acme-web',
    undefined,
    {},
    { environmentId: 'env-1' }
  );
  assert.equal(result.created, false);
  assert.equal(result.clusterId, 'fra');
  assert.deepEqual(calls, ['create', 'rbac']);
});

test('a legacy home namespace recorded for this environment is accepted and stamped', async () => {
  const { service, calls } = existingNamespaceService({
    existing: { labels: { 'orchard.my/managed': 'true' } },
    envs: { 'acme-web': { id: 'env-1', clusterId: 'home' } }
  });
  const result = await service.createNamespace('acme-web');
  assert.equal(result.created, false);
  assert.deepEqual(calls, [
    'create',
    `patch:${JSON.stringify({ [NAMESPACE_ENVIRONMENT_ANNOTATION]: 'env-1' })}`,
    'rbac'
  ]);
});

test('a new namespace is created on the environment cluster and stamped', async () => {
  const bodies: any[] = [];
  const homeCore = {
    createNamespace: async () => {
      throw new Error('must not create on home');
    }
  };
  const memberCore = {
    createNamespace: async (body: any) => {
      bodies.push(body);
    }
  };
  const service: any = new K8sNamespaceService(
    { environment: { findUnique: async () => null } } as any,
    { kc: { makeApiClient: () => homeCore } } as any,
    { canCoordinate: false } as any,
    fakeClusterRegistry(
      { makeApiClient: () => homeCore },
      {
        members: { fra: { kc: { makeApiClient: () => memberCore } } },
        orgs: { 'org-1': 'fra' }
      }
    )
  );
  const policies: string[] = [];
  service.createNetworkPolicy = async (ns: string, clusterId: string) => {
    policies.push(`${ns}@${clusterId}`);
  };
  service.applyAbuseGuards = async () => {};
  service.bootstrapTenantSecretsRbac = async () => {};
  const result = await service.createNamespace(
    'acme-web',
    undefined,
    {},
    {
      organizationId: 'org-1',
      environmentId: 'env-9'
    }
  );
  assert.equal(result.clusterId, 'fra');
  assert.deepEqual(policies, ['acme-web@fra']);
  assert.equal(bodies[0].metadata.annotations[NAMESPACE_ENVIRONMENT_ANNOTATION], 'env-9');
});

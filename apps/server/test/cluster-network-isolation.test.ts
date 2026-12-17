import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KubernetesService } from '../src/kubernetes/kubernetes.service';
import { ApplyExecutorService } from '../src/apply/apply-executor.service';
import { applyDedupeKey } from '../src/apply/apply-queue.service';
import { K8sNetworkService } from '../src/kubernetes/k8s-network.service';
import { fakeClusterRegistry } from './support/cluster-registry-fake';
import * as k8s from '@kubernetes/client-node';
import { K8sNamespaceService } from '../src/kubernetes/k8s-namespace.service';
import { GuardConsumer } from '../src/engine/consumers/guard.consumer';
import { TENANT_DENY_POLICY } from '../src/kubernetes/security-policies';

function clusterKc(nodeIp: string, apiserverIp: string, server: string) {
  return {
    makeApiClient: () => ({
      listNode: async () => ({
        body: { items: [{ status: { addresses: [{ type: 'InternalIP', address: nodeIp }] } }] }
      }),
      readNamespacedService: async () => ({ body: { spec: { clusterIP: '10.96.0.1' } } }),
      readNamespacedEndpoints: async () => ({
        body: { subsets: [{ addresses: [{ ip: apiserverIp }], ports: [{ port: 6443 }] }] }
      })
    }),
    getCurrentCluster: () => ({ server })
  };
}

function kubernetesWith(registry: any, homeKc: any): KubernetesService {
  const kube = new KubernetesService({} as any, { get: () => registry } as any);
  kube.kc = homeKc;
  return kube;
}

test('each cluster gets only its own addresses in its egress excepts', async () => {
  const homeKc = clusterKc('198.51.100.10', '198.51.100.20', 'https://198.51.100.20:6443');
  const fraKc = clusterKc('203.0.113.10', '203.0.113.20', 'https://203.0.113.20:6443');
  const registry = fakeClusterRegistry(homeKc, {
    members: { fra: { kc: fraKc, settings: { extraDenyCidrs: '192.0.2.0/24' } } }
  });
  const kube = kubernetesWith(registry, homeKc);

  const home = await kube.clusterExceptCidrs();
  const fra = await kube.clusterExceptCidrs({ clusterId: 'fra' });

  assert.ok(home.includes('198.51.100.10/32'));
  assert.ok(!home.some((c) => c.startsWith('203.0.113.')));
  assert.ok(!home.includes('192.0.2.0/24'));
  assert.ok(fra.includes('203.0.113.10/32'));
  assert.ok(fra.includes('203.0.113.20/32'));
  assert.ok(fra.includes('192.0.2.0/24'));
  assert.ok(!fra.some((c) => c.startsWith('198.51.100.')));

  const union = await kube.allClusterExceptCidrs();
  assert.ok(union.includes('198.51.100.10/32'));
  assert.ok(union.includes('203.0.113.10/32'));
});

test('a member cluster does not inherit the home deny list from the environment', async () => {
  const previous = process.env.PLATFORM_EXTRA_DENY_CIDRS;
  process.env.PLATFORM_EXTRA_DENY_CIDRS = '192.0.2.0/24';
  try {
    const homeKc = clusterKc('198.51.100.10', '198.51.100.20', 'https://198.51.100.20:6443');
    const fraKc = clusterKc('203.0.113.10', '203.0.113.20', 'https://203.0.113.20:6443');
    const kube = kubernetesWith(
      fakeClusterRegistry(homeKc, { members: { fra: { kc: fraKc } } }),
      homeKc
    );
    assert.ok((await kube.clusterExceptCidrs()).includes('192.0.2.0/24'));
    assert.ok(!(await kube.clusterExceptCidrs({ clusterId: 'fra' })).includes('192.0.2.0/24'));
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_EXTRA_DENY_CIDRS;
    else process.env.PLATFORM_EXTRA_DENY_CIDRS = previous;
  }
});

test('a disconnected member yields no addresses rather than home ones', async () => {
  const homeKc = clusterKc('198.51.100.10', '198.51.100.20', 'https://198.51.100.20:6443');
  const kube = kubernetesWith(
    fakeClusterRegistry(homeKc, { members: { fra: { kc: null, status: 'unreachable' } } }),
    homeKc
  );
  assert.deepEqual(await kube.clusterExceptCidrs({ clusterId: 'fra' }), []);
});

function threeClusters(over: { ams?: Record<string, any> } = {}) {
  const homeKc = clusterKc('198.51.100.10', '198.51.100.20', 'https://198.51.100.21:6443');
  const fraKc = clusterKc('203.0.113.10', '203.0.113.20', 'https://203.0.113.21:6443');
  const amsKc = clusterKc('192.0.2.10', '192.0.2.20', 'https://192.0.2.21:6443');
  const registry = fakeClusterRegistry(homeKc, {
    homeSettings: { extraDenyCidrs: '45.10.0.0/24' },
    members: {
      fra: { kc: fraKc, settings: { extraDenyCidrs: '45.20.0.0/24' } },
      ams: { kc: amsKc, settings: { extraDenyCidrs: '45.30.0.0/24' }, ...over.ams }
    }
  });
  return { kube: kubernetesWith(registry, homeKc), registry };
}

test('tenant excepts add every other cluster apiserver and deny list, never their nodes', async () => {
  const { kube } = threeClusters();

  const home = await kube.tenantExceptCidrs();
  for (const cidr of ['198.51.100.10/32', '198.51.100.20/32', '198.51.100.21/32', '45.10.0.0/24']) {
    assert.ok(home.includes(cidr), `home keeps its own ${cidr}`);
  }
  for (const cidr of ['203.0.113.20/32', '203.0.113.21/32', '45.20.0.0/24']) {
    assert.ok(home.includes(cidr), `home blocks fra ${cidr}`);
  }
  for (const cidr of ['192.0.2.20/32', '192.0.2.21/32', '45.30.0.0/24']) {
    assert.ok(home.includes(cidr), `home blocks ams ${cidr}`);
  }
  assert.ok(!home.includes('203.0.113.10/32'));
  assert.ok(!home.includes('192.0.2.10/32'));

  const fra = await kube.tenantExceptCidrs({ clusterId: 'fra' });
  for (const cidr of ['203.0.113.10/32', '203.0.113.20/32', '45.20.0.0/24']) {
    assert.ok(fra.includes(cidr), `fra keeps its own ${cidr}`);
  }
  for (const cidr of ['198.51.100.20/32', '198.51.100.21/32', '45.10.0.0/24']) {
    assert.ok(fra.includes(cidr), `fra blocks home ${cidr}`);
  }
  for (const cidr of ['192.0.2.20/32', '192.0.2.21/32', '45.30.0.0/24']) {
    assert.ok(fra.includes(cidr), `fra blocks ams ${cidr}`);
  }
  assert.ok(!fra.includes('198.51.100.10/32'));
  assert.ok(!fra.includes('192.0.2.10/32'));

  assert.deepEqual(await kube.clusterExceptCidrs({ clusterId: 'fra' }), [
    '45.20.0.0/24',
    '203.0.113.10/32',
    '203.0.113.20/32',
    '203.0.113.21/32'
  ]);
});

test('an unreachable cluster contributes its last known apiserver, or nothing', async () => {
  const { kube, registry } = threeClusters();
  const before = await kube.tenantExceptCidrs();
  assert.ok(before.includes('192.0.2.20/32'));

  const clusters: Map<string, any> = (registry as any).clusters;
  const ams = clusters.get('ams');
  ams.status = 'unreachable';
  ams.kc = {
    makeApiClient: () => {
      throw new Error('must not call an unreachable cluster');
    },
    getCurrentCluster: () => ({ server: 'https://192.0.2.21:6443' })
  };
  const cached = await kube.tenantExceptCidrs({ refresh: true });
  assert.ok(cached.includes('192.0.2.20/32'));
  assert.ok(cached.includes('192.0.2.21/32'));
  assert.ok(cached.includes('45.30.0.0/24'));

  const cold = threeClusters({ ams: { status: 'unreachable', kc: null } });
  const coldList = await cold.kube.tenantExceptCidrs();
  assert.ok(!coldList.some((c) => c.startsWith('192.0.2.')));
  assert.ok(coldList.includes('45.30.0.0/24'));
  assert.ok(coldList.includes('203.0.113.20/32'));
});

test('a hung foreign apiserver never blocks the tenant except list', async () => {
  const { kube, registry } = threeClusters();
  (kube as any).constructor.FOREIGN_PROBE_TIMEOUT_MS = 20;
  const clusters: Map<string, any> = (registry as any).clusters;
  clusters.get('ams').kc = {
    makeApiClient: () => ({
      readNamespacedService: () => new Promise(() => {}),
      readNamespacedEndpoints: () => new Promise(() => {})
    }),
    getCurrentCluster: () => ({ server: 'https://192.0.2.21:6443' })
  };
  try {
    const list = await kube.tenantExceptCidrs();
    assert.ok(list.includes('198.51.100.10/32'));
    assert.ok(list.includes('45.30.0.0/24'));
  } finally {
    (kube as any).constructor.FOREIGN_PROBE_TIMEOUT_MS = 5000;
  }
});

test('the tenant policy writer and the guard build the same deny policy', async () => {
  const { kube, registry } = threeClusters();
  const written: any[] = [];
  const clusters: Map<string, any> = (registry as any).clusters;
  const fraKc = clusters.get('fra').kc;
  clusters.get('fra').kc = {
    ...fraKc,
    makeApiClient: (api: any) =>
      api === k8s.NetworkingV1Api
        ? { createNamespacedNetworkPolicy: async (_ns: string, body: any) => written.push(body) }
        : fraKc.makeApiClient(api)
  };
  kube.isCiliumAvailable = async () => false;
  const prisma: any = {
    ingress: { count: async () => 0 },
    environment: { findUnique: async () => ({ clusterId: 'fra' }) }
  };
  const namespaces = new K8sNamespaceService(
    prisma,
    kube,
    { canCoordinate: false } as any,
    registry
  );
  await namespaces.createNetworkPolicy('acme-web', 'fra');

  const guard = new GuardConsumer(
    prisma,
    kube,
    { log: async () => {} } as any,
    registry
  ).forCluster('fra');
  const fromGuard = await (guard as any).desired.networkPolicy(
    { kind: 'NetworkPolicy', namespace: 'acme-web', name: TENANT_DENY_POLICY },
    'p1'
  );
  assert.equal(written.length, 1);
  assert.deepEqual(fromGuard.spec, written[0].spec);
  assert.deepEqual(
    await (guard as any).clusterAddresses(),
    await kube.tenantExceptCidrs({ clusterId: 'fra' })
  );
  const excepts = written[0].spec.egress.flatMap((rule: any) =>
    (rule.to ?? []).flatMap((peer: any) => peer.ipBlock?.except ?? [])
  );
  assert.ok(excepts.includes('198.51.100.20/32'));
  assert.ok(excepts.includes('192.0.2.21/32'));
  assert.ok(!excepts.includes('198.51.100.10/32'));
});

async function denyPoliciesOn(memberIngressNamespaces?: string) {
  const { kube, registry } = threeClusters();
  const written: any[] = [];
  const clusters: Map<string, any> = (registry as any).clusters;
  if (memberIngressNamespaces)
    clusters.get('fra').settings.ingressNamespaces = memberIngressNamespaces;
  const fraKc = clusters.get('fra').kc;
  clusters.get('fra').kc = {
    ...fraKc,
    makeApiClient: (api: any) =>
      api === k8s.NetworkingV1Api
        ? { createNamespacedNetworkPolicy: async (_ns: string, body: any) => written.push(body) }
        : fraKc.makeApiClient(api)
  };
  kube.isCiliumAvailable = async () => false;
  const prisma: any = {
    ingress: { count: async () => 0 },
    environment: { findUnique: async () => ({ clusterId: 'fra' }) }
  };
  const namespaces = new K8sNamespaceService(
    prisma,
    kube,
    { canCoordinate: false } as any,
    registry
  );
  await namespaces.createNetworkPolicy('acme-web', 'fra');
  const guard = new GuardConsumer(prisma, kube, { log: async () => {} } as any, registry);
  const key = { kind: 'NetworkPolicy', namespace: 'acme-web', name: TENANT_DENY_POLICY };
  const fromMember = await (guard.forCluster('fra') as any).desired.networkPolicy(key, 'p1');
  const fromHome = await (guard as any).desired.networkPolicy(key, 'p1');
  const sources = (policy: any) =>
    policy.spec.ingress[0].from.map(
      (peer: any) => peer.namespaceSelector.matchLabels['kubernetes.io/metadata.name']
    );
  return { written: written[0], fromMember, sources, fromHome };
}

test('a member tenant policy admits its own ingress namespaces, never the home env list', async () => {
  const previous = process.env.TENANT_INGRESS_NAMESPACES;
  process.env.TENANT_INGRESS_NAMESPACES = 'home-ingress,orchard';
  try {
    const byDefault = await denyPoliciesOn();
    assert.deepEqual(byDefault.sources(byDefault.written), ['acme-web', 'network']);
    assert.deepEqual(byDefault.fromMember.spec, byDefault.written.spec);
    assert.deepEqual(byDefault.sources(byDefault.fromHome), [
      'acme-web',
      'home-ingress',
      'orchard'
    ]);

    const own = await denyPoliciesOn('kube-system');
    assert.deepEqual(own.sources(own.written), ['acme-web', 'kube-system']);
    assert.deepEqual(own.fromMember.spec, own.written.spec);
  } finally {
    if (previous === undefined) delete process.env.TENANT_INGRESS_NAMESPACES;
    else process.env.TENANT_INGRESS_NAMESPACES = previous;
  }
});

test('the apply executor never falls back to home for a disconnected cluster', async () => {
  const applied: string[] = [];
  const homeKc = { makeApiClient: () => ({ patch: async () => applied.push('home') }) };
  const executor = new ApplyExecutorService(
    fakeClusterRegistry(homeKc, {
      namespaces: { 'acme-web': 'fra' },
      members: { fra: { kc: null, status: 'unreachable' } }
    })
  );
  const manifest = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'x', namespace: 'acme-web' }
  };
  const byNamespace = await executor.execute({
    dedupeKey: 'k',
    opType: 'ssa',
    manifest,
    deploymentId: null
  });
  assert.equal(byNamespace.ok, false);
  assert.equal(byNamespace.unavailable, true);
  assert.notEqual(byNamespace.terminal, true);

  let handled = false;
  executor.registerHandler('custom', async () => {
    handled = true;
  });
  const byColumn = await executor.execute({
    dedupeKey: 'k2',
    opType: 'custom',
    manifest: null,
    deploymentId: null,
    clusterId: 'fra'
  });
  assert.equal(byColumn.unavailable, true);
  assert.equal(handled, false);
  assert.deepEqual(applied, []);
});

test('the apply executor waits on an unreachable member that still has a client', async () => {
  const memberKc = {
    makeApiClient: () => ({
      patch: async () => {
        throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
      }
    })
  };
  const executor = new ApplyExecutorService(
    fakeClusterRegistry(
      { makeApiClient: () => ({}) },
      {
        namespaces: { 'acme-web': 'fra' },
        members: { fra: { kc: memberKc, status: 'unreachable' } }
      }
    )
  );
  const flagged = await executor.execute({
    dedupeKey: 'k',
    opType: 'ssa',
    manifest: {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: 'x', namespace: 'acme-web' }
    },
    deploymentId: null
  });
  assert.equal(flagged.unavailable, true);

  const ready = new ApplyExecutorService(
    fakeClusterRegistry(
      { makeApiClient: () => ({}) },
      {
        namespaces: { 'acme-web': 'fra' },
        members: { fra: { kc: memberKc, status: 'ready' } }
      }
    )
  );
  const timedOut = await ready.execute({
    dedupeKey: 'k',
    opType: 'ssa',
    manifest: {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: 'x', namespace: 'acme-web' }
    },
    deploymentId: null
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.unavailable, true);
  assert.notEqual(timedOut.terminal, true);
});

test('member apply items get a cluster-scoped dedupe key', () => {
  assert.equal(applyDedupeKey('op:x'), 'op:x');
  assert.equal(applyDedupeKey('op:x', 'home'), 'op:x');
  assert.equal(applyDedupeKey('op:x', 'fra'), 'fra:op:x');
});

test('held ports are read from the namespace cluster only', async () => {
  const lb = (ip: string, port: number) => ({
    spec: { type: 'LoadBalancer', ports: [{ port, protocol: 'TCP' }] },
    status: { loadBalancer: { ingress: [{ ip }] } }
  });
  const coreFor = (items: any[]) => ({
    makeApiClient: () => ({ listServiceForAllNamespaces: async () => ({ body: { items } }) })
  });
  const registry = fakeClusterRegistry(coreFor([lb('192.0.2.7', 5432)]), {
    namespaces: { 'acme-web': 'fra' },
    members: { fra: { kc: coreFor([lb('192.0.2.7', 6379)]) } }
  });
  const net = new K8sNetworkService({} as any, {} as any, {} as any, registry);
  assert.deepEqual(await net.listInUsePortsOnIp('192.0.2.7', 'TCP', 'acme-web'), [6379]);
  assert.deepEqual(await net.listInUsePortsOnIp('192.0.2.7', 'TCP'), [5432]);
});

test('protection through the proxy is refused on a member cluster', async () => {
  const registry = fakeClusterRegistry(
    {},
    {
      namespaces: { 'acme-web': 'fra' },
      members: { fra: { kc: {} } }
    }
  );
  const net = new K8sNetworkService({} as any, {} as any, {} as any, registry);
  await assert.rejects(
    () => net.assertProtectionProxyAvailable('acme-web'),
    (e: any) => e.getStatus() === 400
  );
  await net.assertProtectionProxyAvailable('home-web');
});

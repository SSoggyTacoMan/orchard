import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KubernetesService } from '../src/kubernetes/kubernetes.service';
import { ApplyExecutorService } from '../src/apply/apply-executor.service';
import { applyDedupeKey } from '../src/apply/apply-queue.service';
import { K8sNetworkService } from '../src/kubernetes/k8s-network.service';
import { fakeClusterRegistry } from './support/cluster-registry-fake';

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

test('the apply executor never falls back to home for a disconnected cluster', async () => {
  const applied: string[] = [];
  const homeKc = { makeApiClient: () => ({ patch: async () => applied.push('home') }) };
  const executor = new ApplyExecutorService(
    fakeClusterRegistry(homeKc, {
      namespaces: { 'acme-web': 'fra' },
      members: { fra: { kc: null, status: 'unreachable' } }
    })
  );
  const manifest = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'x', namespace: 'acme-web' } };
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
  const registry = fakeClusterRegistry({}, {
    namespaces: { 'acme-web': 'fra' },
    members: { fra: { kc: {} } }
  });
  const net = new K8sNetworkService({} as any, {} as any, {} as any, registry);
  await assert.rejects(
    () => net.assertProtectionProxyAvailable('acme-web'),
    (e: any) => e.getStatus() === 400
  );
  await net.assertProtectionProxyAvailable('home-web');
});

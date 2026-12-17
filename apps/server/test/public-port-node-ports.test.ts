import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import type * as k8s from '@kubernetes/client-node';
import { portsHeldOnIp, publicTrafficPolicy } from '../src/kubernetes/held-ports';
import { fakeClusterRegistry } from './support/cnpg-cluster-registry';
import { K8sNetworkService } from '../src/kubernetes/k8s-network.service';
import { fakeClusterRegistryFor } from './support/cluster-registry-fake';
import { DatabasesService } from '../src/projects/databases.service';
import { PrismaEventsBridge } from '../src/events/prisma-events.bridge';

const IP = '203.0.113.10';

function svc(spec: k8s.V1ServiceSpec, extra: Partial<k8s.V1Service> = {}): k8s.V1Service {
  return { metadata: { name: 's', namespace: 'n' }, spec, ...extra };
}

const cluster: k8s.V1Service[] = [
  svc(
    {
      type: 'LoadBalancer',
      externalTrafficPolicy: 'Local',
      healthCheckNodePort: 32100,
      ports: [
        { port: 80, nodePort: 30080, protocol: 'TCP' },
        { port: 443, nodePort: 30443, protocol: 'TCP' }
      ]
    },
    { status: { loadBalancer: { ingress: [{ ip: '198.51.100.9' }] } } }
  ),
  svc({
    type: 'NodePort',
    ports: [
      { port: 53, nodePort: 31053, protocol: 'UDP' },
      { port: 53, nodePort: 31054, protocol: 'TCP' }
    ]
  }),
  svc({
    type: 'LoadBalancer',
    loadBalancerIP: IP,
    allocateLoadBalancerNodePorts: false,
    ports: [{ port: 31500, protocol: 'TCP' }]
  }),
  svc(
    { type: 'LoadBalancer', ports: [{ port: 31600, protocol: 'UDP', nodePort: 30600 }] },
    { metadata: { name: 'u', annotations: { 'lbipam.cilium.io/ips': IP } } }
  ),
  svc({ type: 'ClusterIP', ports: [{ port: 31700, protocol: 'TCP' }] }),
  svc({ type: 'ExternalName', externalName: 'example.com' }),
  { metadata: { name: 'no-spec' } }
];

const sorted = (ports: number[]) => [...ports].sort((a, b) => a - b);

test('every node port and health check port in the cluster counts as taken, by protocol', () => {
  assert.deepEqual(
    sorted(portsHeldOnIp(cluster, IP, 'TCP')),
    [30080, 30443, 31054, 31500, 32100],
    'TCP: node ports on any address, the health check port, and ports on this address'
  );
  assert.deepEqual(
    sorted(portsHeldOnIp(cluster, IP, 'udp')),
    [30600, 31053, 31600],
    'UDP: no health check port, which is always TCP'
  );
  assert.deepEqual(
    sorted(portsHeldOnIp(cluster, IP)),
    [30080, 30443, 30600, 31053, 31054, 31500, 31600, 32100]
  );
});

test('service ports only count on the address they are published on', () => {
  const other = sorted(portsHeldOnIp(cluster, '198.51.100.9', 'TCP'));
  assert.deepEqual(other, [80, 443, 30080, 30443, 31054, 32100]);
  assert.ok(!other.includes(31500));
});

test('addresses compare in canonical form', () => {
  const v6 = [
    svc({ type: 'LoadBalancer', loadBalancerIP: '2001:db8:0:0::1', ports: [{ port: 31000 }] })
  ];
  assert.deepEqual(portsHeldOnIp(v6, '2001:db8::1', 'TCP'), [31000]);
  assert.deepEqual(portsHeldOnIp(v6, ` ${IP} `, 'TCP'), []);
});

test('a public port without client addresses asks for no node ports', () => {
  assert.deepEqual(publicTrafficPolicy(false), {
    externalTrafficPolicy: 'Cluster',
    allocateLoadBalancerNodePorts: false
  });
  assert.deepEqual(publicTrafficPolicy(true), { externalTrafficPolicy: 'Local' });
});

function networkWith(existing: boolean) {
  const calls: { op: string; body?: k8s.V1Service }[] = [];
  const api = {
    listServiceForAllNamespaces: async () => ({ body: { items: cluster } }),
    readNamespacedService: async () => {
      if (!existing) throw Object.assign(new Error('nope'), { response: { statusCode: 404 } });
      return { body: {} };
    },
    replaceNamespacedService: async (_n: string, _ns: string, body: k8s.V1Service) => {
      calls.push({ op: 'replace', body });
    },
    createNamespacedService: async (_ns: string, body: k8s.V1Service) => {
      calls.push({ op: 'create', body });
    }
  };
  const net = Object.create(K8sNetworkService.prototype) as any;
  net.registry = fakeClusterRegistryFor(net);
  net.kubernetes = { ensureKubeConfig: () => undefined, kc: { makeApiClient: () => api } };
  net.shareWith = async () => '*';
  net.alignSharedIp = async () => undefined;
  return { net, calls };
}

test('public Services for apps and databases leave node ports out unless they keep client addresses', async () => {
  const cases: [boolean | undefined, k8s.V1ServiceSpec['allocateLoadBalancerNodePorts'], string][] =
    [
      [undefined, false, 'Cluster'],
      [false, false, 'Cluster'],
      [true, undefined, 'Local']
    ];
  for (const [preserveClientIp, allocate, policy] of cases) {
    for (const existing of [false, true]) {
      const { net, calls } = networkWith(existing);
      await net.exposeDeploymentPortPublic({
        namespace: 'acme',
        deploymentName: 'game',
        loadBalancerIp: IP,
        publicPort: 31000,
        targetPort: 8080,
        protocol: 'TCP',
        preserveClientIp
      });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].op, existing ? 'replace' : 'create');
      const spec = calls[0].body!.spec!;
      assert.equal(spec.externalTrafficPolicy, policy);
      assert.equal(spec.allocateLoadBalancerNodePorts, allocate);
      assert.equal(spec.ports![0].nodePort, undefined);
      assert.equal(spec.healthCheckNodePort, undefined);
    }
  }

  const { net, calls } = networkWith(true);
  await net.exposeCnpgClusterPublic({
    namespace: 'acme',
    clusterName: 'pg',
    loadBalancerIp: IP,
    port: 31001
  });
  assert.equal(calls[0].body!.spec!.externalTrafficPolicy, 'Cluster');
  assert.equal(calls[0].body!.spec!.allocateLoadBalancerNodePorts, false);
});

test('the live list reads every Service once and returns what the picker must avoid', async () => {
  const { net } = networkWith(false);
  assert.deepEqual(
    sorted(await net.listInUsePortsOnIp(IP, 'TCP')),
    [30080, 30443, 31054, 31500, 32100]
  );
});

test('a database refuses to pick a number while the cluster cannot be read', async () => {
  const row: any = {
    id: 'db1',
    mode: 'cnpg',
    namespace: 'ns',
    clusterName: 'pg-a',
    projectId: 'p1',
    publicEnabled: false,
    publicIp: null,
    publicPort: null,
    project: { organizationId: 'o1' }
  };
  const writes: unknown[] = [];
  const svc = Object.create(DatabasesService.prototype) as any;
  Object.assign(svc, {
    access: { assertDatabaseEditor: async () => ({ database: row }) },
    prisma: {
      $transaction: async () => {
        writes.push('lock');
      },
      organization: { findUnique: async () => ({ databasePublicIp: null }) },
      database: { update: async (args: unknown) => writes.push(args) }
    },
    instanceConfig: { defaultPublicIp: () => IP },
    registry: fakeClusterRegistry(),
    k8sNetwork: {
      listInUsePortsOnIp: async () => {
        throw new Error('apiserver unreachable');
      },
      exposeCnpgClusterPublic: async () => writes.push('expose')
    }
  });
  await assert.rejects(svc.enableDatabasePublic('db1', 'clerk'), (e: any) => {
    assert.equal(e.getStatus(), 503);
    return true;
  });
  assert.deepEqual(writes, []);
  assert.equal(row.publicPort, null);
});

function bridgeWith(ports: Record<string, string>, services: Record<string, string>) {
  const emitted: any[] = [];
  const orgEvents: any = { emit: (e: any) => emitted.push(e) };
  const prisma: any = {
    $extends: () => ({}),
    servicePort: {
      findUnique: async ({ where }: any) =>
        ports[where.id] ? { serviceId: ports[where.id] } : null
    },
    service: {
      findUnique: async ({ where }: any) =>
        services[where.id] ? { deploymentId: services[where.id] } : null
    },
    deployment: {
      findUnique: async ({ where }: any) =>
        where.id === 'd1' ? { projectId: 'proj1', project: { organizationId: 'org1' } } : null
    }
  };
  const membershipCache: any = { onRevoked: () => undefined };
  const bridge = new PrismaEventsBridge(prisma, orgEvents, membershipCache, {} as any) as any;
  return { bridge, emitted };
}

test('a service port write reaches the org stream as a change to its app', async () => {
  const { bridge, emitted } = bridgeWith({ p1: 's1' }, { s1: 'd1' });
  const expected = {
    organizationId: 'org1',
    type: 'deployment.changed',
    id: 'd1',
    projectId: 'proj1'
  };

  await bridge.handle(
    {
      model: 'ServicePort',
      action: 'updateMany',
      args: { where: { id: 'p1', publicEnabled: false }, data: { reservedPublicPort: null } }
    },
    { count: 1 }
  );
  await bridge.handle(
    { model: 'ServicePort', action: 'update', args: { where: { id: 'p1' }, data: {} } },
    { id: 'p1', serviceId: 's1' }
  );
  await bridge.handle(
    { model: 'ServicePort', action: 'deleteMany', args: { where: { serviceId: 's1' } } },
    { count: 2 }
  );
  assert.deepEqual(emitted, [expected, expected, expected]);

  await bridge.handle(
    { model: 'ServicePort', action: 'deleteMany', args: { where: { id: { in: ['p1'] } } } },
    { count: 1 }
  );
  await bridge.handle(
    { model: 'ServicePort', action: 'update', args: { where: { id: 'gone' }, data: {} } },
    null
  );
  assert.equal(emitted.length, 3, 'writes it cannot tie to one app emit nothing');
});

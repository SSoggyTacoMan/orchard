import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { IngressService, ingressServesTls } from '../src/projects/ingress.service';
import { K8sNetworkService } from '../src/kubernetes/k8s-network.service';
import { KubernetesService } from '../src/kubernetes/kubernetes.service';
import {
  CLUSTER_SETTING_KEYS,
  ClusterRegistryService
} from '../src/kubernetes/cluster-registry.service';
import type { ClusterSettings } from '../src/kubernetes/cluster-settings';
import {
  ingressPublicUrl,
  scrubIngress,
  setWildcardOverride
} from '../src/projects/projects.utils';
import { DeploymentsService } from '../src/projects/deployments.service';
import { fakeClusterRegistry } from './support/cluster-registry-fake';

const SENTINEL = 'sentinel-from-home-env';
const MEMBER_NS = 'acme-web-fra111';
const HOME_NS = 'acme-web-home11';

function withSentinelEnv(fn: () => Promise<void>) {
  return async () => {
    const saved = new Map<string, string | undefined>();
    for (const key of CLUSTER_SETTING_KEYS) {
      const name = ClusterRegistryService.envFor(key);
      saved.set(name, process.env[name]);
      process.env[name] =
        key === 'ciliumEnabled'
          ? 'true'
          : key === 'publicHttpPort'
            ? '18080'
            : key === 'publicHttpsPort'
              ? '18443'
              : `${SENTINEL}-${key}`;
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

function fakeKc(calls: { method: string; args: any[] }[]) {
  return {
    makeApiClient() {
      return new Proxy(
        {},
        {
          get(_t, method: string) {
            return async (...args: any[]) => {
              calls.push({ method, args });
              if (method.startsWith('read')) {
                const e: any = new Error('nf');
                e.response = { statusCode: 404 };
                throw e;
              }
              return { body: { items: [], status: {}, spec: {}, metadata: {} } };
            };
          }
        }
      );
    },
    getCurrentCluster() {
      return { server: 'https://x' };
    }
  } as any;
}

function harness(memberSettings: ClusterSettings = {}) {
  const homeCalls: { method: string; args: any[] }[] = [];
  const memberCalls: { method: string; args: any[] }[] = [];
  const kube: any = new (KubernetesService as any)({});
  kube.kc = fakeKc(homeCalls);
  const registry = fakeClusterRegistry(kube.kc, {
    namespaces: { [MEMBER_NS]: 'fra', [HOME_NS]: 'home' },
    members: { fra: { kc: fakeKc(memberCalls), settings: memberSettings } }
  });
  const network = new (K8sNetworkService as any)({}, kube, { onAcquired() {} }, registry);
  const rows: any[] = [];
  const svc = Object.create(IngressService.prototype) as any;
  svc.registry = registry;
  svc.memberNamespaces = new Map();
  svc.k8sNetwork = network;
  svc.crypto = { seal: (v: unknown) => v };
  svc.access = { assertHostnameAvailable: async () => undefined };
  svc.audit = { log: async () => undefined };
  svc.deployments = { addInternalUrlsToDeployment: (d: unknown) => d };
  svc.assertIngressCapacity = async () => undefined;
  svc.warmFavicon = () => undefined;
  svc.claimHost = async () => ({
    tx: { ingress: { create: async ({ data }: any) => rows.push(data) } },
    close: async () => undefined
  });
  svc.prisma = {
    ingress: { findFirst: async () => null },
    service: { update: async () => undefined },
    deployment: { findUnique: async () => ({ id: 'd1' }) }
  };
  const create = (namespace: string, host: string) =>
    svc.createDeploymentIngressCore(
      {
        id: 'd1',
        name: 'web',
        namespace,
        projectId: 'p1',
        project: { organizationId: 'o1' },
        ingresses: [],
        services: [{ id: 's1', name: 'web', port: 3000, ports: [], domain: 'set' }]
      },
      host,
      {},
      { id: 'u1', email: 'a@b.c' }
    );
  const manifest = (calls: { method: string; args: any[] }[]) =>
    calls.find((c) => c.method === 'createNamespacedIngress')!.args[1];
  return { svc, rows, create, homeCalls, memberCalls, manifest };
}

test(
  'a member ingress profile uses member defaults, never the home environment',
  withSentinelEnv(async () => {
    const { svc } = harness();
    const member = svc.profileForCluster('fra');
    assert.equal(member.ingressClass, undefined);
    assert.equal(member.issuer, null);
    assert.deepEqual(member.ports, { http: '80', https: '443' });
    assert.ok(!JSON.stringify(member).includes(SENTINEL));
    const home = svc.profileForCluster('home');
    assert.equal(home.ingressClass, `${SENTINEL}-ingressClass`);
    assert.equal(home.issuer, `${SENTINEL}-certIssuer`);
    assert.deepEqual(home.ports, { http: '18080', https: '18443' });
  })
);

test(
  'a member without an ingress class or issuer gets no class, no TLS and an http URL',
  withSentinelEnv(async () => {
    const h = harness();
    await h.create(MEMBER_NS, 'shop.example.com');
    const body = h.manifest(h.memberCalls);
    assert.equal(h.homeCalls.length, 0);
    assert.equal(body.spec.ingressClassName, undefined);
    assert.equal(body.spec.tls, undefined);
    assert.equal(body.metadata.annotations?.['cert-manager.io/cluster-issuer'], undefined);
    assert.equal(
      body.metadata.annotations?.['acme.cert-manager.io/http01-edit-in-place'],
      undefined
    );
    assert.ok(!JSON.stringify(body).includes(SENTINEL));
    const row = h.rows[0];
    assert.equal(row.tlsSecretName, null);
    assert.equal(row.clusterIssuer, null);
    assert.equal(row.ingressClass, undefined);
    assert.deepEqual(row.entrypoints, ['web']);
    assert.equal(ingressPublicUrl(row, h.svc.portsFor('fra')), 'http://shop.example.com/');
    assert.equal(scrubIngress({ ...row, namespace: null }).tlsEnabled, false);
  })
);

test(
  "a member's own HTTP port shows in its URL",
  withSentinelEnv(async () => {
    const h = harness({ publicHttpPort: 8080 });
    await h.create(MEMBER_NS, 'shop.example.com');
    assert.equal(
      ingressPublicUrl(h.rows[0], h.svc.portsFor('fra')),
      'http://shop.example.com:8080/'
    );
  })
);

test(
  'a member with its own class and issuer serves TLS through them',
  withSentinelEnv(async () => {
    const h = harness({ ingressClass: 'traefik', certIssuer: 'member-le' });
    await h.create(MEMBER_NS, 'shop.example.com');
    const body = h.manifest(h.memberCalls);
    assert.equal(body.spec.ingressClassName, 'traefik');
    assert.equal(body.metadata.annotations['cert-manager.io/cluster-issuer'], 'member-le');
    assert.deepEqual(body.spec.tls[0].hosts, ['shop.example.com']);
    assert.equal(ingressPublicUrl(h.rows[0], h.svc.portsFor('fra')), 'https://shop.example.com/');
  })
);

test(
  'a member wildcard certificate still serves TLS without an issuer',
  withSentinelEnv(async () => {
    const { svc } = harness({ wildcardDomains: 'fra.example.com=wildcard-fra-tls' });
    const profile = svc.profileForCluster('fra');
    assert.equal(ingressServesTls(profile, 'app.fra.example.com', true), true);
    assert.equal(ingressServesTls(profile, 'shop.example.com', true), false);
    assert.equal(ingressServesTls(profile, 'app.fra.example.com', false), false);
  })
);

test(
  'home ingresses keep the home class, issuer, TLS and ports',
  withSentinelEnv(async () => {
    const h = harness();
    await h.create(HOME_NS, 'shop.example.com');
    const body = h.manifest(h.homeCalls);
    assert.equal(h.memberCalls.length, 0);
    assert.equal(body.spec.ingressClassName, `${SENTINEL}-ingressClass`);
    assert.equal(
      body.metadata.annotations['cert-manager.io/cluster-issuer'],
      `${SENTINEL}-certIssuer`
    );
    assert.deepEqual(body.spec.tls[0].hosts, ['shop.example.com']);
    assert.equal(
      ingressPublicUrl(h.rows[0], h.svc.portsFor('home')),
      'https://shop.example.com:18443/'
    );
  })
);

function autoUrlHarness(memberSettings: ClusterSettings) {
  const h = harness(memberSettings);
  const created: string[] = [];
  h.svc.usersService = { findOrCreateByClerkId: async () => ({ id: 'u1', email: 'a@b.c' }) };
  h.svc.authz = { requireProjectEdit: async () => undefined };
  h.svc.logger = { warn: () => undefined };
  h.svc.prisma.deployment.findUnique = async () => ({
    id: 'd1',
    name: 'web',
    namespace: MEMBER_NS,
    projectId: 'p1',
    project: { slug: 'acme', name: 'acme', organizationId: 'o1' },
    services: [{ id: 's1', name: 'web', port: 3000, ports: [], domain: 'set' }],
    ingresses: []
  });
  h.svc.createDeploymentIngressCore = async (_d: unknown, host: string) => {
    created.push(host);
    return { ingresses: [{ host, url: `http://${host}/` }] };
  };
  return { svc: h.svc, created, registry: h.svc.registry };
}

test(
  'a member with no app domain gets no generated host, never one under the home domain',
  withSentinelEnv(async () => {
    setWildcardOverride(null, null);
    try {
      const bare = autoUrlHarness({});
      assert.equal(await bare.svc.createAutoIngressForDeployment('d1', 'clerk'), null);
      assert.deepEqual(bare.created, []);

      const own = autoUrlHarness({ appDomain: 'fra.example.com' });
      await own.svc.createAutoIngressForDeployment('d1', 'clerk');
      assert.equal(own.created.length, 1);
      assert.match(own.created[0], /^[a-z0-9-]+\.fra\.example\.com$/);
      assert.ok(!own.created[0].includes(SENTINEL));
    } finally {
      setWildcardOverride(null, null);
    }
  })
);

test(
  "a deployment carries its own cluster's app domain for the domain form",
  withSentinelEnv(async () => {
    setWildcardOverride(null, null);
    try {
      const appDomainOf = async (memberSettings: ClusterSettings, namespace: string) => {
        const deployments = Object.create(DeploymentsService.prototype) as any;
        deployments.clusters = harness(memberSettings).svc.registry;
        return deployments.appDomainFor(namespace);
      };
      assert.equal(await appDomainOf({}, MEMBER_NS), null);
      assert.equal(
        await appDomainOf({ appDomain: 'fra.example.com' }, MEMBER_NS),
        'fra.example.com'
      );
      assert.equal(await appDomainOf({}, HOME_NS), `${SENTINEL}-wildcardDomains`);
    } finally {
      setWildcardOverride(null, null);
    }
  })
);

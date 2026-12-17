import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as k8s from '@kubernetes/client-node';
import { K8sNetworkService } from '../src/kubernetes/k8s-network.service';
import { fakeClusterRegistryFor } from './support/cluster-registry-fake';

// enableProtectionProxy decides whether a domain is behind the auth wall.
// Swallowing failures would let a domain be recorded as protected while the
// Ingress still pointed straight at the app. These exercise the three outcomes
// against a stubbed API server.

const PROXY = 'orchard-protection-proxy';

function ingressWithBackends(names: string[]) {
  return {
    body: {
      metadata: { name: 'app-ing', namespace: 'ns' },
      spec: {
        rules: [
          {
            http: {
              paths: names.map((n) => ({
                path: '/',
                backend: { service: { name: n, port: { number: 80 } } }
              }))
            }
          }
        ]
      }
    }
  };
}

function notFound() {
  const e: any = new Error('HTTP request failed');
  e.name = 'HttpError';
  e.statusCode = 404;
  e.response = { statusCode: 404 };
  e.body = { message: 'ingresses.networking.k8s.io "app-ing" not found', reason: 'NotFound' };
  return e;
}

// Builds a service with just enough wiring for enableProtectionProxy to run.
// `onReplace` decides what the API server "persists" and hands back.
function buildService(opts: {
  readIngress: () => any;
  onReplace?: (body: any) => any;
  rows?: any[];
}) {
  const svc = Object.create(K8sNetworkService.prototype) as any;
  svc.registry = fakeClusterRegistryFor(svc);
  svc.logger = { error() {}, warn() {}, log() {} };
  svc.prisma = { ingress: { findMany: async () => opts.rows ?? [], update: async () => ({}) } };
  // kc is a prototype getter that reads through to KubernetesService, so the
  // stub has to go there rather than on the instance.
  svc.kubernetes = {
    ensureKubeConfig() {},
    kc: {
      makeApiClient(api: any) {
        if (api === k8s.CoreV1Api) {
          return {
            readNamespacedService: async () => ({ body: { spec: { clusterIP: '10.0.0.1' } } }),
            createNamespacedService: async () => ({}),
            replaceNamespacedService: async () => ({})
          };
        }
        if (api === k8s.CustomObjectsApi) {
          return {
            createNamespacedCustomObject: async () => ({}),
            replaceNamespacedCustomObject: async () => ({})
          };
        }
        return {
          readNamespacedIngress: async () => opts.readIngress(),
          replaceNamespacedIngress: async (_n: string, _ns: string, body: any) =>
            opts.onReplace ? opts.onReplace(body) : { body }
        };
      }
    }
  };
  svc.ensureOrchardIngressAllowed = async () => {};
  return svc as K8sNetworkService;
}

test('applied when every path ends up behind the proxy', async () => {
  const svc = buildService({ readIngress: () => ingressWithBackends(['app-svc']) });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'applied');
});

test('ingress-missing when the row outlived its Ingress', async () => {
  const svc = buildService({
    readIngress: () => {
      throw notFound();
    }
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'ingress-missing');
});

test('failed when the API server silently keeps the app backend', async () => {
  // A mutating webhook or a conflicting controller can hand back an object
  // that is not what we wrote. Previously this looked like success.
  const svc = buildService({
    readIngress: () => ingressWithBackends(['app-svc']),
    onReplace: () => ingressWithBackends(['app-svc'])
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'failed');
});

test('failed when only some paths get repointed', async () => {
  const svc = buildService({
    readIngress: () => ingressWithBackends(['app-svc', 'api-svc']),
    onReplace: () => ingressWithBackends([PROXY, 'api-svc'])
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'failed');
});

test('failed, not ingress-missing, when the read fails for another reason', async () => {
  const svc = buildService({
    readIngress: () => {
      const e: any = new Error('HTTP request failed');
      e.name = 'HttpError';
      e.statusCode = 500;
      e.response = { statusCode: 500 };
      return (
        e &&
        (() => {
          throw e;
        })()
      );
    }
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'failed');
});

test('every path is rewritten to the proxy before the write', async () => {
  let written: any;
  const svc = buildService({
    readIngress: () => ingressWithBackends(['app-svc', 'api-svc']),
    onReplace: (body) => {
      written = body;
      return { body };
    }
  });
  await svc.enableProtectionProxy('ns', 'app-ing');
  const names = written.spec.rules.flatMap((r: any) =>
    r.http.paths.map((p: any) => p.backend.service.name)
  );
  assert.deepEqual(names, [PROXY, PROXY]);
});

test('failed when the ingress has no rule paths to repoint', async () => {
  const svc = buildService({
    readIngress: () => ({
      body: {
        metadata: { name: 'app-ing', namespace: 'ns' },
        spec: { defaultBackend: { service: { name: 'app-svc', port: { number: 80 } } } }
      }
    })
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'failed');
});

// restoreOrphanedProtectionBackends is the one function that can take a domain
// OUT from behind the auth wall. It exists to undo the proxy after protection is
// switched off, but the same code path would strip a live protected domain if
// its guards ever loosened. Each of these pins one guard.

const PROXIED_INGRESS = {
  metadata: { name: 'app-ing', namespace: 'ns' },
  spec: {
    rules: [
      {
        http: {
          paths: [{ path: '/', backend: { service: { name: PROXY, port: { number: 3001 } } } }]
        }
      }
    ]
  }
};

function buildRestoreService(opts: { rows: any[]; proxyServiceExists: boolean }) {
  const svc = Object.create(K8sNetworkService.prototype) as any;
  svc.registry = fakeClusterRegistryFor(svc);
  const writes: any[] = [];
  svc.logger = { error() {}, warn() {}, log() {} };
  svc.prisma = { ingress: { findMany: async () => opts.rows } };
  svc.kubernetes = {
    ensureKubeConfig() {},
    kc: {
      makeApiClient(api: any) {
        if (api === k8s.CoreV1Api) {
          return {
            readNamespacedService: async () => {
              if (opts.proxyServiceExists) return { body: {} };
              const e: any = new Error('not found');
              e.response = { statusCode: 404 };
              throw e;
            }
          };
        }
        return {
          listIngressForAllNamespaces: async () => ({
            body: { items: [JSON.parse(JSON.stringify(PROXIED_INGRESS))] }
          }),
          replaceNamespacedIngress: async (_n: string, _ns: string, body: any) => {
            writes.push(body);
            return { body };
          }
        };
      }
    }
  };
  return { svc: svc as any, writes };
}

const unprotectedRow = {
  protectionMode: 'none',
  redirectTarget: null,
  path: '/',
  service: { name: 'app', port: 3000, ports: [{ port: 3000 }] }
};

test('restore leaves a PROTECTED domain behind the proxy', async () => {
  const { svc, writes } = buildRestoreService({
    rows: [{ ...unprotectedRow, protectionMode: 'orchard' }],
    proxyServiceExists: false
  });
  await svc.restoreOrphanedProtectionBackends('home', new Set<string>());
  assert.equal(writes.length, 0, 'a protected ingress must never be repointed at the app');
});

test('restore leaves a redirect domain behind the proxy', async () => {
  const { svc, writes } = buildRestoreService({
    rows: [{ ...unprotectedRow, redirectTarget: 'https://example.com' }],
    proxyServiceExists: false
  });
  await svc.restoreOrphanedProtectionBackends('home', new Set<string>());
  assert.equal(writes.length, 0);
});

test('restore leaves a domain alone when no DB row explains it', async () => {
  // A deleted row must not be read as "unprotected". This is what makes
  // cascading ingress deletes safe.
  const { svc, writes } = buildRestoreService({ rows: [], proxyServiceExists: false });
  await svc.restoreOrphanedProtectionBackends('home', new Set<string>());
  assert.equal(writes.length, 0, 'a missing row must not strip the auth wall');
});

test('restore leaves a domain alone while the proxy service still exists', async () => {
  const { svc, writes } = buildRestoreService({ rows: [unprotectedRow], proxyServiceExists: true });
  await svc.restoreOrphanedProtectionBackends('home', new Set<string>());
  assert.equal(writes.length, 0);
});

test('restore skips anything still in the protected set', async () => {
  const { svc, writes } = buildRestoreService({
    rows: [unprotectedRow],
    proxyServiceExists: false
  });
  await svc.restoreOrphanedProtectionBackends('home', new Set(['ns/app-ing']));
  assert.equal(writes.length, 0);
});

test('restore does repoint a genuinely unprotected, orphaned ingress', async () => {
  const { svc, writes } = buildRestoreService({
    rows: [unprotectedRow],
    proxyServiceExists: false
  });
  await svc.restoreOrphanedProtectionBackends('home', new Set<string>());
  assert.equal(writes.length, 1);
  assert.equal(writes[0].spec.rules[0].http.paths[0].backend.service.name, 'app');
});

function teardownHarness(count: () => Promise<number>) {
  const deleted: string[] = [];
  const svc = Object.create(K8sNetworkService.prototype) as any;
  svc.registry = fakeClusterRegistryFor(svc);
  svc.logger = { error() {}, warn() {}, log() {} };
  svc.prisma = { ingress: { count, findMany: async () => [] } };
  svc.kubernetes = {
    ensureKubeConfig() {},
    kc: {
      makeApiClient(api: any) {
        if (api === k8s.CoreV1Api) {
          return {
            deleteNamespacedService: async (name: string) => {
              deleted.push(name);
            }
          };
        }
        if (api === k8s.CustomObjectsApi) {
          return {
            deleteNamespacedCustomObject: async (...args: any[]) => {
              deleted.push(args[4]);
            }
          };
        }
        return {
          readNamespacedIngress: async () => ingressWithBackends([PROXY]),
          replaceNamespacedIngress: async (_n: string, _ns: string, body: any) => ({ body })
        };
      }
    }
  };
  return { svc, deleted };
}

test('making one app public keeps the proxy for other protected apps', async () => {
  const { svc, deleted } = teardownHarness(async () => 1);
  await svc.disableProtectionProxy('ns', 'app-ing', 'app', 80);
  assert.deepEqual(deleted, []);
});

test('the last protected app removes the shared proxy', async () => {
  const { svc, deleted } = teardownHarness(async () => 0);
  await svc.disableProtectionProxy('ns', 'app-ing', 'app', 80);
  assert.deepEqual(deleted, [PROXY, `${PROXY}-1`]);
});

test('a failed count keeps the proxy', async () => {
  const { svc, deleted } = teardownHarness(async () => {
    throw new Error('database down');
  });
  await svc.disableProtectionProxy('ns', 'app-ing', 'app', 80);
  assert.deepEqual(deleted, []);
});

function pathIngress(paths: { path: string; service: string; port?: number }[]) {
  return {
    body: {
      metadata: { name: 'app-ing', namespace: 'ns' },
      spec: {
        rules: [
          {
            host: 'app.example.com',
            http: {
              paths: paths.map((p) => ({
                path: p.path,
                backend: { service: { name: p.service, port: { number: p.port ?? 80 } } }
              }))
            }
          }
        ]
      }
    }
  };
}

function backendsOf(body: any) {
  return Object.fromEntries(
    body.spec.rules[0].http.paths.map((p: any) => [p.path, p.backend.service.name])
  );
}

function pathRow(path: string, mode: string, service: string, port = 80) {
  return {
    id: `row${path}`,
    path,
    protectionMode: mode,
    redirectTarget: null,
    servicePort: port,
    service: { name: service, port, ports: [{ port }] }
  };
}

test('an open path keeps its own app while its sibling goes behind the proxy', async () => {
  let saved: any;
  const svc = buildService({
    readIngress: () =>
      pathIngress([
        { path: '/', service: 'web' },
        { path: '/docs', service: 'docs' }
      ]),
    rows: [pathRow('/', 'password', 'web'), pathRow('/docs', 'none', 'docs')],
    onReplace: (body) => {
      saved = body;
      return { body };
    }
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'applied');
  assert.deepEqual(backendsOf(saved), { '/': PROXY, '/docs': 'docs' });
});

test('a path going behind the proxy is walled before its row says so', async () => {
  let saved: any;
  const svc = buildService({
    readIngress: () => pathIngress([{ path: '/', service: 'web' }]),
    rows: [pathRow('/', 'none', 'web')],
    onReplace: (body) => {
      saved = body;
      return { body };
    }
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing', ['/']), 'applied');
  assert.deepEqual(backendsOf(saved), { '/': PROXY });
});

test('a path with no row goes behind the proxy', async () => {
  let saved: any;
  const svc = buildService({
    readIngress: () =>
      pathIngress([
        { path: '/', service: 'web' },
        { path: '/new', service: 'web' }
      ]),
    rows: [pathRow('/', 'password', 'web')],
    onReplace: (body) => {
      saved = body;
      return { body };
    }
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'applied');
  assert.deepEqual(backendsOf(saved), { '/': PROXY, '/new': PROXY });
});

test('a path just made public leaves the proxy for its own app and port', async () => {
  let saved: any;
  const svc = buildService({
    readIngress: () =>
      pathIngress([
        { path: '/', service: PROXY, port: 3001 },
        { path: '/docs', service: PROXY, port: 3001 }
      ]),
    rows: [pathRow('/', 'password', 'web'), pathRow('/docs', 'none', 'docs', 8080)],
    onReplace: (body) => {
      saved = body;
      return { body };
    }
  });
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'applied');
  const docs = saved.spec.rules[0].http.paths.find((p: any) => p.path === '/docs');
  assert.equal(docs.backend.service.name, 'docs');
  assert.equal(docs.backend.service.port.number, 8080);
});

test('a database failure changes nothing and reports the wall as failed', async () => {
  let replaced = false;
  const svc = buildService({
    readIngress: () => pathIngress([{ path: '/', service: 'web' }]),
    onReplace: (body) => {
      replaced = true;
      return { body };
    }
  });
  (svc as any).prisma.ingress.findMany = async () => {
    throw new Error('database down');
  };
  assert.equal(await svc.enableProtectionProxy('ns', 'app-ing'), 'failed');
  assert.equal(replaced, false);
});

test('turning protection off sends every path back to its own app', async () => {
  let saved: any;
  const svc = buildService({
    readIngress: () =>
      pathIngress([
        { path: '/', service: PROXY, port: 3001 },
        { path: '/api', service: PROXY, port: 3001 }
      ]),
    rows: [pathRow('/', 'none', 'web'), pathRow('/api', 'none', 'api', 9000)],
    onReplace: (body) => {
      saved = body;
      return { body };
    }
  });
  (svc as any).cleanupProtectionProxy = async () => {};
  await svc.disableProtectionProxy('ns', 'app-ing');
  assert.deepEqual(backendsOf(saved), { '/': 'web', '/api': 'api' });
});

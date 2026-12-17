import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_CLUSTERS,
  CLUSTER_LABEL,
  clusterScope,
  logsScopeFilter,
  metricsScopeFilter,
  scopeKey
} from '../src/metrics/store-scope';
import { StoreScopeService } from '../src/metrics/store-scope.service';
import { VictoriaMetricsService } from '../src/metrics/victoria-metrics.service';
import { VictoriaLogsService } from '../src/logs/victoria-logs.service';
import { MetricsService } from '../src/metrics/metrics.service';
import { SignalPresenceService } from '../src/metrics/signal-presence.service';
import { RightsizingService } from '../src/rightsizing/rightsizing.service';
import { LogsService } from '../src/logs/logs.service';
import { RequestsService } from '../src/logs/requests.service';
import { ObservabilityService } from '../src/observability/observability.service';
import { VerdictsService } from '../src/observability/verdicts.service';
import { ErrorIngestService } from '../src/observability/error-ingest.service';
import { MetricAlertsService } from '../src/alerts/metric-alerts.service';
import { resolveClusterSetting } from '../src/kubernetes/cluster-settings';

const HOME_NS = 'acme-prod';
const MEMBER_NS = 'globex-prod';
const HOME_METRICS = `{${CLUSTER_LABEL}=""}`;
const MEMBER_METRICS = `{${CLUSTER_LABEL}="fra"}`;
const HOME_LOGS = `${CLUSTER_LABEL}:""`;
const MEMBER_LOGS = `${CLUSTER_LABEL}:="fra"`;

type Sent = { path: string; query: string; filters: string[] };

let sent: Sent[] = [];
const realFetch = globalThis.fetch;
const savedLogsUrl = process.env.VICTORIALOGS_URL;

beforeEach(() => {
  sent = [];
  process.env.VICTORIALOGS_URL = 'http://logs.test:9428';
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(String(input));
    const params =
      init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(url.search);
    sent.push({
      path: url.pathname,
      query: params.get('query') ?? '',
      filters: [...params.getAll('extra_filters'), ...params.getAll('extra_filters[]')]
    });
    if (url.pathname.startsWith('/select/logsql/hits')) {
      return new Response(JSON.stringify({ hits: [] }), { status: 200 });
    }
    if (url.pathname.startsWith('/select/')) {
      return new Response('{"_time":"2026-12-17T10:00:00Z","_msg":"x"}\n', { status: 200 });
    }
    const result = [
      {
        metric: { pod: 'web-abc12-xyz34', orchard_key: `${HOME_NS}/web`, namespace: HOME_NS },
        value: [1, '1'],
        values: [[1, '1']]
      }
    ];
    return new Response(
      JSON.stringify({ status: 'success', data: { resultType: 'vector', result } }),
      { status: 200 }
    );
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedLogsUrl === undefined) delete process.env.VICTORIALOGS_URL;
  else process.env.VICTORIALOGS_URL = savedLogsUrl;
});

const registry = {
  clusterOf: async (ns: string | null | undefined) => (ns === MEMBER_NS ? 'fra' : 'home'),
  setting: (clusterId: string, key: any) => resolveClusterSetting(clusterId, {}, key)
};

function deploymentRow(namespace: string) {
  return {
    id: 'd1',
    name: 'web',
    namespace,
    projectId: 'p1',
    image: 'ghcr.io/acme/web:1',
    cpuRequestMilli: 100,
    memoryRequestBytes: BigInt(256 * 1024 * 1024),
    replicas: 1,
    createdAt: new Date(),
    status: 'running'
  };
}

function prismaFor(namespace: string) {
  const deployment = deploymentRow(namespace);
  return {
    deployment: {
      findUnique: async () => deployment,
      findUniqueOrThrow: async () => deployment
    },
    project: {
      findMany: async () => [
        {
          id: 'p1',
          name: 'acme',
          namespace,
          deployments: [deployment],
          databases: [
            {
              id: 'db1',
              name: 'main',
              clusterName: 'main',
              namespace,
              cpuRequestMilli: 100,
              memoryRequestBytes: BigInt(1)
            }
          ]
        }
      ]
    },
    pod: { findMany: async () => [], count: async () => 0 },
    podTransition: { count: async () => 0 },
    k8sObject: { findFirst: async () => null },
    service: { findMany: async () => [{ name: 'web' }] },
    ingress: { findMany: async () => [], findFirst: async () => null, count: async () => 0 }
  };
}

function services(namespace: string) {
  const prisma = prismaFor(namespace) as any;
  const scopes = new StoreScopeService(registry as any);
  const vm = new VictoriaMetricsService();
  const vl = new VictoriaLogsService();
  const presence = new SignalPresenceService(vm);
  const requests = new RequestsService(prisma, vl, scopes);
  const metrics = new MetricsService(prisma, vm, scopes);
  const observability = new ObservabilityService(
    prisma,
    {} as any,
    {} as any,
    vm,
    requests,
    presence,
    scopes,
    registry as any
  );
  const rightsizing = new RightsizingService(
    prisma,
    vm,
    {
      limitsOff: async () => false,
      resolvePodResources: async () => ({ cpuMilli: 100, memoryBytes: 256 * 1024 * 1024 })
    } as any,
    scopes
  );
  const logs = new LogsService(prisma, vl, observability, scopes);
  const verdicts = new VerdictsService(
    prisma,
    {} as any,
    {} as any,
    vm,
    observability,
    {} as any,
    scopes
  );
  const errors = new ErrorIngestService(prisma, {} as any, observability, vl, scopes);
  const alerts = Object.create(MetricAlertsService.prototype) as any;
  alerts.vm = vm;
  alerts.scopes = scopes;
  return {
    metrics,
    presence,
    observability,
    rightsizing,
    logs,
    requests,
    verdicts,
    errors,
    alerts
  };
}

async function exerciseEverything(namespace: string): Promise<void> {
  const s = services(namespace);
  const window = { startMs: Date.now() - 3600_000, endMs: Date.now(), stepMs: 60_000 };
  const args = { namespace, deploymentName: 'web', ...window };
  await s.metrics.fetchDeploymentMetrics(args);
  await s.metrics.fetchDeploymentMetricsByPod(args);
  await s.metrics.fetchDeploymentThrottle(args);
  await s.metrics.fetchDatabaseMetrics({ namespace, podPrefix: 'main', ...window, dbName: 'app' });
  await s.metrics.forecastDeploymentMemory({
    id: 'd1',
    name: 'web',
    namespace,
    memoryRequestBytes: 1024
  });
  await s.metrics.getOrgActualVsProvisioned(`org-${namespace}`, 3600);
  await s.rightsizing.recommend('d1');
  await s.observability.getOverview('d1');
  await s.observability.getPodHealth('d1', window.startMs, window.endMs, window.stepMs);
  await s.observability.getHttpMetrics('d1', window.startMs, window.endMs, window.stepMs);
  await (s.verdicts as any).measure(
    { id: 'r1', deploymentId: 'd1', deployment: { name: 'web', namespace } },
    { from: window.startMs, to: window.endMs }
  );
  await s.alerts.sample(
    { minRequestRate: null, comparator: 'gt', threshold: 1 },
    'error_rate',
    'up',
    { namespace, ingress: { requestRate: () => 'sum(rate(x[2m]))' } }
  );
  await s.logs.search('d1', { start: window.startMs, end: window.endMs });
  await s.logs.levelCounts('d1', { start: window.startMs, end: window.endMs, stepMs: 60_000 });
  await s.logs.context('d1', { at: window.endMs, beforeMs: 60_000, afterMs: 60_000 });
  await s.requests.recorded('d1');
  await s.requests.routes('d1', window.startMs, window.endMs);
  await s.requests.latency('d1', window.startMs, window.endMs, 60_000);
  await s.requests.slowest('d1', window.startMs, window.endMs);
  await s.requests.recent('d1', window.startMs, window.endMs);
  await s.requests.clients('d1', window.startMs, window.endMs);
  await (s.errors as any).storedEntries('d1', 15);
}

test('home and member scopes render distinct, injection-free matchers', () => {
  assert.equal(metricsScopeFilter(clusterScope('home')), HOME_METRICS);
  assert.equal(metricsScopeFilter(clusterScope('fra')), MEMBER_METRICS);
  assert.equal(logsScopeFilter(clusterScope('home')), HOME_LOGS);
  assert.equal(logsScopeFilter(clusterScope('fra')), MEMBER_LOGS);
  assert.equal(metricsScopeFilter(ALL_CLUSTERS), null);
  assert.equal(logsScopeFilter(ALL_CLUSTERS), null);
  assert.notEqual(scopeKey(clusterScope('home')), scopeKey(clusterScope('fra')));
  for (const bad of ['', 'Fra', 'fra"}', 'a b', '-x', '*', 'x'.repeat(40)]) {
    assert.throws(() => clusterScope(bad), bad);
  }
});

test('every metrics and logs read for a home env carries the home matcher', async () => {
  await exerciseEverything(HOME_NS);
  assert.ok(sent.some((r) => r.path.startsWith('/api/v1/')));
  assert.ok(sent.some((r) => r.path.startsWith('/select/logsql/')));
  for (const r of sent) {
    const expected = r.path.startsWith('/select/') ? HOME_LOGS : HOME_METRICS;
    assert.deepEqual(r.filters, [expected], `${r.path} ${r.query}`);
  }
});

test('every metrics and logs read for a member env carries that member matcher', async () => {
  await exerciseEverything(MEMBER_NS);
  assert.ok(sent.length > 40);
  for (const r of sent) {
    const expected = r.path.startsWith('/select/') ? MEMBER_LOGS : MEMBER_METRICS;
    assert.deepEqual(r.filters, [expected], `${r.path} ${r.query}`);
  }
});

test('cluster peaks and signal presence are cached per cluster, never shared', async () => {
  const home = services(HOME_NS);
  await home.metrics.getOrgActualVsProvisioned('org-a', 7200);
  const member = services(MEMBER_NS);
  await member.metrics.getOrgActualVsProvisioned('org-b', 7200);
  const peaks = sent.filter((r) => r.query.includes('orchard_key'));
  assert.ok(peaks.some((r) => r.filters[0] === HOME_METRICS));
  assert.ok(peaks.some((r) => r.filters[0] === MEMBER_METRICS));

  sent = [];
  const presence = new SignalPresenceService(new VictoriaMetricsService());
  await presence.current(clusterScope('home'));
  await presence.current(clusterScope('fra'));
  assert.ok(sent.some((r) => r.filters[0] === HOME_METRICS));
  assert.ok(sent.some((r) => r.filters[0] === MEMBER_METRICS));
});

test('an all-clusters reader sends no cluster filter', async () => {
  await new VictoriaMetricsService().in(ALL_CLUSTERS).queryInstant('up');
  await new VictoriaLogsService().in(ALL_CLUSTERS).query('*');
  assert.deepEqual(
    sent.map((r) => r.filters),
    [[], []]
  );
});

import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { SelfTestService } from '../src/doctor/selftest.service';
import { KubeSelfTestCluster, SelfTestClusterFactory } from '../src/doctor/selftest.cluster';
import {
  ENFORCEMENT_REFRESH_MS,
  ENFORCEMENT_RETRY_MS,
  ENFORCEMENT_TTL_MS,
  EnforcementProofService,
  enforcementKey,
  type EnforcementRecord,
  type EnforcementSubject
} from '../src/doctor/enforcement-proof.service';
import {
  checkIsolationPrereqs,
  isolationGaps,
  type EnforcementProof,
  type IsolationFacts
} from '../src/doctor/isolation-prereqs';
import { cniCheck, EXPECTED_POLICIES, type DoctorInputs } from '../src/doctor/doctor.checks';
import { enforcementVerdict } from '../src/doctor/selftest.enforcement';
import { ClusterHealthService } from '../src/clusters/cluster-health.service';
import type { ClusterReader } from '../src/doctor/cluster-reader';
import type { PodState, SelfTestCluster, SelfTestPodInput } from '../src/doctor/selftest.types';
import type { Outcome } from '../src/doctor/selftest.plan';

const K3S = [{ name: 'n1', kubelet: 'v1.33.4+k3s1' }];

function reader(overrides: Partial<ClusterReader> = {}): ClusterReader {
  return {
    apiGroups: async () => [],
    daemonSets: async () => [
      { name: 'svclb-traefik', namespace: 'kube-system', desired: 1, ready: 1 }
    ],
    nodes: async () => K3S,
    managedNamespaces: async () => [],
    denyPolicyNamespaces: async () => [],
    quotas: async () => ({}),
    runtimeClassExists: async () => true,
    admission: async () => ({
      policies: EXPECTED_POLICIES,
      bindings: EXPECTED_POLICIES.map((n) => ({ name: n, policyName: n, actions: ['Deny'] }))
    }),
    priorityClassExists: async () => true,
    clusterIssuer: async () => ({ exists: true, ready: true }),
    clusterRoleExists: async () => true,
    ...overrides
  };
}

interface FakeNetwork {
  crossTenant?: Outcome;
  withoutPolicy?: Outcome;
  insideOther?: Outcome;
  insideOtherAfter?: number;
  listenerIp?: string | null;
  listenerDetail?: string;
  probePhase?: string;
  failRemove?: boolean;
}

function fakeCluster(net: FakeNetwork = {}) {
  const namespaces = new Map<string, { labels: Record<string, string>; createdAt: number }>();
  const denied = new Set<string>();
  const pods: Record<string, SelfTestPodInput> = {};
  const removed: string[] = [];
  let insideCalls = 0;
  const listenerIp = (ns: string) =>
    net.listenerIp === undefined ? `10.42.${ns.endsWith('-a') ? 1 : 2}.5` : net.listenerIp;
  const cluster: SelfTestCluster = {
    async createTenantNamespace(name, labels) {
      namespaces.set(name, { labels, createdAt: Date.now() });
      denied.add(name);
    },
    async namespaceShape(name) {
      return { managed: true, denyPolicy: denied.has(name), quota: true, podSecurity: 'baseline' };
    },
    async createPod(namespace, pod) {
      pods[`${namespace}/${pod.name}`] = pod;
    },
    async podState(namespace, name): Promise<PodState> {
      if (name === 'listener') {
        const ip = listenerIp(namespace);
        return ip
          ? { phase: 'Running', ip, detail: '' }
          : { phase: 'Pending', ip: null, detail: net.listenerDetail ?? 'ContainerCreating' };
      }
      return { phase: net.probePhase ?? 'Succeeded', ip: null, detail: '' };
    },
    async podLog(namespace, name) {
      const lines = (pods[`${namespace}/${name}`].env?.PROBE_TARGETS ?? '').split('\n');
      const b = [...namespaces.keys()].find((n) => n.endsWith('-b'))!;
      return (
        lines
          .filter(Boolean)
          .map((line) => {
            const [id] = line.split(' ');
            let outcome: Outcome = 'timeout';
            if (id === 't0') outcome = 'open';
            if (id === 't900') {
              insideCalls += 1;
              outcome =
                net.insideOtherAfter !== undefined && insideCalls > net.insideOtherAfter
                  ? 'open'
                  : (net.insideOther ?? 'open');
            }
            if (id === 't1') outcome = net.crossTenant ?? 'timeout';
            if (id === 't2') {
              outcome = denied.has(b)
                ? (net.crossTenant ?? 'timeout')
                : (net.withoutPolicy ?? 'open');
            }
            return `RESULT ${id} ${outcome}`;
          })
          .join('\n') + '\nDONE\n'
      );
    },
    async discover() {
      throw new Error('an enforcement run must not discover platform targets');
    },
    async removeDenyPolicy(namespace) {
      if (net.failRemove) throw new Error('networkpolicies is forbidden');
      removed.push(namespace);
      denied.delete(namespace);
    },
    async deleteNamespace(name) {
      namespaces.delete(name);
    },
    async namespaceExists(name) {
      return namespaces.has(name);
    },
    async listSelfTestNamespaces() {
      return [];
    }
  };
  return { cluster, namespaces, pods, removed };
}

function selftestService(
  fake: ReturnType<typeof fakeCluster>,
  created: (string | undefined)[] = []
) {
  const svc = new SelfTestService(
    {
      create: (clusterId?: string) => {
        created.push(clusterId);
        return fake.cluster;
      },
      memberIds: () => []
    } as any,
    { canCoordinate: false } as any
  );
  svc.timeouts = { listenerMs: 100, probeMs: 100, deleteMs: 50, pollMs: 1 };
  return svc;
}

async function enforcementRun(net: FakeNetwork = {}) {
  const fake = fakeCluster(net);
  const created: (string | undefined)[] = [];
  const svc = selftestService(fake, created);
  const started = svc.start(null, { clusterId: 'fra', scope: 'enforcement' });
  await svc.whenDone(started.id);
  return { run: svc.get(started.id)!, fake, svc, created };
}

test('a clean enforcement run proves the deny and then the same path without the policy', async () => {
  const { run, fake, created } = await enforcementRun();
  assert.deepEqual(created, ['fra']);
  assert.equal(run.clusterId, 'fra');
  assert.equal(run.enforcement?.status, 'pass');
  assert.match(run.enforcement!.reason, /blocked \(timeout\)/);
  assert.equal(fake.removed.length, 1);
  assert.ok(fake.removed[0].endsWith('-b'));
  assert.ok(Object.keys(fake.pods).some((k) => k.endsWith('-a/probe-open-1')));
  assert.equal(fake.namespaces.size, 0);
  assert.deepEqual(run.leftovers, []);
});

test('a REJECTing enforcer (connection refused under the policy) still proves enforcement', async () => {
  const { run } = await enforcementRun({ crossTenant: 'refused' });
  assert.equal(run.enforcement?.status, 'pass');
});

test('a connection that opens across namespaces fails and skips the policyless step', async () => {
  const { run, fake } = await enforcementRun({ crossTenant: 'open' });
  assert.equal(run.enforcement?.status, 'fail');
  assert.deepEqual(fake.removed, []);
  assert.equal(fake.namespaces.size, 0);
});

test('every broken probe shape is inconclusive, never a pass, and cleans up', async () => {
  const cases: [FakeNetwork, RegExp][] = [
    [{ withoutPolicy: 'timeout' }, /still failed \(timeout\)/],
    [{ insideOther: 'timeout' }, /did not answer a probe from its own namespace/],
    [{ crossTenant: 'error' }, /no usable answer \(error\)/],
    [
      { listenerIp: null, listenerDetail: 'ImagePullBackOff: pull access denied' },
      /DOCTOR_PROBE_IMAGE/
    ],
    [{ probePhase: 'Pending' }, /probe pod did not finish/],
    [{ failRemove: true }, /networkpolicies is forbidden/]
  ];
  for (const [net, reason] of cases) {
    const { run, fake } = await enforcementRun(net);
    assert.equal(run.enforcement?.status, 'inconclusive', JSON.stringify(net));
    assert.match(run.enforcement!.reason, reason);
    assert.equal(fake.namespaces.size, 0, JSON.stringify(net));
  }
});

test('the verdict demands a tenant-shaped namespace before it believes a block', () => {
  const verdict = enforcementVerdict({
    shape: { managed: true, denyPolicy: false, quota: true, podSecurity: 'baseline' },
    sameNamespace: 'open',
    insideOther: 'open',
    crossTenant: 'timeout',
    withoutPolicy: 'open'
  });
  assert.equal(verdict.status, 'inconclusive');
});

test('member runs stay out of the home doctor and run beside a home run', async () => {
  const fake = fakeCluster();
  const created: (string | undefined)[] = [];
  const svc = selftestService(fake, created);
  const member = svc.start(null, { clusterId: 'fra', scope: 'enforcement' });
  const home = svc.start(null);
  await Promise.all([svc.whenDone(member.id), svc.whenDone(home.id)]);
  assert.deepEqual(created, ['fra', undefined]);
  assert.equal(svc.latestFinished()?.id, home.id);
  assert.equal('clusterId' in svc.get(home.id)!, false);
  assert.equal('scope' in svc.get(home.id)!, false);
  const again = svc.start(null, { clusterId: 'fra', scope: 'enforcement' });
  assert.throws(
    () => svc.start(null, { clusterId: 'fra', scope: 'enforcement' }),
    ConflictException
  );
  await svc.whenDone(again.id);
});

test('member runs never push the home run out of the history', async () => {
  const fake = fakeCluster();
  const svc = selftestService(fake);
  const home = svc.start(null);
  await svc.whenDone(home.id);
  for (let i = 0; i < 12; i += 1) {
    const member = svc.start(null, { clusterId: 'fra', scope: 'enforcement' });
    await svc.whenDone(member.id);
  }
  assert.equal(svc.latestFinished()?.id, home.id);
  assert.ok(svc.get(home.id));
});

function fakeKube() {
  const calls: {
    createNamespace: any[][];
    pods: any[];
    forgot: string[];
    deletedPolicies: string[];
  } = {
    createNamespace: [],
    pods: [],
    forgot: [],
    deletedPolicies: []
  };
  const core = (who: string) => ({
    who,
    createNamespacedPod: async (_ns: string, pod: any) => {
      calls.pods.push({ who, pod });
    },
    deleteNamespace: async () => {}
  });
  const homeCore = core('home');
  const kubernetes: any = {
    kc: { home: true },
    getCoreV1Api: () => homeCore,
    ensureKubeConfig: () => {},
    apiserverEndpoints: async (id?: string) => ({ ips: [id ?? 'home'], ports: [6443] })
  };
  const namespaces: any = {
    createNamespace: async (...args: any[]) => {
      calls.createNamespace.push(args);
      return { created: true };
    },
    applyNamespaceQuota: async () => {}
  };
  const memberKc: any = {
    makeApiClient: (api: any) =>
      api.name === 'NetworkingV1Api'
        ? {
            deleteNamespacedNetworkPolicy: async (name: string, ns: string) => {
              calls.deletedPolicies.push(`${ns}/${name}`);
            }
          }
        : core('fra')
  };
  const registry: any = {
    require: (id: string) => {
      if (id !== 'fra') throw new Error(`no cluster ${id}`);
      return memberKc;
    },
    usableIds: () => ['home', 'fra'],
    setting: (id: string, key: string) =>
      id === 'fra' && key === 'tenantRuntimeClass' ? 'kata-fra' : undefined,
    forget: (ns: string) => calls.forgot.push(ns)
  };
  return { calls, kubernetes, namespaces, registry };
}

test('the home self-test cluster keeps using the home client exactly as before', async () => {
  const { calls, kubernetes, namespaces, registry } = fakeKube();
  const factory = new SelfTestClusterFactory(kubernetes, namespaces, registry);
  const home = factory.create();
  assert.ok(home instanceof KubeSelfTestCluster);
  const previous = process.env.TENANT_RUNTIME_CLASS;
  process.env.TENANT_RUNTIME_CLASS = 'gvisor-home';
  try {
    await home.createTenantNamespace('orchard-selftest-x-a', { 'orchard.my/selftest': 'st-1' });
    await home.createPod('orchard-selftest-x-a', { name: 'listener', role: 'listener' });
    await home.deleteNamespace('orchard-selftest-x-a');
  } finally {
    if (previous === undefined) delete process.env.TENANT_RUNTIME_CLASS;
    else process.env.TENANT_RUNTIME_CLASS = previous;
  }
  assert.deepEqual(calls.createNamespace, [
    ['orchard-selftest-x-a', undefined, { 'orchard.my/selftest': 'st-1' }]
  ]);
  assert.equal(calls.pods[0].who, 'home');
  assert.equal(calls.pods[0].pod.spec.runtimeClassName, 'gvisor-home');
  assert.deepEqual(calls.forgot, []);
  assert.deepEqual(factory.memberIds(), ['fra']);
});

test('a member self-test cluster creates, probes and deletes on that cluster only', async () => {
  const { calls, kubernetes, namespaces, registry } = fakeKube();
  const member = new SelfTestClusterFactory(kubernetes, namespaces, registry).create('fra');
  await member.createTenantNamespace('orchard-selftest-y-a', { 'orchard.my/selftest': 'st-2' });
  await member.createPod('orchard-selftest-y-a', { name: 'probe', role: 'probe' });
  await member.removeDenyPolicy('orchard-selftest-y-b');
  await member.deleteNamespace('orchard-selftest-y-a');
  assert.deepEqual(calls.createNamespace, [
    ['orchard-selftest-y-a', undefined, { 'orchard.my/selftest': 'st-2' }, { clusterId: 'fra' }]
  ]);
  assert.equal(calls.pods[0].who, 'fra');
  assert.equal(calls.pods[0].pod.spec.runtimeClassName, 'kata-fra');
  assert.equal(calls.pods[0].pod.metadata.labels['orchard.my/selftest'], 'true');
  assert.deepEqual(calls.deletedPolicies, ['orchard-selftest-y-b/default-deny-all']);
  assert.deepEqual(calls.forgot, ['orchard-selftest-y-a']);
  assert.throws(() => new SelfTestClusterFactory(kubernetes, namespaces, registry).create('ams'));
});

function memoryCache() {
  const store = new Map<string, any>();
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: any) => {
      store.set(key, JSON.parse(JSON.stringify(value)));
    }
  };
}

function proofWorld(
  opts: { record?: EnforcementRecord; uid?: string; canCoordinate?: boolean } = {}
) {
  const cache = memoryCache();
  const subject: EnforcementSubject = {
    clusterId: 'fra',
    kubeSystemUid: 'uid-fra',
    credential: 'cred-1'
  };
  if (opts.record) cache.store.set(enforcementKey('fra', 'uid-fra'), opts.record);
  const registry: any = {
    kc: (id: string) => (id === 'fra' ? {} : null),
    kubeSystemUid: () => 'uid-fra',
    credentialFingerprint: () => 'cred-1'
  };
  const started: any[] = [];
  let verdict: { status: 'pass' | 'fail' | 'inconclusive'; reason: string } = {
    status: 'pass',
    reason: 'blocked and then reached'
  };
  const selftest: any = {
    start: (_by: unknown, o: any) => {
      started.push(o);
      return { id: `st-${started.length}` };
    },
    whenDone: async () => {},
    get: (id: string) => ({ id, enforcement: verdict, leftovers: [], error: null })
  };
  const proofs = new EnforcementProofService(selftest, cache as any, registry, {
    canCoordinate: opts.canCoordinate ?? true
  } as any);
  (proofs as any).liveUid = async () => opts.uid ?? 'uid-fra';
  let clock = Date.parse('2026-12-17T12:00:00.000Z');
  proofs.now = () => clock;
  return {
    proofs,
    cache,
    subject,
    started,
    setVerdict: (v: typeof verdict) => {
      verdict = v;
    },
    advance: (ms: number) => {
      clock += ms;
    },
    at: () => new Date(clock).toISOString()
  };
}

const record = (over: Partial<EnforcementRecord> = {}): EnforcementRecord => ({
  status: 'pass',
  reason: 'blocked and then reached',
  runId: 'st-old',
  finishedAt: '2026-12-17T11:00:00.000Z',
  credential: 'cred-1',
  ...over
});

test('k3s nodes with a passing self-test have no enforcer gap', async () => {
  const w = proofWorld();
  const first = await w.proofs.proof(w.subject, 'start');
  assert.equal(first.status, 'pending');
  assert.deepEqual(w.started, [{ clusterId: 'fra', scope: 'enforcement' }]);
  await w.proofs.whenSettled('fra');
  const result = await checkIsolationPrereqs(reader(), {
    runtimeClass: null,
    enforcement: () => w.proofs.proof(w.subject, 'start')
  });
  assert.deepEqual(result, { ok: true, missing: [] });
  assert.equal(w.started.length, 1);
});

test('an inconclusive or failed self-test leaves the gap with what happened', async () => {
  for (const [status, pattern] of [
    ['inconclusive', /was inconclusive, so it does not count: the probe pod did not finish/],
    ['fail', /failed: .*--disable-network-policy/]
  ] as const) {
    const w = proofWorld();
    w.setVerdict({ status, reason: 'the probe pod did not finish (Pending)' });
    await w.proofs.proof(w.subject, 'start');
    await w.proofs.whenSettled('fra');
    const result = await checkIsolationPrereqs(reader(), {
      runtimeClass: null,
      enforcement: () => w.proofs.proof(w.subject, 'read')
    });
    assert.equal(result.ok, false);
    assert.equal(result.missing.length, 1);
    assert.match(result.missing[0], /k3s or RKE2/);
    assert.match(result.missing[0], pattern);
  }
});

test('a pending self-test is not a pass, and a passive enforcer never runs one', async () => {
  const pending: EnforcementProof = { status: 'pending', message: 'running' };
  const facts = (over: Partial<IsolationFacts>): IsolationFacts => ({
    admission: {
      policies: EXPECTED_POLICIES,
      bindings: EXPECTED_POLICIES.map((n) => ({ name: n, policyName: n, actions: [] }))
    },
    apiGroups: [],
    daemonSets: [],
    tenantSecretsRole: { name: 'orchard-tenant-secrets', exists: true },
    runtimeClass: null,
    ...over
  });
  assert.equal(isolationGaps(facts({ embeddedPolicy: true, enforcement: pending })).length, 1);
  assert.equal(
    isolationGaps(facts({ embeddedPolicy: true, enforcement: null }))[0].includes(
      'has not run yet'
    ),
    true
  );
  let asked = 0;
  const lookup = async () => {
    asked += 1;
    return { status: 'pass', message: 'ok' } as EnforcementProof;
  };
  const cilium = await checkIsolationPrereqs(reader({ apiGroups: async () => ['cilium.io'] }), {
    runtimeClass: null,
    enforcement: lookup
  });
  assert.equal(cilium.ok, true);
  const plain = await checkIsolationPrereqs(
    reader({ nodes: async () => [{ name: 'n', kubelet: 'v1.33.4' }] }),
    {
      runtimeClass: null,
      enforcement: lookup
    }
  );
  assert.equal(plain.ok, false);
  assert.match(plain.missing[0], /^a NetworkPolicy enforcer \(Cilium/);
  assert.equal(asked, 0);
});

test('the cached pass is keyed on cluster id and kube-system uid, and on the credential', async () => {
  const w = proofWorld({ record: record() });
  assert.equal((await w.proofs.proof(w.subject, 'read')).status, 'pass');
  assert.equal(
    (await w.proofs.proof({ ...w.subject, kubeSystemUid: 'uid-rebuilt' }, 'read')).status,
    'pending'
  );
  assert.equal(
    (await w.proofs.proof({ ...w.subject, clusterId: 'ams' }, 'read')).status,
    'pending'
  );
  assert.equal(
    (await w.proofs.proof({ ...w.subject, credential: 'cred-2' }, 'read')).status,
    'pending'
  );
  assert.deepEqual(w.started, []);
});

test('the cached pass expires after its bound and refreshes before it lapses', async () => {
  const w = proofWorld({ record: record({ finishedAt: '2026-12-17T12:00:00.000Z' }) });
  w.advance(ENFORCEMENT_REFRESH_MS - 1000);
  assert.equal((await w.proofs.proof(w.subject, 'start')).status, 'pass');
  assert.equal(w.started.length, 0);
  w.advance(2000);
  assert.equal((await w.proofs.proof(w.subject, 'start')).status, 'pass');
  assert.equal(w.started.length, 1);
  await w.proofs.whenSettled('fra');
  const stale = proofWorld({ record: record({ finishedAt: '2026-12-17T12:00:00.000Z' }) });
  stale.advance(ENFORCEMENT_TTL_MS);
  assert.equal((await stale.proofs.proof(stale.subject, 'read')).status, 'pending');
});

test('a forced test re-runs without dropping a valid pass; failures retry on their own', async () => {
  const w = proofWorld({ record: record() });
  w.setVerdict({ status: 'inconclusive', reason: 'image pull failed' });
  assert.equal((await w.proofs.proof(w.subject, 'force')).status, 'pass');
  await w.proofs.whenSettled('fra');
  assert.equal(w.started.length, 1);
  const now = await w.proofs.proof(w.subject, 'read');
  assert.equal(now.status, 'inconclusive');
  assert.match(now.message, /image pull failed/);
  assert.equal(w.cache.store.get(enforcementKey('fra', 'uid-fra')).runId, 'st-1');
  await w.proofs.proof(w.subject, 'start');
  assert.equal(w.started.length, 1);
  w.advance(ENFORCEMENT_RETRY_MS);
  await w.proofs.proof(w.subject, 'start');
  assert.equal(w.started.length, 2);
  await w.proofs.whenSettled('fra');
});

test('a run is never started outside a coordinating replica or against another cluster', async () => {
  const laptop = proofWorld({ canCoordinate: false });
  assert.equal((await laptop.proofs.proof(laptop.subject, 'force')).status, 'pending');
  assert.deepEqual(laptop.started, []);
  const swapped = proofWorld({ uid: 'uid-other' });
  await swapped.proofs.proof(swapped.subject, 'start');
  await swapped.proofs.whenSettled('fra');
  assert.deepEqual(swapped.started, []);
  const stored = swapped.cache.store.get(enforcementKey('fra', 'uid-fra'));
  assert.equal(stored.status, 'inconclusive');
  assert.match(stored.reason, /uid-other/);
  const stale = proofWorld();
  assert.equal(stale.proofs.start({ ...stale.subject, credential: 'cred-not-loaded-yet' }), false);
  assert.equal(stale.proofs.start({ ...stale.subject, clusterId: 'home' }), false);
});

function health(proofs: any, canProbe = true) {
  const registry: any = {
    setting: (_id: string, key: string) => (key === 'registryProject' ? 'fra-images' : undefined),
    home: () => ({}),
    refresh: async () => {}
  };
  const probe: any = {
    identify: async () => ({ kubeSystemUid: 'uid-fra', kubernetesVersion: 'v1.33.4+k3s1' }),
    isolationGaps: (_kc: unknown, runtimeClass: string | null, enforcement?: any) =>
      checkIsolationPrereqs(reader(), { runtimeClass, enforcement }).then((r) => r.missing)
  };
  const crypto: any = { decrypt: (v: string) => v.replace(/^enc:/, '') };
  const svc = new ClusterHealthService(
    {} as any,
    registry,
    crypto,
    probe,
    {} as any,
    { canCoordinate: canProbe } as any,
    { isLeader: () => canProbe } as any,
    proofs
  );
  (svc as any).kubeconfigFor = () => ({});
  return svc;
}

test('the health probe gates a k3s member on the cached proof and never starts runs from home', async () => {
  const modes: string[] = [];
  const proofs = {
    status: 'pass' as EnforcementProof['status'],
    proof: async (_s: EnforcementSubject, mode: string) => {
      modes.push(mode);
      return { status: proofs.status, message: `self-test said ${proofs.status}` };
    }
  };
  const svc = health(proofs);
  const row = { id: 'fra', kubeconfig: 'enc:x', kubeSystemUid: 'uid-fra' };
  const ok = await svc.probeRow(row, 'start');
  assert.ok(ok.ok && ok.isolation && 'gaps' in ok.isolation && ok.isolation.gaps.length === 0);
  proofs.status = 'inconclusive';
  const blocked = await svc.probeRow(row, 'force');
  assert.ok(blocked.ok && blocked.isolation && 'gaps' in blocked.isolation);
  assert.match((blocked as any).isolation.gaps[0], /self-test said inconclusive/);
  const moved = await svc.probeRow({ ...row, kubeSystemUid: 'uid-before' }, 'start');
  assert.ok(moved.ok);
  assert.deepEqual(modes, ['start', 'force', 'read']);
  assert.equal(await svc.isolationOf('home', {} as any), null);
  assert.equal(modes.length, 3);
});

test('the member doctor CNI check uses the cached self-test result', () => {
  const ok = <T>(value: T) => ({ ok: true as const, value });
  const base = {
    env: {},
    request: null,
    apiGroups: ok([] as string[]),
    daemonSets: ok([]),
    nodes: ok(K3S),
    selftest: null,
    member: true
  } as unknown as DoctorInputs;
  assert.equal(cniCheck(base).status, 'unknown');
  const pass = cniCheck({
    ...base,
    enforcement: { status: 'pass', message: 'Isolation self-test st-1 proved enforcement.' }
  });
  assert.equal(pass.status, 'pass');
  assert.match(pass.evidence, /st-1/);
  assert.equal(
    cniCheck({ ...base, enforcement: { status: 'fail', message: 'reached' } }).status,
    'fail'
  );
  const unsure = cniCheck({
    ...base,
    enforcement: { status: 'inconclusive', message: 'was inconclusive: image pull failed.' }
  });
  assert.equal(unsure.status, 'unknown');
  assert.match(unsure.evidence, /image pull failed/);
});

test('a listener that comes up late is retried, and the cross probe only runs after both controls answer', async () => {
  const { run, fake } = await enforcementRun({ insideOther: 'refused', insideOtherAfter: 1 });
  assert.equal(run.enforcement?.status, 'pass');
  const names = Object.keys(fake.pods);
  assert.ok(names.some((k) => k.endsWith('-b/probe-inside-2')));
  assert.ok(names.some((k) => k.endsWith('-a/probe-cross')));
});

test('a control that never answers stops the run before any cross-namespace probe', async () => {
  const { run, fake } = await enforcementRun({ insideOther: 'refused' });
  assert.equal(run.enforcement?.status, 'inconclusive');
  assert.ok(!Object.keys(fake.pods).some((k) => k.endsWith('/probe-cross')));
});

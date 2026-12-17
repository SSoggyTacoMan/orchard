import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException
} from '@nestjs/common';
import { validateClusterId, mergeClusterSettings } from '../src/clusters/dto/cluster.dto';
import { ClustersService } from '../src/clusters/clusters.service';
import {
  ClusterHealthService,
  nextClusterState,
  transitionAction
} from '../src/clusters/cluster-health.service';
import {
  clusterUsable,
  isPlaceableRow,
  placeNamespaceForOrg
} from '../src/clusters/cluster-placement';
import { EnvironmentsService } from '../src/projects/environments.service';
import { AdminService } from '../src/admin/admin.service';

const KUBECONFIG = JSON.stringify({
  apiVersion: 'v1',
  kind: 'Config',
  'current-context': 'c',
  clusters: [{ name: 'c', cluster: { server: 'https://fra.example:6443' } }],
  users: [{ name: 'u', user: { token: 'abc' } }],
  contexts: [{ name: 'c', context: { cluster: 'c', user: 'u' } }]
});

function clusterRow(over: Record<string, any> = {}) {
  return {
    id: 'fra',
    name: 'Frankfurt',
    isDefault: false,
    auth: 'kubeconfig',
    apiServer: 'https://fra.example:6443',
    kubeconfig: `enc:${KUBECONFIG}`,
    kubeSystemUid: 'uid-fra',
    kubernetesVersion: 'v1.34.0',
    status: 'ready',
    statusMessage: null,
    lastSeenAt: null,
    settings: over.id === 'home' ? {} : { registryProject: `orchard-${over.id ?? 'fra'}` },
    createdAt: new Date(0),
    updatedAt: new Date(1),
    ...over
  };
}

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return row[k] !== v.not;
      if ('in' in v) return v.in.includes(row[k]);
      if ('notIn' in v) return !v.notIn.includes(row[k]);
    }
    if (v instanceof Date) return row[k]?.getTime?.() === v.getTime();
    return row[k] === v;
  });
}

function world(
  opts: {
    clusters?: any[];
    orgs?: any[];
    envs?: any[];
    identity?: { kubeSystemUid: string; kubernetesVersion: string } | Error;
    missing?: string[];
    gaps?: string[];
  } = {}
) {
  const state = {
    clusters: opts.clusters ?? [
      clusterRow({
        id: 'home',
        name: 'Home',
        isDefault: true,
        kubeconfig: null,
        auth: 'in_cluster',
        kubeSystemUid: 'uid-home'
      })
    ],
    orgs: opts.orgs ?? [],
    envs: opts.envs ?? [],
    audits: [] as any[],
    refreshed: 0,
    lockLog: [] as string[]
  };
  let lock: Promise<void> = Promise.resolve();
  const groupBy = (rows: () => any[]) => async () => {
    const counts = new Map<string, number>();
    for (const r of rows()) counts.set(r.clusterId, (counts.get(r.clusterId) ?? 0) + 1);
    return [...counts].map(([clusterId, n]) => ({ clusterId, _count: { _all: n } }));
  };
  const cluster = {
    findMany: async ({ where }: any = {}) =>
      state.clusters.filter((c) => matches(c, where)).map((c) => ({ ...c })),
    findUnique: async ({ where }: any) => state.clusters.find((c) => c.id === where.id) ?? null,
    findFirst: async ({ where }: any) => state.clusters.find((c) => matches(c, where)) ?? null,
    create: async ({ data }: any) => {
      if (state.clusters.some((c) => c.id === data.id))
        throw Object.assign(new Error('dup'), { code: 'P2002' });
      const row = clusterRow({ ...data, createdAt: new Date(), updatedAt: new Date() });
      state.clusters.push(row);
      return row;
    },
    update: async ({ where, data }: any) => {
      const row = state.clusters.find((c) => c.id === where.id)!;
      Object.assign(row, data, { updatedAt: new Date(row.updatedAt.getTime() + 1) });
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      const hit = state.clusters.filter((c) => matches(c, where));
      for (const row of hit)
        Object.assign(row, data, { updatedAt: new Date(row.updatedAt.getTime() + 1) });
      return { count: hit.length };
    },
    delete: async ({ where }: any) => {
      state.clusters = state.clusters.filter((c) => c.id !== where.id);
      return {};
    }
  };
  const prisma: any = {
    cluster,
    organization: {
      groupBy: groupBy(() => state.orgs),
      count: async ({ where }: any) => state.orgs.filter((o) => matches(o, where)).length
    },
    environment: {
      groupBy: groupBy(() => state.envs),
      count: async ({ where }: any) => state.envs.filter((e) => matches(e, where)).length
    },
    node: { groupBy: groupBy(() => []) },
    $executeRaw: async () => 1,
    $transaction: async (fn: (tx: any) => Promise<unknown>) => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const tx = {
        ...prisma,
        $queryRaw: async (strings: TemplateStringsArray) => {
          assert.match(strings.join('?'), /FOR UPDATE/);
          const prev = lock;
          lock = prev.then(() => held);
          await prev;
          state.lockLog.push('locked');
          return state.clusters.map((c) => ({
            id: c.id,
            name: c.name,
            status: c.status,
            status_message: c.statusMessage,
            is_default: c.isDefault,
            settings: c.settings
          }));
        }
      };
      try {
        return await fn(tx);
      } finally {
        release();
      }
    }
  };
  const registry: any = {
    home: () => ({ home: true }),
    refresh: async () => {
      state.refreshed++;
    },
    name: (id: string) => state.clusters.find((c) => c.id === id)?.name ?? id,
    forget: () => {},
    setting: (id: string, key: string) => state.clusters.find((c) => c.id === id)?.settings?.[key]
  };
  const crypto: any = {
    enabled: true,
    encrypt: (v: string) => `enc:${v}`,
    decrypt: (v: string) => v.replace(/^enc:/, '')
  };
  const probe: any = {
    identify: async () => {
      if (opts.identity instanceof Error) throw opts.identity;
      return opts.identity ?? { kubeSystemUid: 'uid-fra', kubernetesVersion: 'v1.34.0' };
    },
    missingAccess: async () => opts.missing ?? [],
    runtimeClasses: [] as (string | null)[],
    isolationGaps: async (_kc: unknown, runtimeClass: string | null) => {
      probe.runtimeClasses.push(runtimeClass);
      return opts.gaps ?? [];
    }
  };
  const audit: any = {
    log: async (e: any) => {
      state.audits.push(e);
    }
  };
  const lease: any = { canCoordinate: true };
  const leader: any = { isLeader: () => true };
  const health = new ClusterHealthService(prisma, registry, crypto, probe, audit, lease, leader);
  const service = new ClustersService(prisma, registry, crypto, probe, health, audit);
  return { state, service, health, prisma, registry, crypto, probe, lease, leader };
}

test('cluster ids are short lowercase slugs and never home', () => {
  assert.equal(validateClusterId('fra'), 'fra');
  assert.equal(validateClusterId('us-east-1'), 'us-east-1');
  for (const bad of ['', 'home', 'Fra', '1fra', 'fra-', 'a'.repeat(25), 'fra_1', 42]) {
    assert.throws(() => validateClusterId(bad), BadRequestException, String(bad));
  }
});

test('a settings patch replaces the whole object so cleared fields go away', async () => {
  const w = world({
    clusters: [
      clusterRow({ id: 'fra', settings: { ingressClass: 'traefik', storageClass: 'longhorn' } })
    ]
  });
  const view = await w.service.update('fra', { settings: { storageClass: 'ceph' } }, null);
  assert.deepEqual(view.settings, { storageClass: 'ceph' });
  await assert.rejects(
    () => w.service.update('fra', { settings: { nope: 1 } as any }, null),
    BadRequestException
  );
  assert.deepEqual(w.state.clusters[0].settings, { storageClass: 'ceph' });
  await assert.rejects(() => w.service.get('missing'), NotFoundException);
});

test('settings are limited to known keys with the right types', () => {
  assert.deepEqual(
    mergeClusterSettings(
      { ingressClass: 'traefik' },
      { publicHttpsPort: 8443, ciliumEnabled: true }
    ).settings,
    { ingressClass: 'traefik', publicHttpsPort: 8443, ciliumEnabled: true }
  );
  assert.deepEqual(
    mergeClusterSettings({ ingressClass: 'traefik' }, { ingressClass: null }).settings,
    {}
  );
  assert.throws(() => mergeClusterSettings({}, { kubeconfig: 'x' }), BadRequestException);
  assert.throws(() => mergeClusterSettings({}, { publicHttpPort: '80' }), BadRequestException);
  assert.throws(() => mergeClusterSettings({}, { publicHttpPort: 70000 }), BadRequestException);
  assert.throws(() => mergeClusterSettings({}, { ciliumEnabled: 'yes' }), BadRequestException);
  assert.throws(() => mergeClusterSettings({}, { storageClass: 5 }), BadRequestException);
  assert.deepEqual(
    mergeClusterSettings(
      {},
      { publicDeploymentDomain: 'FRA.Apps.Example.com.', tenantRuntimeClass: 'gvisor' }
    ).settings,
    { publicDeploymentDomain: 'fra.apps.example.com', tenantRuntimeClass: 'gvisor' }
  );
  for (const bad of ['https://x.example', 'no-dots', '-x.example', 'a b.example']) {
    assert.throws(
      () => mergeClusterSettings({}, { publicDeploymentDomain: bad }),
      BadRequestException,
      bad
    );
  }
  for (const bad of ['GVisor', 'g_visor', '-gvisor']) {
    assert.throws(
      () => mergeClusterSettings({}, { tenantRuntimeClass: bad }),
      BadRequestException,
      bad
    );
  }
  assert.deepEqual(
    mergeClusterSettings({}, { ingressNamespaces: ' Kube-System , traefik ,' }).settings,
    { ingressNamespaces: 'kube-system,traefik' }
  );
  for (const bad of [',', 'kube_system', 'a/b', '-x']) {
    assert.throws(
      () => mergeClusterSettings({}, { ingressNamespaces: bad }),
      BadRequestException,
      bad
    );
  }
});

test('connecting a cluster stores the kubeconfig encrypted and never returns it', async () => {
  const w = world();
  const view = await w.service.create(
    {
      id: 'fra',
      name: 'Frankfurt',
      kubeconfig: KUBECONFIG,
      settings: { registryProject: 'orchard-fra' }
    },
    'root'
  );
  assert.equal(view.status, 'ready');
  assert.equal(view.apiServer, 'https://fra.example:6443');
  assert.equal((view as any).kubeconfig, undefined);
  const row = w.state.clusters.find((c) => c.id === 'fra')!;
  assert.equal(row.kubeconfig, `enc:${KUBECONFIG}`);
  assert.equal(row.kubeSystemUid, 'uid-fra');
  assert.equal(row.auth, 'kubeconfig');
  assert.ok(w.state.refreshed > 0);
  assert.ok(w.state.audits.some((a) => a.action === 'cluster.created'));
});

test('connecting refuses home, duplicates, missing access and plaintext storage', async () => {
  const w = world();
  await assert.rejects(
    () => w.service.create({ id: 'home', name: 'x', kubeconfig: KUBECONFIG }, null),
    BadRequestException
  );
  await w.service.create({ id: 'fra', name: 'Frankfurt', kubeconfig: KUBECONFIG }, null);
  await assert.rejects(
    () => w.service.create({ id: 'fra', name: 'Again', kubeconfig: KUBECONFIG }, null),
    ConflictException
  );
  await assert.rejects(
    () => w.service.create({ id: 'ams', name: 'Same cluster', kubeconfig: KUBECONFIG }, null),
    /already connected as Frankfurt/
  );

  const denied = world({ missing: ['create namespaces', 'create pods/exec'] });
  await assert.rejects(
    () => denied.service.create({ id: 'fra', name: 'F', kubeconfig: KUBECONFIG }, null),
    (err: any) =>
      err instanceof BadRequestException &&
      (err.getResponse() as any).message[0] === "These credentials can't create namespaces." &&
      (err.getResponse() as any).message[1] === "These credentials can't create pods/exec."
  );
  assert.equal(denied.state.clusters.length, 1);

  const plain = world();
  plain.crypto.enabled = false;
  await assert.rejects(
    () => plain.service.create({ id: 'fra', name: 'F', kubeconfig: KUBECONFIG }, null),
    /SECRETS_ENCRYPTION_KEY/
  );

  const down = world({
    identity: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  });
  await assert.rejects(
    () => down.service.create({ id: 'fra', name: 'F', kubeconfig: KUBECONFIG }, null),
    /Couldn't reach the cluster at https:\/\/fra.example:6443/
  );
});

test('a cluster missing isolation prerequisites connects but is not placeable', async () => {
  const w = world({ gaps: ['the orchard-tenant-secrets ClusterRole'] });
  const view = await w.service.create(
    { id: 'fra', name: 'Frankfurt', kubeconfig: KUBECONFIG },
    null
  );
  assert.equal(view.status, 'connecting');
  assert.match(view.statusMessage!, /orchard-tenant-secrets ClusterRole/);
  await assert.rejects(() => w.service.makeDefault('fra', null), ConflictException);
  assert.equal(w.state.clusters.find((c) => c.id === 'home')!.isDefault, true);
});

test('a member without its own registry project is never placeable or the default', async () => {
  const w = world();
  const view = await w.service.create(
    { id: 'fra', name: 'Frankfurt', kubeconfig: KUBECONFIG },
    null
  );
  assert.equal(view.status, 'connecting');
  assert.match(view.statusMessage!, /Set a registry project for this cluster/);
  await assert.rejects(() => w.service.makeDefault('fra', null), ConflictException);

  const row = w.state.clusters.find((c) => c.id === 'fra')!;
  row.status = 'ready';
  row.statusMessage = null;
  await assert.rejects(
    () => w.service.makeDefault('fra', null),
    /Frankfurt has no registry project\. Set a registry project for this cluster\./
  );
  assert.equal(isPlaceableRow(row, true), false);
  const reg = registryFor({ o1: 'fra' }, { fra: true });
  reg.setting = () => undefined;
  assert.equal(clusterUsable(reg, 'fra'), false);
  await assert.rejects(() => placeNamespaceForOrg(reg, 'o1'), /has no registry project yet/);

  const fixed = await w.service.update(
    'fra',
    { settings: { registryProject: 'Orchard-FRA' } },
    null
  );
  assert.equal(fixed.settings.registryProject, 'orchard-fra');
  assert.equal(fixed.status, 'ready');
  assert.equal(
    isPlaceableRow(
      w.state.clusters.find((c) => c.id === 'fra')!,
      true
    ),
    true
  );
  await w.service.makeDefault('fra', null);
  assert.equal(w.state.clusters.find((c) => c.id === 'fra')!.isDefault, true);
});

test("a member registry project can't be home's, another cluster's, or change under environments", async () => {
  const w = world({
    clusters: [
      clusterRow({
        id: 'home',
        name: 'Home',
        isDefault: true,
        kubeconfig: null,
        kubeSystemUid: 'uid-home'
      }),
      clusterRow({ id: 'fra' })
    ],
    envs: [{ id: 'e1', clusterId: 'fra' }]
  });
  w.probe.identify = async () => ({ kubeSystemUid: 'uid-ams', kubernetesVersion: 'v1.34.0' });
  const previous = process.env.REGISTRY_PROJECT;
  delete process.env.REGISTRY_PROJECT;
  try {
    await assert.rejects(
      () =>
        w.service.create(
          {
            id: 'ams',
            name: 'Amsterdam',
            kubeconfig: KUBECONFIG,
            settings: { registryProject: 'orchard' }
          },
          null
        ),
      /home cluster's registry project/
    );
    await assert.rejects(
      () =>
        w.service.create(
          {
            id: 'ams',
            name: 'Amsterdam',
            kubeconfig: KUBECONFIG,
            settings: { registryProject: 'orchard-fra' }
          },
          null
        ),
      /Frankfurt already uses the registry project orchard-fra/
    );
    assert.ok(!w.state.clusters.some((c) => c.id === 'ams'));
    await w.service.create(
      {
        id: 'ams',
        name: 'Amsterdam',
        kubeconfig: KUBECONFIG,
        settings: { registryProject: 'orchard-ams' }
      },
      null
    );
    await assert.rejects(
      () => w.service.update('fra', { settings: { registryProject: 'orchard-fra-2' } }, null),
      /runs 1 environment whose images live in the registry project orchard-fra/
    );
    await assert.rejects(() => w.service.update('fra', { settings: {} }, null), ConflictException);
    await assert.rejects(
      () => w.service.update('ams', { settings: { registryProject: 'orchard-fra' } }, null),
      /Frankfurt already uses/
    );
    assert.equal(
      w.state.clusters.find((c) => c.id === 'fra')!.settings.registryProject,
      'orchard-fra'
    );
    await w.service.update('ams', { settings: { registryProject: 'orchard-ams-2' } }, null);
    assert.equal(
      w.state.clusters.find((c) => c.id === 'ams')!.settings.registryProject,
      'orchard-ams-2'
    );
    for (const bad of ['-fra', 'a/b', 'fra project', 'a'.repeat(256)]) {
      assert.throws(
        () => mergeClusterSettings({}, { registryProject: bad }),
        BadRequestException,
        bad
      );
    }
  } finally {
    if (previous !== undefined) process.env.REGISTRY_PROJECT = previous;
  }
});

test('delete is refused while anything is on the cluster, and for home or the default', async () => {
  const w = world({
    clusters: [
      clusterRow({ id: 'home', name: 'Home', isDefault: true, kubeconfig: null }),
      clusterRow({ id: 'fra' }),
      clusterRow({ id: 'ams', name: 'Amsterdam', kubeSystemUid: 'uid-ams' })
    ],
    orgs: [{ id: 'o1', clusterId: 'fra' }],
    envs: [{ id: 'e1', clusterId: 'fra' }]
  });
  await assert.rejects(() => w.service.remove('home', null), BadRequestException);
  await assert.rejects(() => w.service.remove('fra', null), /1 organization and 1 environment/);
  w.state.envs = [];
  await assert.rejects(() => w.service.remove('fra', null), ConflictException);
  w.state.clusters.find((c) => c.id === 'ams')!.isDefault = true;
  await assert.rejects(() => w.service.remove('ams', null), /default/);
  w.state.clusters.find((c) => c.id === 'ams')!.isDefault = false;
  await w.service.remove('ams', 'root');
  assert.ok(!w.state.clusters.some((c) => c.id === 'ams'));
  assert.ok(w.state.audits.some((a) => a.action === 'cluster.deleted'));
});

test('two concurrent default changes leave exactly one default', async () => {
  const w = world({
    clusters: [
      clusterRow({ id: 'home', name: 'Home', isDefault: true, kubeconfig: null }),
      clusterRow({ id: 'fra' }),
      clusterRow({ id: 'ams', name: 'Amsterdam', kubeSystemUid: 'uid-ams' })
    ]
  });
  await Promise.all([w.service.makeDefault('fra', null), w.service.makeDefault('ams', null)]);
  const defaults = w.state.clusters.filter((c) => c.isDefault).map((c) => c.id);
  assert.equal(defaults.length, 1);
  assert.equal(w.state.lockLog.length, 2);
  const list = await w.service.list();
  assert.equal(list.clusters.filter((c) => c.isDefault).length, 1);
  assert.equal(list.clusters[0].id, 'home');
});

test('health pins the uid on first contact and flags a different cluster as mismatch', async () => {
  const fresh = nextClusterState(
    { id: 'fra', kubeSystemUid: null, kubernetesVersion: null },
    {
      ok: true,
      identity: { kubeSystemUid: 'u1', kubernetesVersion: 'v1' },
      isolation: { gaps: [] }
    }
  );
  assert.equal(fresh.status, 'ready');
  assert.equal(fresh.kubeSystemUid, 'u1');

  const swapped = nextClusterState(
    { id: 'fra', kubeSystemUid: 'u1', kubernetesVersion: 'v1' },
    {
      ok: true,
      identity: { kubeSystemUid: 'u2', kubernetesVersion: 'v2' },
      isolation: { gaps: [] }
    }
  );
  assert.equal(swapped.status, 'mismatch');
  assert.equal(swapped.kubeSystemUid, 'u1');
  assert.equal(swapped.seen, false);

  const down = nextClusterState(
    { id: 'fra', kubeSystemUid: 'u1', kubernetesVersion: 'v1' },
    { ok: false, error: 'timed out' }
  );
  assert.equal(down.status, 'unreachable');
  assert.equal(down.kubeSystemUid, 'u1');

  const home = nextClusterState(
    { id: 'home', kubeSystemUid: 'u1', kubernetesVersion: 'v1' },
    { ok: true, identity: { kubeSystemUid: 'u2', kubernetesVersion: 'v1' }, isolation: null }
  );
  assert.equal(home.status, 'ready');

  assert.equal(transitionAction('ready', 'unreachable'), 'cluster.unreachable');
  assert.equal(transitionAction('ready', 'mismatch'), 'cluster.mismatch');
  assert.equal(transitionAction('unreachable', 'ready'), 'cluster.recovered');
  assert.equal(transitionAction('ready', 'ready'), null);
});

test('the health service writes the pinned uid and the mismatch, and mismatch sticks', async () => {
  const w = world({
    clusters: [clusterRow({ id: 'fra', kubeSystemUid: null, status: 'connecting' })]
  });
  w.registry.home = () => null;
  await w.health.tick();
  const row = w.state.clusters[0];
  assert.equal(row.kubeSystemUid, 'uid-fra');
  assert.equal(row.status, 'ready');

  w.probe.identify = async () => ({ kubeSystemUid: 'uid-other', kubernetesVersion: 'v1.34.0' });
  await w.health.tick();
  assert.equal(row.status, 'mismatch');
  assert.equal(row.kubeSystemUid, 'uid-fra');
  assert.ok(w.state.audits.some((a) => a.action === 'cluster.mismatch'));

  w.probe.identify = async () => ({ kubeSystemUid: 'uid-fra', kubernetesVersion: 'v1.34.0' });
  await w.health.tick();
  assert.equal(row.status, 'mismatch', 'the background probe never clears a mismatch');

  w.probe.identify = async () => ({ kubeSystemUid: 'uid-other', kubernetesVersion: 'v1.34.0' });
  await assert.rejects(
    () => w.service.update('fra', { kubeconfig: KUBECONFIG }, null),
    /different cluster/
  );
  w.probe.identify = async () => ({ kubeSystemUid: 'uid-fra', kubernetesVersion: 'v1.34.0' });
  const fixed = await w.service.update('fra', { kubeconfig: KUBECONFIG }, null);
  assert.equal(fixed.status, 'ready');
});

test('the health service only probes as the leader and skips disabled clusters', async () => {
  let probed = 0;
  const w = world({
    clusters: [clusterRow({ id: 'fra' }), clusterRow({ id: 'ams', status: 'disabled' })]
  });
  w.probe.identify = async () => {
    probed++;
    return { kubeSystemUid: 'uid-fra', kubernetesVersion: 'v1' };
  };
  w.leader.isLeader = () => false;
  await w.health.tick();
  assert.equal(probed, 0);
  w.leader.isLeader = () => true;
  w.lease.canCoordinate = false;
  await w.health.tick();
  assert.equal(probed, 0);
  w.lease.canCoordinate = true;
  await w.health.tick();
  assert.equal(probed, 1);
});

test('a probe failure marks the cluster unreachable and alerts once', async () => {
  const w = world({ clusters: [clusterRow({ id: 'fra' })] });
  w.probe.identify = async () => {
    throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
  };
  await w.health.tick();
  await w.health.tick();
  const row = w.state.clusters[0];
  assert.equal(row.status, 'unreachable');
  assert.equal(row.kubeSystemUid, 'uid-fra');
  assert.equal(w.state.audits.filter((a) => a.action === 'cluster.unreachable').length, 1);
});

function registryFor(orgClusters: Record<string, string>, ready: Record<string, boolean>) {
  const remembered: [string, string][] = [];
  return {
    remembered,
    clusterForOrg: async (orgId: string) => orgClusters[orgId],
    kc: (id: string) => (ready[id] ? {} : null),
    status: (id: string) => (ready[id] ? 'ready' : 'unreachable'),
    name: (id: string) => id.toUpperCase(),
    setting: (id: string, key: string) => (key === 'registryProject' ? `orchard-${id}` : undefined),
    remember: (ns: string, id: string) => remembered.push([ns, id]),
    forget: () => {}
  } as any;
}

test('placement uses the org cluster and refuses one that is down', async () => {
  const registry = registryFor({ o1: 'fra', o2: 'ams' }, { fra: true, ams: false });
  assert.equal(await placeNamespaceForOrg(registry, 'o1'), 'fra');
  await assert.rejects(() => placeNamespaceForOrg(registry, 'o2'), ServiceUnavailableException);
});

function envWorld(
  orgCluster: string,
  ready: boolean,
  lockedCluster = orgCluster,
  landedCluster = orgCluster
) {
  const created: any[] = [];
  const namespaces: any[] = [];
  const deleted: string[] = [];
  const steps: string[] = [];
  const prisma: any = {
    project: {
      findUnique: async () => ({
        id: 'p1',
        slug: 'shop',
        namespace: 'acme-shop',
        organizationId: 'o1',
        organization: { slug: 'acme' }
      })
    },
    organization: { findUnique: async () => ({ maxEnvironments: null }) },
    environment: {
      findUnique: async () => null,
      findFirst: async () => null,
      count: async () => 0,
      create: async ({ data }: any) => {
        const row = { id: 'e1', ...data };
        created.push(row);
        return row;
      }
    },
    deletedDatabase: { findFirst: async () => null },
    retiredNamespace: { findUnique: async () => null }
  };
  prisma.$transaction = async (fn: (tx: any) => Promise<unknown>) => {
    steps.push('begin');
    const tx = {
      ...prisma,
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        steps.push(`${strings.join('?')} [${values.join(',')}]`);
        return [{ cluster_id: lockedCluster }];
      },
      environment: {
        ...prisma.environment,
        create: async (args: any) => {
          steps.push('create');
          return prisma.environment.create(args);
        }
      }
    };
    const out = await fn(tx);
    steps.push('commit');
    return out;
  };
  prisma.project.findFirst = async () => null;
  prisma.project.count = async () => 0;
  const k8sNamespace: any = {
    createNamespace: async (ns: string, prefix: string, labels: any, placement: any) => {
      namespaces.push({ ns, placement });
      return { created: true, clusterId: landedCluster };
    },
    deleteNamespace: async (ns: string) => {
      deleted.push(ns);
      return {};
    },
    applyProjectDatabaseIngress: async () => {}
  };
  const registry = registryFor({ o1: orgCluster }, { [orgCluster]: ready });
  const service = new EnvironmentsService(
    prisma,
    k8sNamespace,
    { applyProjectQuota: async () => {} } as any,
    { log: async () => {} } as any,
    { emit: () => {}, emitLocal: () => {} } as any,
    { syncNamespace: async () => {} } as any,
    {} as any,
    registry
  );
  return { service, created, namespaces, registry, deleted, steps };
}

test('a new environment is stamped with the org cluster and created there', async () => {
  const w = envWorld('fra', true);
  const env = await w.service.createEnvironment('p1', { name: 'Staging' }, 'u1');
  assert.equal(env.clusterId, 'fra');
  assert.equal(w.namespaces[0].placement.clusterId, 'fra');
  assert.equal(w.namespaces[0].placement.organizationId, 'o1');
  assert.match(env.id, /^[0-9a-f-]{36}$/);
  assert.equal(w.namespaces[0].placement.environmentId, env.id);
  assert.equal(w.created[0].id, env.id);
  assert.deepEqual(w.registry.remembered.at(-1), [env.namespace, 'fra']);
  assert.equal(w.steps[0], 'begin');
  assert.match(
    w.steps[1],
    /^SELECT cluster_id FROM organizations WHERE id = \?::uuid FOR SHARE \[o1\]$/
  );
  assert.deepEqual(w.steps.slice(2), ['create', 'commit']);
});

test('an environment is not created if the namespace landed on another cluster', async () => {
  const w = envWorld('fra', true, 'fra', 'ams');
  await assert.rejects(
    () => w.service.createEnvironment('p1', { name: 'Staging' }, 'u1'),
    /different cluster/
  );
  assert.equal(w.created.length, 0);
  assert.deepEqual(w.deleted, [w.namespaces[0].ns]);
});

test('an environment is not created if the org moved cluster meanwhile', async () => {
  const w = envWorld('fra', true, 'ams');
  await assert.rejects(
    () => w.service.createEnvironment('p1', { name: 'Staging' }, 'u1'),
    /moved to another cluster/
  );
  assert.equal(w.created.length, 0);
  assert.equal(w.deleted.length, 1);
  assert.equal(w.deleted[0], w.namespaces[0].ns);
});

test('no environment is created when the org cluster is down', async () => {
  const w = envWorld('fra', false);
  await assert.rejects(
    () => w.service.createEnvironment('p1', { name: 'Staging' }, 'u1'),
    ServiceUnavailableException
  );
  assert.equal(w.created.length, 0);
  assert.equal(w.namespaces.length, 0);
});

function adminWorld(over: { orgCluster?: string; envs?: any[]; clusters?: any[] } = {}) {
  const org: any = {
    id: 'o1',
    name: 'Acme',
    description: null,
    clusterId: over.orgCluster ?? 'home'
  };
  const clusters = over.clusters ?? [
    { id: 'home', name: 'Home', status: 'ready', statusMessage: null, isDefault: false },
    {
      id: 'fra',
      name: 'Frankfurt',
      status: 'ready',
      statusMessage: null,
      isDefault: true,
      settings: { registryProject: 'orchard-fra' }
    },
    {
      id: 'ams',
      name: 'Amsterdam',
      status: 'connecting',
      statusMessage: 'missing things',
      isDefault: false
    }
  ];
  const envs = over.envs ?? [];
  const created: any[] = [];
  const locks: string[] = [];
  const prisma: any = {
    organization: {
      findUnique: async () => ({ ...org }),
      findUniqueOrThrow: async () => ({ ...org }),
      update: async ({ data }: any) => Object.assign(org, data),
      create: async ({ data }: any) => {
        const row = { id: 'new', ...data };
        created.push(row);
        return row;
      }
    },
    cluster: {
      findUnique: async ({ where }: any) => clusters.find((c) => c.id === where.id) ?? null,
      findFirst: async ({ where }: any) => clusters.find((c) => matches(c, where)) ?? null
    },
    environment: {
      findFirst: async ({ where }: any) =>
        envs.find((e) => matches(e, { clusterId: where.clusterId })) ?? null,
      count: async ({ where }: any) =>
        envs.filter((e) => matches(e, { clusterId: where.clusterId })).length
    }
  };
  prisma.$transaction = async (fn: (tx: any) => Promise<unknown>) =>
    fn({
      ...prisma,
      $queryRaw: async (strings: TemplateStringsArray) => {
        locks.push(strings.join('?'));
        return [{ id: 'o1' }];
      }
    });
  const svc = Object.create(AdminService.prototype) as any;
  svc.prisma = prisma;
  svc.audit = { log: async () => {} };
  svc.settings = { getNewOrgCaps: async () => ({}) };
  svc.registry = {
    home: () => ({}),
    name: (id: string) => clusters.find((c) => c.id === id)?.name ?? id
  };
  return { svc, org, created, locks };
}

test('an org cannot be pinned elsewhere while it has environments on its cluster', async () => {
  const w = adminWorld({ envs: [{ clusterId: 'home' }, { clusterId: 'home' }] });
  await assert.rejects(
    () => w.svc.updateOrganization('o1', { clusterId: 'fra' }),
    (err: any) =>
      err instanceof ConflictException &&
      /This org has 2 environments on Home; moving orgs between clusters is not supported yet/.test(
        err.message
      )
  );
  assert.equal(w.org.clusterId, 'home');
});

test('an empty org can be pinned to a ready cluster but not to one that is not ready', async () => {
  const w = adminWorld();
  await assert.rejects(
    () => w.svc.updateOrganization('o1', { clusterId: 'ams' }),
    ConflictException
  );
  await assert.rejects(
    () => w.svc.updateOrganization('o1', { clusterId: 'nope' }),
    BadRequestException
  );
  const updated = await w.svc.updateOrganization('o1', { clusterId: 'fra' });
  assert.equal(updated.clusterId, 'fra');
  assert.ok(
    w.locks.every((sql) => sql.endsWith('FROM organizations WHERE id = ?::uuid FOR UPDATE'))
  );
  assert.equal(w.locks.length, 3);
});

test('a new org is created on the default cluster', async () => {
  const w = adminWorld();
  await w.svc.createOrganization({ name: 'New', slug: 'new' });
  assert.equal(w.created[0].clusterId, 'fra');
});

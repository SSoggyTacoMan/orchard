import test from 'node:test';
import assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import { DeploymentsService } from '../src/projects/deployments.service';
import {
  InstanceSettingsService,
  PUBLIC_PORT_CHOICE_ENV,
  PUBLIC_PORT_CLIENT_IP_ENV,
  PUBLIC_PORT_KEEP_ENV,
  PUBLIC_PORT_RANGE_ENV,
  parsePortRange
} from '../src/instance-settings/instance-settings.service';
import { isPortCollision } from '../src/kubernetes/public-endpoint';
import { resolveClusterSetting, type ClusterSettings } from '../src/kubernetes/cluster-settings';
import {
  hostReservedPorts,
  matchPriorPorts,
  orgIdsOnIp,
  pickFreePublicPort,
  takenPublicPorts
} from '../src/projects/public-port-pool';

interface PortRow {
  id: string;
  orgId: string;
  publicEnabled: boolean;
  publicPort: number | null;
  reservedPublicPort: number | null;
  targetPort: number;
  protocol: string;
  preserveClientIp: boolean;
}

interface OrgRow {
  id: string;
  databasePublicIp: string | null;
}

interface Setup {
  settings?: Record<string, string>;
  port?: Partial<PortRow>;
  others?: Partial<PortRow>[];
  orgs?: OrgRow[];
  defaultIp?: string;
  databasePorts?: number[];
  live?: (number | { port: number; protocol: string })[];
  collision?: boolean;
  exposeFails?: boolean;
  listFails?: boolean;
  cluster?: string;
  clusterSettings?: ClusterSettings;
}

const IP = '203.0.113.10';
const OTHER_IP = '198.51.100.5';

function portRow(id: string, partial: Partial<PortRow> = {}): PortRow {
  return {
    id,
    orgId: 'org1',
    publicEnabled: false,
    publicPort: null,
    reservedPublicPort: null,
    targetPort: 8080,
    protocol: 'TCP',
    preserveClientIp: false,
    ...partial
  };
}

function matches(row: PortRow, where: any): boolean {
  if (!where) return true;
  if (where.OR && !where.OR.some((w: any) => matches(row, w))) return false;
  if (where.service) {
    const org = where.service.deployment?.project?.organizationId;
    if (org === undefined) return false;
    if (typeof org === 'string' ? row.orgId !== org : !org.in.includes(row.orgId)) return false;
  }
  if (where.publicEnabled !== undefined && row.publicEnabled !== where.publicEnabled) return false;
  if (where.publicPort?.not === null && row.publicPort === null) return false;
  if (where.reservedPublicPort?.not === null && row.reservedPublicPort === null) return false;
  if (where.id?.not !== undefined && row.id === where.id.not) return false;
  return true;
}

function serialized() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

function harness(setup: Setup = {}) {
  const stored = new Map(Object.entries(setup.settings ?? {}));
  const settings = new InstanceSettingsService({
    instanceSetting: {
      findUnique: async ({ where }: any) =>
        stored.has(where.key) ? { key: where.key, value: stored.get(where.key) } : null,
      upsert: async ({ where, update }: any) => {
        stored.set(where.key, update.value);
      }
    }
  } as any);

  const port = portRow('p1', setup.port);
  const rows = [port, ...(setup.others ?? []).map((o, i) => portRow(`other-${i}`, o))];
  const orgs = setup.orgs ?? [{ id: 'org1', databasePublicIp: IP }];
  const exposed: number[] = [];
  const policies: boolean[] = [];
  const unexposed: number[] = [];
  const statusReads: string[] = [];
  const locks: string[] = [];
  const events: string[] = [];
  const audits: any[] = [];
  const lock = serialized();

  const service = Object.create(DeploymentsService.prototype) as any;
  service.instanceSettings = settings;
  const clusterId = setup.cluster ?? 'home';
  const own = (id: string) => (id === clusterId ? (setup.clusterSettings ?? {}) : {});
  service.clusters = {
    settings: (id: string) => own(id),
    setting: (id: string, key: any) => resolveClusterSetting(id, own(id), key),
    clusterOf: async () => clusterId
  };
  service.access = {
    assertServicePortEditor: async (_d: string, _s: string, portId: string) => {
      const row = rows.find((r) => r.id === portId)!;
      return {
        user: { id: 'u1', email: 'seb@example.com' },
        port: { ...row },
        deployment: {
          id: 'd1',
          name: 'game',
          namespace: 'acme-production',
          projectId: 'proj1',
          project: { organizationId: row.orgId }
        }
      };
    }
  };
  service.prisma = {
    $transaction: (fn: (tx: any) => Promise<unknown>) => lock(() => fn(service.prisma)),
    $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      locks.push(String(values[0]));
      return 0;
    },
    organization: {
      findUnique: async ({ where }: any) => orgs.find((o) => o.id === where.id) ?? null,
      findMany: async ({ where }: any = {}) =>
        orgs
          .filter((o) => where?.databasePublicIp?.not !== null || o.databasePublicIp !== null)
          .map((o) => ({ clusterId: 'home', ...o }))
    },
    database: {
      findMany: async ({ where }: any) =>
        where.publicIp === IP
          ? (setup.databasePorts ?? []).map((publicPort) => ({ publicPort }))
          : [],
      count: async () => 0
    },
    service: { count: async () => 0 },
    servicePort: {
      count: async ({ where }: any) => rows.filter((r) => matches(r, where)).length,
      findMany: async ({ where }: any) => rows.filter((r) => matches(r, where)),
      findUnique: async ({ where }: any) => {
        const row = rows.find((r) => r.id === where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: any) => {
        const hit = rows.filter(
          (r) =>
            r.id === where.id &&
            r.publicEnabled === where.publicEnabled &&
            r.reservedPublicPort === where.reservedPublicPort
        );
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      },
      update: async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id)!;
        Object.assign(row, data);
        events.push(`write:${row.id}:${row.publicPort}`);
        return row;
      }
    }
  };
  service.instanceConfig = { defaultPublicIp: () => setup.defaultIp ?? '' };
  service.audit = {
    log: async (entry: any) => {
      audits.push(entry);
    }
  };
  service.k8sNetwork = {
    listInUsePortsOnIp: async (_ip: string, protocol?: string) => {
      if (setup.listFails) throw new Error('apiserver unreachable');
      return (setup.live ?? [])
        .map((l) => (typeof l === 'number' ? { port: l, protocol: 'TCP' } : l))
        .filter((l) => !protocol || l.protocol === protocol)
        .map((l) => l.port);
    },
    exposeDeploymentPortPublic: async (args: any) => {
      events.push(`expose:${args.publicPort}`);
      if (setup.exposeFails) throw new Error('apiserver said no');
      exposed.push(args.publicPort);
      policies.push(args.preserveClientIp === true);
    },
    unexposeDeploymentPortPublic: async (args: any) => {
      unexposed.push(args.publicPort);
    },
    upsertPublicDeploymentNetworkPolicy: async () => undefined,
    publicDeploymentBaseDomain: async () => 'tcp.example.com',
    publicDeploymentServiceName: (name: string, p: number, protocol: string) =>
      `${name}-public-${p}-${protocol.toLowerCase()}`,
    publicEndpointStatuses: async (_ns: string, names: string[]) => {
      statusReads.push(...names);
      return new Map(
        names.map((n) => [
          n,
          setup.collision
            ? {
                state: 'failed',
                addresses: [],
                reason:
                  'Port 31000 is already in use on the server, so the load balancer cannot listen on it.'
              }
            : { state: 'ready', addresses: [IP], reason: null }
        ])
      );
    }
  };

  const enable = (body: { port?: unknown; preserveClientIp?: boolean } = {}, portId = 'p1') =>
    service.enableServicePortPublic('d1', 's1', portId, 'clerk', undefined, body);
  const disable = () => service.disableServicePortPublic('d1', 's1', 'p1', 'clerk');
  const release = (portId = 'p1') => service.releaseServicePortNumber('d1', 's1', portId, 'clerk');
  return {
    service,
    settings,
    port,
    rows,
    exposed,
    policies,
    unexposed,
    statusReads,
    locks,
    events,
    enable,
    disable,
    release,
    audits,
    stored
  };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(vars)) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      await fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
}

async function rolling<T>(ports: number[], fn: () => Promise<T>): Promise<T> {
  const random = Math.random;
  let i = 0;
  Math.random = () => {
    const port = ports[Math.min(i++, ports.length - 1)];
    return (port - 30000 + 0.5) / (32767 - 30000 + 1);
  };
  try {
    return await fn();
  } finally {
    Math.random = random;
  }
}

const clean = {
  [PUBLIC_PORT_KEEP_ENV]: undefined,
  [PUBLIC_PORT_CHOICE_ENV]: undefined,
  [PUBLIC_PORT_RANGE_ENV]: undefined,
  [PUBLIC_PORT_CLIENT_IP_ENV]: undefined
};

test(
  'with keep on (the default) a port parks its number on disable and gets it back on enable',
  withEnv(clean, async () => {
    const h = harness({ port: { publicEnabled: true, publicPort: 31000 } });
    const off = await h.disable();
    assert.deepEqual(off, { enabled: false, reservedPort: 31000 });
    assert.equal(h.port.publicEnabled, false);
    assert.equal(h.port.publicPort, null);
    assert.equal(h.port.reservedPublicPort, 31000);
    assert.deepEqual(h.unexposed, [31000]);

    const on = await h.enable();
    assert.equal(on.port, 31000);
    assert.equal(on.previousPortTaken, false);
    assert.equal(on.previousPort, undefined);
    assert.equal(h.port.publicPort, 31000);
    assert.equal(h.port.reservedPublicPort, null);
    assert.deepEqual(h.exposed, [31000]);
  })
);

test(
  'with keep off nothing is parked and an existing reservation is neither reused nor protected',
  withEnv(clean, async () => {
    const h = harness({
      settings: { public_port_keep: 'false' },
      port: { publicEnabled: true, publicPort: 31000 }
    });
    const off = await h.disable();
    assert.deepEqual(off, { enabled: false, reservedPort: null });
    assert.equal(h.port.reservedPublicPort, null);
    assert.deepEqual(h.statusReads, []);

    const stale = harness({
      settings: { public_port_keep: 'false' },
      port: { reservedPublicPort: 31000 },
      others: [{ reservedPublicPort: 31001 }]
    });
    const on = await rolling([31001], () => stale.enable());
    assert.equal(on.port, 31001, 'neither its own nor another reservation steers the picker');
    assert.equal(on.previousPortTaken, false);
    assert.equal(stale.port.reservedPublicPort, null);
  })
);

test(
  'a parked number that got taken gives a new port and says so',
  withEnv(clean, async () => {
    const h = harness({ port: { reservedPublicPort: 31000 }, live: [31000] });
    const on = await h.enable();
    assert.notEqual(on.port, 31000);
    assert.ok(on.port >= 30000 && on.port <= 32767);
    assert.equal(on.previousPortTaken, true);
    assert.equal(on.previousPort, 31000);
    assert.equal(h.port.reservedPublicPort, null);

    const byDb = harness({ port: { reservedPublicPort: 31000 }, databasePorts: [31000] });
    assert.equal((await byDb.enable()).previousPortTaken, true);

    const byApp = harness({
      port: { reservedPublicPort: 31000 },
      others: [{ publicEnabled: true, publicPort: 31000 }]
    });
    assert.equal((await byApp.enable()).previousPortTaken, true);
  })
);

test(
  'the random picker skips other ports reservations when keep is on',
  withEnv(clean, async () => {
    const h = harness({ others: [{ reservedPublicPort: 31001 }] });
    const on = await rolling([31001, 31000], () => h.enable());
    assert.equal(on.port, 31000);
  })
);

test(
  'a port that collided on the server is not parked, so turning it off and on moves it',
  withEnv(clean, async () => {
    const h = harness({ port: { publicEnabled: true, publicPort: 31000 }, collision: true });
    const off = await h.disable();
    assert.equal(off.reservedPort, null);
    assert.equal(h.port.reservedPublicPort, null);
    assert.deepEqual(h.statusReads, ['game-public-31000-tcp']);
  })
);

test(
  'choosing a number is refused while the option is off',
  withEnv(clean, async () => {
    const h = harness();
    await assert.rejects(h.enable({ port: 31000 }), (e: any) => {
      assert.equal(e.getStatus(), 400);
      assert.match(e.message, /Choosing a public port number is turned off/);
      return true;
    });
    assert.deepEqual(h.exposed, []);
  })
);

test(
  'a chosen number must be a whole number inside the allowed range',
  withEnv(clean, async () => {
    const settings = { public_port_choice: 'true', public_port_range: '40000-40010' };
    for (const bad of [39999, 40011, 40000.5, 'abc', true, 0]) {
      const h = harness({ settings });
      await assert.rejects(h.enable({ port: bad }), (e: any) => {
        assert.equal(e.getStatus(), 400);
        assert.equal(e.message, 'Pick a port from 40000 to 40010.');
        return true;
      });
    }
    const ok = harness({ settings });
    assert.equal((await ok.enable({ port: 40005 })).port, 40005);
    const asText = harness({ settings });
    assert.equal((await asText.enable({ port: '40006' })).port, 40006);
  })
);

test(
  'a chosen number that is taken is refused without naming who has it',
  withEnv(clean, async () => {
    const settings = { public_port_choice: 'true' };
    const cases: Setup[] = [
      { live: [31000] },
      { databasePorts: [31000] },
      { others: [{ publicEnabled: true, publicPort: 31000 }] },
      { others: [{ reservedPublicPort: 31000 }] }
    ];
    for (const c of cases) {
      const h = harness({ settings, ...c });
      await assert.rejects(h.enable({ port: 31000 }), (e: any) => {
        assert.equal(e.getStatus(), 409);
        assert.match(e.message, /^That port is already in use on this address/);
        return true;
      });
      assert.deepEqual(h.exposed, []);
    }

    const keepOff = harness({
      settings: { ...settings, public_port_keep: 'false' },
      others: [{ reservedPublicPort: 31000 }]
    });
    assert.equal((await keepOff.enable({ port: 31000 })).port, 31000);
  })
);

test(
  'a chosen number wins over the parked one and clears it',
  withEnv(clean, async () => {
    const h = harness({
      settings: { public_port_choice: 'true' },
      port: { reservedPublicPort: 31000 }
    });
    const on = await h.enable({ port: 32000 });
    assert.equal(on.port, 32000);
    assert.equal(on.previousPortTaken, false);
    assert.equal(h.port.reservedPublicPort, null);
  })
);

test(
  'its own reservation does not count against a port choosing that same number',
  withEnv(clean, async () => {
    const h = harness({
      settings: { public_port_choice: 'true' },
      port: { reservedPublicPort: 31000 }
    });
    assert.equal((await h.enable({ port: 31000 })).port, 31000);
  })
);

test(
  'an already public port answers with its number, and refuses a different chosen one',
  withEnv(clean, async () => {
    const h = harness({
      settings: { public_port_choice: 'true' },
      port: { publicEnabled: true, publicPort: 31000 }
    });
    assert.equal((await h.enable()).port, 31000);
    assert.equal((await h.enable({ port: 31000 })).port, 31000);
    await assert.rejects(h.enable({ port: 31001 }), (e: any) => e.getStatus() === 409);
    assert.deepEqual(h.exposed, []);
  })
);

test('port ranges parse as min-max inside 1-65535', () => {
  assert.deepEqual(parsePortRange('30000-32767'), { min: 30000, max: 32767 });
  assert.deepEqual(parsePortRange(' 1 - 65535 '), { min: 1, max: 65535 });
  assert.deepEqual(parsePortRange({ min: 40000, max: 40000 }), { min: 40000, max: 40000 });
  for (const bad of ['', '30000', '0-100', '100-65536', '200-100', 'a-b', '1-2-3', null, 5]) {
    assert.equal(parsePortRange(bad), null, String(bad));
  }
});

test(
  'a bad stored or env range falls back to the default and logs once',
  withEnv(clean, async () => {
    const logged: string[] = [];
    const warn = Logger.prototype.warn;
    Logger.prototype.warn = function (message: unknown) {
      logged.push(String(message));
    };
    try {
      const h = harness({ settings: { public_port_range: '500-100' } });
      const settings = h.service.instanceSettings as InstanceSettingsService;
      for (let i = 0; i < 3; i++) {
        assert.deepEqual(await settings.getPublicPortRange(), { min: 30000, max: 32767 });
      }
      assert.equal(logged.length, 1);
      assert.match(logged[0], /500-100/);

      process.env[PUBLIC_PORT_RANGE_ENV] = 'nonsense';
      const state = await settings.getPublicPortsState();
      assert.deepEqual(state.range.value, { min: 30000, max: 32767 });
      assert.equal(state.range.pinned, true);
      await settings.getPublicPortsState();
      assert.equal(logged.length, 2);
    } finally {
      Logger.prototype.warn = warn;
    }
  })
);

test(
  'env vars pin the options and refuse writes',
  withEnv(
    { ...clean, [PUBLIC_PORT_KEEP_ENV]: 'false', [PUBLIC_PORT_RANGE_ENV]: '20000-20100' },
    async () => {
      const h = harness();
      const settings = h.service.instanceSettings as InstanceSettingsService;
      const state = await settings.getPublicPortsState();
      assert.equal(state.keep.enabled, false);
      assert.equal(state.keep.envOverride, false);
      assert.equal(state.choice.enabled, false);
      assert.deepEqual(state.range.value, { min: 20000, max: 20100 });
      await assert.rejects(settings.setPublicPorts({ keep: true }), /PUBLIC_PORT_KEEP/);
      await assert.rejects(
        settings.setPublicPorts({ range: { min: 1, max: 2 } }),
        /PUBLIC_PORT_RANGE/
      );
      await settings.setPublicPorts({ choice: true });
      assert.equal(h.stored.get('public_port_choice'), 'true');
    }
  )
);

test('only a port-in-use failure counts as a collision', () => {
  assert.equal(
    isPortCollision({
      state: 'failed',
      addresses: [],
      reason: 'Port 1 is already in use on the server, so the load balancer cannot listen on it.'
    }),
    true
  );
  assert.equal(
    isPortCollision({ state: 'failed', addresses: [], reason: 'No address could be assigned.' }),
    false
  );
  assert.equal(isPortCollision({ state: 'ready', addresses: [], reason: null }), false);
  assert.equal(isPortCollision(undefined), false);
});

test(
  'keeping client addresses is refused while the instance does not allow it',
  withEnv(clean, async () => {
    const h = harness();
    await assert.rejects(h.enable({ preserveClientIp: true }), (e: any) => {
      assert.equal(e.getStatus(), 400);
      assert.match(e.message, /Keeping client addresses is turned off/);
      return true;
    });
    assert.deepEqual(h.exposed, []);

    const offHere = harness({ settings: { public_port_client_ip: 'false' } });
    await assert.rejects(offHere.enable({ preserveClientIp: true }));
    await withEnv({ [PUBLIC_PORT_CLIENT_IP_ENV]: 'false' }, async () => {
      const pinned = harness({ settings: { public_port_client_ip: 'true' } });
      await assert.rejects(pinned.enable({ preserveClientIp: true }));
    })();
  })
);

test(
  'once allowed it applies, and the setting survives making the port private',
  withEnv(clean, async () => {
    const h = harness({ settings: { public_port_client_ip: 'true' } });
    const on = await h.enable({ preserveClientIp: true });
    assert.equal(on.preserveClientIp, true);
    assert.equal(h.port.preserveClientIp, true);
    await h.disable();
    assert.equal(h.port.preserveClientIp, true);
    await h.enable();
    assert.deepEqual(h.policies, [true, true]);
  })
);

test(
  'a port that kept client addresses comes back without them once the instance stops allowing it',
  withEnv(clean, async () => {
    const h = harness({ port: { preserveClientIp: true } });
    const on = await h.enable();
    assert.equal(on.preserveClientIp, false);
    assert.equal(h.port.preserveClientIp, false);
    assert.deepEqual(h.policies, [false]);
  })
);

test(
  'turning it off on a public port works even while the instance does not allow it',
  withEnv(clean, async () => {
    const h = harness({
      port: { publicEnabled: true, publicPort: 31000, preserveClientIp: true }
    });
    const res = await h.enable({ preserveClientIp: false });
    assert.equal(res.preserveClientIp, false);
    assert.equal(h.port.preserveClientIp, false);
    assert.deepEqual(h.policies, [false]);
  })
);

test(
  'it is off until a superadmin or the variable turns it on, and the variable wins',
  withEnv(clean, async () => {
    const h = harness();
    assert.equal(await h.settings.isPublicPortClientIpEnabled(), false);
    await h.settings.setPublicPorts({ clientIp: true });
    assert.equal(await h.settings.isPublicPortClientIpEnabled(), true);
    const state = await h.settings.getPublicPortsState();
    assert.equal(state.clientIp.enabled, true);
    await withEnv({ [PUBLIC_PORT_CLIENT_IP_ENV]: 'true' }, async () => {
      const fresh = harness();
      assert.equal(await fresh.settings.isPublicPortClientIpEnabled(), true);
    })();
    await withEnv({ [PUBLIC_PORT_CLIENT_IP_ENV]: 'false' }, async () => {
      assert.equal(await h.settings.isPublicPortClientIpEnabled(), false);
      await assert.rejects(h.settings.setPublicPorts({ clientIp: true }));
    })();
  })
);

const choice = { public_port_choice: 'true' };

test(
  'ports held by an organization on another address never block this one',
  withEnv(clean, async () => {
    const orgs = [
      { id: 'org1', databasePublicIp: IP },
      { id: 'org2', databasePublicIp: OTHER_IP }
    ];
    const others = [
      { orgId: 'org2', publicEnabled: true, publicPort: 31000 },
      { orgId: 'org2', reservedPublicPort: 31001 }
    ];
    for (const n of [31000, 31001]) {
      const h = harness({ settings: choice, orgs, others });
      assert.equal((await h.enable({ port: n })).port, n);
    }
    const picked = harness({ orgs, others });
    assert.equal((await rolling([31001], () => picked.enable())).port, 31001);
  })
);

test(
  'organizations on the same address, including the instance default, share the pool',
  withEnv(clean, async () => {
    const others = [{ orgId: 'org2', reservedPublicPort: 31000 }];
    const layouts: { orgs: OrgRow[]; defaultIp?: string }[] = [
      {
        orgs: [
          { id: 'org1', databasePublicIp: IP },
          { id: 'org2', databasePublicIp: ` ${IP} ` }
        ]
      },
      {
        orgs: [
          { id: 'org1', databasePublicIp: null },
          { id: 'org2', databasePublicIp: '' }
        ],
        defaultIp: IP
      },
      {
        orgs: [
          { id: 'org1', databasePublicIp: null },
          { id: 'org2', databasePublicIp: IP }
        ],
        defaultIp: IP
      }
    ];
    for (const layout of layouts) {
      const h = harness({ settings: choice, others, ...layout });
      await assert.rejects(h.enable({ port: 31000 }), (e: any) => e.getStatus() === 409);
    }
    const apart = harness({
      settings: choice,
      others,
      orgs: [
        { id: 'org1', databasePublicIp: null },
        { id: 'org2', databasePublicIp: OTHER_IP }
      ],
      defaultIp: IP
    });
    assert.equal((await apart.enable({ port: 31000 })).port, 31000);
  })
);

test(
  'a private port that keeps its number uses a slot of the organization limit',
  withEnv({ ...clean, MAX_PUBLIC_PORTS_PER_ORG: '2' }, async () => {
    const others = [{ reservedPublicPort: 31001 }, { reservedPublicPort: 31002 }];
    const h = harness({ others });
    await assert.rejects(h.enable(), (e: any) => {
      assert.equal(e.getStatus(), 400);
      assert.match(e.message, /limit 2\), counting private ports that keep their number/);
      return true;
    });
    assert.deepEqual(h.exposed, []);
    assert.equal(h.port.publicEnabled, false);

    const keepOff = harness({ settings: { public_port_keep: 'false' }, others });
    assert.equal((await keepOff.enable()).enabled, true);

    const own = harness({
      port: { reservedPublicPort: 31000 },
      others: [{ reservedPublicPort: 31001 }]
    });
    assert.equal((await own.enable()).port, 31000, 'its own kept number is not counted twice');

    const elsewhere = harness({ others: [{ orgId: 'org2', reservedPublicPort: 31001 }] });
    await withEnv({ MAX_PUBLIC_PORTS_PER_ORG: '1' }, async () => {
      assert.equal((await elsewhere.enable()).enabled, true);
    })();
  })
);

test(
  'TCP and UDP on the same number do not collide',
  withEnv(clean, async () => {
    const udp = harness({
      settings: choice,
      port: { protocol: 'UDP' },
      others: [{ publicEnabled: true, publicPort: 31000, protocol: 'TCP' }],
      databasePorts: [31000],
      live: [31000]
    });
    assert.equal((await udp.enable({ port: 31000 })).port, 31000);

    const clash = [
      { others: [{ publicEnabled: true, publicPort: 31000, protocol: 'UDP' }] },
      { others: [{ reservedPublicPort: 31000, protocol: 'UDP' }] },
      { live: [{ port: 31000, protocol: 'UDP' }] }
    ];
    for (const c of clash) {
      const h = harness({ settings: choice, port: { protocol: 'UDP' }, ...c });
      await assert.rejects(h.enable({ port: 31000 }), (e: any) => e.getStatus() === 409);
    }
  })
);

test(
  'the number is claimed in the row under a lock on the address before the Service exists',
  withEnv(clean, async () => {
    const h = harness({ settings: choice });
    await h.enable({ port: 31000 });
    assert.deepEqual(h.locks, [`orchard:public-port:${IP}`]);
    assert.deepEqual(h.events.slice(0, 2), ['write:p1:31000', 'expose:31000']);
  })
);

test(
  'two people choosing the same number at once get it once',
  withEnv(clean, async () => {
    const h = harness({ settings: choice, others: [{}] });
    const results = await Promise.allSettled([
      h.enable({ port: 31000 }),
      h.enable({ port: 31000 }, 'other-0')
    ]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.getStatus(), 409);
    assert.equal(h.rows.filter((r) => r.publicPort === 31000).length, 1);
  })
);

test(
  'a failed expose gives the number back and keeps the old reservation',
  withEnv(clean, async () => {
    const h = harness({
      settings: choice,
      port: { reservedPublicPort: 31000, preserveClientIp: false },
      exposeFails: true
    });
    await assert.rejects(h.enable({ port: 32000 }), /apiserver said no/);
    assert.equal(h.port.publicEnabled, false);
    assert.equal(h.port.publicPort, null);
    assert.equal(h.port.reservedPublicPort, 31000);
  })
);

test(
  'ports the server itself uses cannot be chosen, even inside a wide range',
  withEnv({ ...clean, PUBLIC_HTTP_PORT: '8080', PUBLIC_HTTPS_PORT: undefined }, async () => {
    const settings = { ...choice, public_port_range: '1-65535' };
    for (const n of [22, 53, 80, 443, 2379, 6443, 8472, 10250, 51820, 8080]) {
      const h = harness({ settings });
      await assert.rejects(h.enable({ port: n }), (e: any) => {
        assert.equal(e.getStatus(), 400);
        assert.equal(
          e.message,
          `Port ${n} belongs to the server itself, so apps can't use it. Pick another.`
        );
        return true;
      });
      assert.deepEqual(h.exposed, []);
    }
    const ok = harness({ settings });
    assert.equal((await ok.enable({ port: 8081 })).port, 8081);
  })
);

test(
  'the random picker skips a server port inside its range',
  withEnv({ ...clean, PUBLIC_HTTPS_PORT: '30443' }, async () => {
    assert.ok(hostReservedPorts([undefined, '30443']).has(30443));
    const h = harness();
    assert.equal((await rolling([30443, 30444], () => h.enable())).port, 30444);
  })
);

test(
  "a member reserves its own server ports, not the home cluster's",
  withEnv({ ...clean, PUBLIC_HTTP_PORT: '8080', PUBLIC_HTTPS_PORT: '30443' }, async () => {
    const settings = { ...choice, public_port_range: '1-65535' };
    const member = (n: number) =>
      harness({ settings, cluster: 'fra', clusterSettings: { publicHttpsPort: 30444 } }).enable({
        port: n
      });
    assert.equal((await member(8080)).port, 8080);
    assert.equal((await member(30443)).port, 30443);
    for (const n of [80, 443, 30444]) {
      await assert.rejects(member(n), /belongs to the server itself/);
    }
  })
);

test('the picker falls back to a scan once random tries keep landing on taken ports', () => {
  const taken = new Set<number>();
  for (let p = 30000; p <= 32767; p++) if (p !== 32000) taken.add(p);
  assert.equal(pickFreePublicPort(taken, []), 32000);
  taken.add(32000);
  assert.throws(() => pickFreePublicPort(taken, []), /Every public port on this address is in use/);
});

test('each prior port hands its state to at most one new port, by name first', () => {
  const prior = [
    { name: 'a', port: 8080, protocol: 'TCP', tag: 'A' },
    { name: 'c', port: 7000, protocol: 'TCP', tag: 'C' }
  ];
  const tags = (next: { name?: string; servicePort: number; protocol: string }[]) =>
    matchPriorPorts(prior, next).map((p) => p?.tag ?? null);

  assert.deepEqual(
    tags([
      { name: 'a', servicePort: 9000, protocol: 'TCP' },
      { name: 'b', servicePort: 8080, protocol: 'TCP' }
    ]),
    ['A', null]
  );
  assert.deepEqual(
    tags([
      { name: 'b', servicePort: 8080, protocol: 'TCP' },
      { name: 'a', servicePort: 9000, protocol: 'TCP' }
    ]),
    [null, 'A'],
    'a later name match beats an earlier number match'
  );
  assert.deepEqual(
    tags([
      { name: 'x', servicePort: 8080, protocol: 'TCP' },
      { name: 'y', servicePort: 8080, protocol: 'TCP' }
    ]),
    ['A', null]
  );
  assert.deepEqual(tags([{ name: 'a', servicePort: 8080, protocol: 'UDP' }]), [null]);
  assert.deepEqual(tags([{ servicePort: 7000, protocol: 'tcp' }]), ['C']);
});

test(
  'rewriting ports copies a kept or public number onto one port only',
  withEnv(clean, async () => {
    const created: any[] = [];
    const unexposed: number[] = [];
    const reexposed: { publicPort: number; targetPort: number }[] = [];
    const prior = [
      {
        name: 'a',
        port: 8080,
        targetPort: 8080,
        protocol: 'TCP',
        nodePort: null,
        publicEnabled: false,
        publicPort: null,
        reservedPublicPort: 31000,
        preserveClientIp: true
      },
      {
        name: 'web',
        port: 80,
        targetPort: 3000,
        protocol: 'TCP',
        nodePort: null,
        publicEnabled: true,
        publicPort: 31500,
        reservedPublicPort: null,
        preserveClientIp: false
      },
      {
        name: 'api',
        port: 81,
        targetPort: 4000,
        protocol: 'TCP',
        nodePort: null,
        publicEnabled: true,
        publicPort: 31600,
        reservedPublicPort: null,
        preserveClientIp: false
      },
      {
        name: 'old',
        port: 82,
        targetPort: 5000,
        protocol: 'TCP',
        nodePort: null,
        publicEnabled: true,
        publicPort: 31700,
        reservedPublicPort: null,
        preserveClientIp: false
      }
    ];
    const next = [
      { name: 'a', servicePort: 9000, containerPort: 9000, protocol: 'TCP' },
      { name: 'b', servicePort: 8080, containerPort: 8080, protocol: 'TCP' },
      { name: 'web', servicePort: 8000, containerPort: 3000, protocol: 'TCP' },
      { name: 'web2', servicePort: 80, containerPort: 3000, protocol: 'TCP' },
      { name: 'api', servicePort: 81, containerPort: 4001, protocol: 'TCP' }
    ];
    const service = Object.create(DeploymentsService.prototype) as any;
    service.clusters = {
      settings: () => ({}),
      setting: () => undefined,
      clusterOf: async () => 'home'
    };
    const record = {
      id: 's1',
      name: 'game',
      type: 'internal',
      port: 8080,
      targetPort: 8080,
      protocol: 'TCP',
      nodePort: null,
      externalIp: null,
      ports: prior,
      deployment: {
        id: 'd1',
        name: 'game',
        namespace: 'acme-production',
        project: { id: 'proj1', organizationId: 'org1' }
      }
    };
    service.usersService = { findOrCreateByClerkId: async () => ({ id: 'u1' }) };
    service.authz = { requireProjectEdit: async () => undefined };
    service.instanceConfig = { defaultPublicIp: () => '' };
    service.syncIngressesForService = async () => undefined;
    service.syncPublicDeploymentNetworkPolicy = async () => undefined;
    service.reapplyEnvForResource = async () => undefined;
    service.addInternalUrlsToDeployment = async (r: unknown) => r;
    service.prisma = {
      $transaction: (fn: (tx: any) => Promise<unknown>) => fn(service.prisma),
      organization: { findUnique: async () => ({ databasePublicIp: IP }) },
      deployment: { findUnique: async () => ({ id: 'd1' }) },
      service: {
        findFirst: async () => record,
        update: async () => record
      },
      servicePort: {
        deleteMany: async () => ({ count: prior.length }),
        createMany: async ({ data }: any) => {
          created.push(...data);
          return { count: data.length };
        }
      }
    };
    service.k8sNetwork = {
      updateServicePorts: async () => ({ type: 'ClusterIP', externalIp: null, ports: next }),
      unexposeDeploymentPortPublic: async (args: any) => {
        unexposed.push(args.publicPort);
      },
      exposeDeploymentPortPublic: async (args: any) => {
        reexposed.push({ publicPort: args.publicPort, targetPort: args.targetPort });
      }
    };

    await service.updateServiceConfiguration(
      'd1',
      's1',
      { ports: next.map((p) => ({ ...p })) },
      'clerk'
    );

    assert.deepEqual(
      created.map((c) => [
        c.name,
        c.publicEnabled,
        c.publicPort,
        c.reservedPublicPort,
        c.preserveClientIp
      ]),
      [
        ['a', false, null, 31000, true],
        ['b', false, null, null, false],
        ['web', true, 31500, null, false],
        ['web2', false, null, null, false],
        ['api', true, 31600, null, false]
      ]
    );
    assert.deepEqual(unexposed, [31700], 'a renumbered named port stays public');
    assert.deepEqual(reexposed, [{ publicPort: 31600, targetPort: 4001 }]);
  })
);

test('taken ports for a database ignore UDP and other addresses', async () => {
  const db = {
    organization: {
      findMany: async () => [
        { id: 'org1', databasePublicIp: IP },
        { id: 'org2', databasePublicIp: OTHER_IP }
      ]
    },
    database: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.id, { not: 'db1' });
        return where.publicIp === IP ? [{ publicPort: 31005 }] : [];
      }
    },
    servicePort: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.service.deployment.project.organizationId, { in: ['org1'] });
        return [
          { publicEnabled: true, publicPort: 31001, reservedPublicPort: null, protocol: 'TCP' },
          { publicEnabled: true, publicPort: 31002, reservedPublicPort: null, protocol: 'UDP' },
          { publicEnabled: false, publicPort: null, reservedPublicPort: 31003, protocol: 'TCP' }
        ];
      }
    }
  } as any;
  const taken = await takenPublicPorts(db, {
    ip: IP,
    defaultIp: '',
    protocol: 'TCP',
    reservations: true,
    live: [31009],
    exceptDatabaseId: 'db1'
  });
  assert.deepEqual([...taken].sort(), [31001, 31003, 31005, 31009]);
  const noKeep = await takenPublicPorts(db, {
    ip: IP,
    defaultIp: '',
    protocol: 'TCP',
    reservations: false,
    live: [],
    exceptDatabaseId: 'db1'
  });
  assert.deepEqual([...noKeep].sort(), [31001, 31005]);
});

test('organizations resolve to the address they publish on', async () => {
  const db = {
    organization: {
      findMany: async () => [
        { id: 'a', databasePublicIp: null },
        { id: 'b', databasePublicIp: '  ' },
        { id: 'c', databasePublicIp: IP },
        { id: 'd', databasePublicIp: OTHER_IP },
        { id: 'e', databasePublicIp: '2001:db8:0:0::1' }
      ]
    }
  } as any;
  assert.deepEqual(await orgIdsOnIp(db, IP, IP), ['a', 'b', 'c']);
  assert.deepEqual(await orgIdsOnIp(db, IP, OTHER_IP), ['c']);
  assert.deepEqual(await orgIdsOnIp(db, OTHER_IP, ''), ['d']);
  assert.deepEqual(await orgIdsOnIp(db, '2001:db8::1', ''), ['e']);
});

test(
  'releasing a kept number clears it, frees the slot and the number, and is audited',
  withEnv(
    { ...clean, MAX_PUBLIC_PORTS_PER_ORG: '1', [PUBLIC_PORT_CHOICE_ENV]: 'true' },
    async () => {
      const h = harness({ port: { reservedPublicPort: 31000 }, others: [{}] });
      await assert.rejects(h.enable({ port: 31000 }, 'other-0'), (e: any) => e.getStatus() === 400);

      const res = await h.release();
      assert.deepEqual(res, { reservedPort: null, releasedPort: 31000 });
      assert.equal(h.port.reservedPublicPort, null);
      assert.equal(h.port.publicEnabled, false);
      assert.equal(h.audits.length, 1);
      assert.equal(h.audits[0].action, 'service.port.number_released');
      assert.equal(h.audits[0].targetId, 'p1');
      assert.deepEqual(h.audits[0].metadata, { releasedPort: 31000, protocol: 'TCP' });

      assert.equal((await h.enable({ port: 31000 }, 'other-0')).port, 31000);
    }
  )
);

test(
  'a released port gets a fresh number when it is public again',
  withEnv(clean, async () => {
    const h = harness({ port: { reservedPublicPort: 31000 } });
    await h.release();
    const on = await rolling([31001], () => h.enable());
    assert.equal(on.port, 31001);
    assert.equal(on.previousPortTaken, false);
  })
);

test(
  'releasing when nothing is kept succeeds and changes nothing',
  withEnv(clean, async () => {
    const h = harness();
    assert.deepEqual(await h.release(), { reservedPort: null, releasedPort: null });
    assert.deepEqual(await h.release(), { reservedPort: null, releasedPort: null });
    assert.deepEqual(h.audits, []);
    assert.deepEqual(h.events, []);
  })
);

test(
  'a public port cannot give up its number',
  withEnv(clean, async () => {
    const h = harness({ port: { publicEnabled: true, publicPort: 31000 } });
    await assert.rejects(h.release(), (e: any) => {
      assert.equal(e.getStatus(), 409);
      assert.equal(
        e.message,
        'This port is public on 31000. Make it private before giving up its number.'
      );
      return true;
    });
    assert.equal(h.port.publicEnabled, true);
    assert.equal(h.port.publicPort, 31000);
    assert.deepEqual(h.audits, []);
  })
);

test(
  'a port made public while releasing keeps its number and the release is refused',
  withEnv(clean, async () => {
    const h = harness({ port: { reservedPublicPort: 31000 } });
    const updateMany = h.service.prisma.servicePort.updateMany;
    h.service.prisma.servicePort.updateMany = async (args: any) => {
      Object.assign(h.port, { publicEnabled: true, publicPort: 31000, reservedPublicPort: null });
      return updateMany(args);
    };
    await assert.rejects(h.release(), (e: any) => e.getStatus() === 409);
    assert.equal(h.port.publicPort, 31000);
    assert.deepEqual(h.audits, []);
  })
);

test(
  'a port that parked a different number meanwhile releases that one',
  withEnv(clean, async () => {
    const h = harness({ port: { reservedPublicPort: 31000 } });
    const updateMany = h.service.prisma.servicePort.updateMany;
    let first = true;
    h.service.prisma.servicePort.updateMany = async (args: any) => {
      if (first) {
        first = false;
        h.port.reservedPublicPort = 31500;
      }
      return updateMany(args);
    };
    assert.deepEqual(await h.release(), { reservedPort: null, releasedPort: 31500 });
    assert.equal(h.port.reservedPublicPort, null);
  })
);

test(
  'no number is handed out while the cluster cannot be read',
  withEnv(clean, async () => {
    for (const body of [{}, { port: 31000 }]) {
      const h = harness({
        settings: { public_port_choice: 'true' },
        port: { reservedPublicPort: 31000 },
        listFails: true
      });
      await assert.rejects(h.enable(body), (e: any) => {
        assert.equal(e.getStatus(), 503);
        assert.match(e.message, /Try again/);
        return true;
      });
      assert.deepEqual(h.events, []);
      assert.deepEqual(h.locks, []);
      assert.equal(h.port.publicEnabled, false);
      assert.equal(h.port.reservedPublicPort, 31000);
    }
  })
);

test('organizations without their own address resolve to their own cluster default', async () => {
  const db = {
    organization: {
      findMany: async () => [
        { id: 'h', databasePublicIp: null, clusterId: 'home' },
        { id: 'f', databasePublicIp: null, clusterId: 'fra' },
        { id: 'o', databasePublicIp: IP, clusterId: 'fra' }
      ]
    }
  } as any;
  const byCluster = (clusterId: string) => (clusterId === 'fra' ? OTHER_IP : IP);
  assert.deepEqual(await orgIdsOnIp(db, IP, byCluster), ['h', 'o']);
  assert.deepEqual(await orgIdsOnIp(db, OTHER_IP, byCluster), ['f']);
});

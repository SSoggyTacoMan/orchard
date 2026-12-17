import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabasesService } from '../src/projects/databases.service';
import { fakeClusterRegistry } from './support/cnpg-cluster-registry';

const database = {
  id: 'db1',
  mode: 'cnpg',
  namespace: 'ns',
  clusterName: 'pg-a',
  dbUser: 'app',
  dbName: 'a',
  dbPassword: 'sealed',
  host: 'pg-a-rw.ns.svc.cluster.local',
  port: 5432,
  projectId: 'p1',
  environmentId: 'e1',
  publicEnabled: false,
  publicIp: null as string | null,
  publicPort: null as number | null,
  project: { organizationId: 'o1' }
};

function service(
  hostname: string,
  opts: {
    tlsFails?: boolean;
    row?: Partial<typeof database>;
    cluster?: string;
    clusterIp?: string;
  } = {}
) {
  const row = { ...database, ...opts.row };
  const svc = Object.create(DatabasesService.prototype) as any;
  Object.assign(svc, {
    access: { assertDatabaseEditor: async () => ({ database: row }) },
    prisma: {
      $transaction: (fn: (tx: any) => Promise<unknown>) => fn(svc.prisma),
      $executeRaw: async () => 0,
      organization: {
        findUnique: async () => ({ databasePublicIp: null }),
        findMany: async () => [{ id: 'o1', databasePublicIp: null }]
      },
      service: { count: async () => 0 },
      servicePort: { count: async () => 0, findMany: async () => [] },
      database: {
        count: async () => 0,
        findUnique: async () => row,
        findMany: async () => [],
        update: async ({ data }: any) => Object.assign(row, data)
      }
    },
    instanceConfig: { defaultPublicIp: () => '203.0.113.7' },
    registry: fakeClusterRegistry({
      namespaces: opts.cluster ? { ns: opts.cluster } : {},
      settings: opts.cluster ? { [opts.cluster]: { publicExposureIp: opts.clusterIp } } : {}
    }),
    crypto: { open: () => 'pw' },
    k8sNetwork: {
      listInUsePortsOnIp: async () => [],
      exposeCnpgClusterPublic: async () => undefined,
      upsertPublicDatabaseNetworkPolicy: async () => undefined
    },
    k8sCnpg: {
      publicTlsAvailable: async () => Boolean(hostname) && !opts.cluster,
      publicTlsHostname: () => hostname,
      legacyPublicTlsHostname: () => hostname,
      syncPublicTlsSecret: async () => {
        if (opts.tlsFails) throw new Error('no wildcard');
      },
      patchCnpgClusterTls: async () => undefined
    }
  });
  return svc;
}

const random = Math.random;
test.before(() => {
  Math.random = () => (31881 - 30000 + 0.5) / (32767 - 30000 + 1);
});
test.after(() => {
  Math.random = random;
});

test('with no TLS hostname the address is the public IP, with a mode that connects', async () => {
  const svc = service('');
  const result = await svc.enableDatabasePublic('db1', 'clerk');
  assert.equal(result.host, '203.0.113.7');
  assert.match(result.connectionString, /@203\.0\.113\.7:31881\/a\?sslmode=require$/);

  const creds = await svc.databaseConnection('db1');
  assert.match(creds.publicConnectionString, /@203\.0\.113\.7:31881\/a\?sslmode=require$/);
});

test('with a wildcard certificate wired in, clients can verify the hostname', async () => {
  const svc = service('ns-pg-a.db.example.com');
  const result = await svc.enableDatabasePublic('db1', 'clerk');
  assert.equal(result.host, 'ns-pg-a.db.example.com');
  assert.match(result.connectionString, /@ns-pg-a\.db\.example\.com:31881\/a\?sslmode=verify-full/);
});

test('when the certificate could not be wired in, it does not promise verification', async () => {
  const svc = service('ns-pg-a.db.example.com', { tlsFails: true });
  const result = await svc.enableDatabasePublic('db1', 'clerk');
  assert.equal(result.host, '203.0.113.7');
  assert.match(result.connectionString, /\?sslmode=require$/);
});

test('turning it on twice gives the same answer', async () => {
  const svc = service('', {
    row: { publicEnabled: true, publicIp: '203.0.113.7', publicPort: 31881 }
  });
  const result = await svc.enableDatabasePublic('db1', 'clerk');
  assert.match(result.connectionString, /@203\.0\.113\.7:31881\/a\?sslmode=require$/);
});

test('a database claims its number in the row first and gives it back if the Service fails', async () => {
  const svc = service('');
  const row = (await svc.access.assertDatabaseEditor()).database;
  const order: string[] = [];
  svc.prisma.$executeRaw = async (_s: TemplateStringsArray, key: string) => {
    order.push(`lock:${key}`);
    return 0;
  };
  svc.prisma.database.update = async ({ data }: any) => {
    order.push(`write:${data.publicPort}`);
    return Object.assign(row, data);
  };
  svc.k8sNetwork.exposeCnpgClusterPublic = async () => {
    order.push('expose');
    throw new Error('apiserver said no');
  };
  await assert.rejects(svc.enableDatabasePublic('db1', 'clerk'), /apiserver said no/);
  assert.deepEqual(order, [
    'lock:orchard:public-port:203.0.113.7',
    'write:31881',
    'expose',
    'write:null'
  ]);
  assert.equal(row.publicIp, null);
  assert.equal(row.publicPort, null);
  assert.equal(row.publicEnabled, false);
});

test('a database on a member cluster is exposed on that cluster address, never the home default', async () => {
  const svc = service('ns-pg-a.db.example.com', { cluster: 'fra', clusterIp: '198.51.100.9' });
  const result = await svc.enableDatabasePublic('db1', 'clerk');
  assert.equal(result.ip, '198.51.100.9');
  assert.equal(result.host, '198.51.100.9');
  assert.match(result.connectionString, /@198\.51\.100\.9:\d+\/a\?sslmode=require$/);
});

test('a member cluster without a public address refuses and names the setting', async () => {
  const svc = service('', { cluster: 'fra' });
  await assert.rejects(svc.enableDatabasePublic('db1', 'clerk'), /cluster fra.*publicExposureIp/);
});

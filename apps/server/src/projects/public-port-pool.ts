import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { canonicalIp } from '../kubernetes/public-ip-policy';
import { publicPortProtocol } from '../kubernetes/port-utils';

export const RANDOM_PUBLIC_PORT_MIN = 30000;
export const RANDOM_PUBLIC_PORT_MAX = 32767;

export const HOST_RESERVED_PORTS: readonly number[] = [
  22, 53, 80, 443, 2379, 2380, 4240, 4244, 6443, 6444, 7946, 8472, 9100, 9345, 10249, 10250, 10255,
  10256, 10257, 10259, 50000, 50001, 51820, 51821
];

export type ServerPorts = readonly (string | undefined)[];

export function clusterServerPorts(
  registry: {
    setting(clusterId: string, key: 'publicHttpPort' | 'publicHttpsPort'): string | undefined;
  },
  clusterId: string
): ServerPorts {
  return [
    registry.setting(clusterId, 'publicHttpPort'),
    registry.setting(clusterId, 'publicHttpsPort')
  ];
}

export function hostReservedPorts(serverPorts: ServerPorts): Set<number> {
  const out = new Set(HOST_RESERVED_PORTS);
  for (const raw of serverPorts) {
    const n = Number((raw ?? '').trim());
    if ((raw ?? '').trim() && Number.isInteger(n) && n >= 1 && n <= 65535) out.add(n);
  }
  return out;
}

export function assertNotHostReservedPort(port: number, serverPorts: ServerPorts) {
  if (hostReservedPorts(serverPorts).has(port)) {
    throw new BadRequestException(
      `Port ${port} belongs to the server itself, so apps can't use it. Pick another.`
    );
  }
}

const logger = new Logger('PublicPortPool');

export async function readHeldPorts(ip: string, read: () => Promise<number[]>): Promise<number[]> {
  try {
    return await read();
  } catch (e: any) {
    logger.warn(`Couldn't list the ports held on ${ip} and on node ports: ${e?.message ?? e}`);
    throw new ServiceUnavailableException(
      "Couldn't check which port numbers are free. Try again in a moment."
    );
  }
}

export function publicPortLockKey(ip: string): string {
  return `orchard:public-port:${canonicalIp(ip) ?? ip.trim()}`;
}

interface Transactional {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
}

export async function withPublicPortLock<T>(
  prisma: Transactional,
  ip: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const key = publicPortLockKey(ip);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    return fn(tx);
  });
}

type PoolDb = Pick<Prisma.TransactionClient, 'organization' | 'servicePort' | 'database'>;

function effectiveIp(raw: string | null | undefined, fallback: string): string {
  const own = (raw ?? '').trim();
  if (!own) return fallback;
  return canonicalIp(own) ?? own;
}

export type DefaultIp = string | ((clusterId: string) => string);

function canonicalDefault(defaultIp: DefaultIp, clusterId: string): string {
  const raw = typeof defaultIp === 'function' ? defaultIp(clusterId) : defaultIp;
  return canonicalIp(raw) ?? (raw ?? '').trim();
}

export async function orgIdsOnIp(db: PoolDb, ip: string, defaultIp: DefaultIp): Promise<string[]> {
  const target = canonicalIp(ip) ?? ip.trim();
  if (!target) return [];
  const perCluster = typeof defaultIp === 'function';
  const orgs = await db.organization.findMany({
    where:
      perCluster || target === canonicalDefault(defaultIp, '')
        ? undefined
        : { databasePublicIp: { not: null } },
    select: { id: true, databasePublicIp: true, clusterId: true }
  });
  return orgs
    .filter(
      (o) => effectiveIp(o.databasePublicIp, canonicalDefault(defaultIp, o.clusterId)) === target
    )
    .map((o) => o.id);
}

export async function takenPublicPorts(
  db: PoolDb,
  opts: {
    ip: string;
    defaultIp: DefaultIp;
    protocol: string;
    reservations: boolean;
    live: number[];
    exceptPortId?: string;
    exceptDatabaseId?: string;
  }
): Promise<Set<number>> {
  const protocol = publicPortProtocol(opts.protocol);
  const taken = new Set<number>(opts.live);

  if (protocol === 'TCP') {
    const databases = await db.database.findMany({
      where: {
        publicIp: opts.ip,
        publicPort: { not: null },
        ...(opts.exceptDatabaseId ? { id: { not: opts.exceptDatabaseId } } : {})
      },
      select: { publicPort: true }
    });
    for (const r of databases) if (typeof r.publicPort === 'number') taken.add(r.publicPort);
  }

  const orgIds = await orgIdsOnIp(db, opts.ip, opts.defaultIp);
  if (orgIds.length === 0) return taken;

  const held: Prisma.ServicePortWhereInput[] = [{ publicEnabled: true, publicPort: { not: null } }];
  if (opts.reservations) held.push({ reservedPublicPort: { not: null } });
  const rows = await db.servicePort.findMany({
    where: {
      OR: held,
      service: { deployment: { project: { organizationId: { in: orgIds } } } },
      ...(opts.exceptPortId ? { id: { not: opts.exceptPortId } } : {})
    },
    select: { publicEnabled: true, publicPort: true, reservedPublicPort: true, protocol: true }
  });
  for (const r of rows) {
    if (publicPortProtocol(r.protocol) !== protocol) continue;
    if (r.publicEnabled && typeof r.publicPort === 'number') taken.add(r.publicPort);
    if (opts.reservations && typeof r.reservedPublicPort === 'number') {
      taken.add(r.reservedPublicPort);
    }
  }
  return taken;
}

export function pickFreePublicPort(taken: ReadonlySet<number>, serverPorts: ServerPorts): number {
  const reserved = hostReservedPorts(serverPorts);
  const free = (port: number) => !taken.has(port) && !reserved.has(port);
  const span = RANDOM_PUBLIC_PORT_MAX - RANDOM_PUBLIC_PORT_MIN + 1;
  for (let i = 0; i < 200; i++) {
    const port = Math.floor(Math.random() * span) + RANDOM_PUBLIC_PORT_MIN;
    if (free(port)) return port;
  }
  for (let port = RANDOM_PUBLIC_PORT_MIN; port <= RANDOM_PUBLIC_PORT_MAX; port++) {
    if (free(port)) return port;
  }
  throw new BadRequestException('Every public port on this address is in use.');
}

export interface PriorPort {
  name: string | null;
  port: number;
  protocol: string;
}

export function matchPriorPorts<P extends PriorPort>(
  prior: readonly P[],
  next: readonly { name?: string | null; servicePort: number; protocol: string }[]
): (P | null)[] {
  const claimed = new Set<number>();
  const out: (P | null)[] = next.map(() => null);
  const claim = (i: number, test: (p: P) => boolean) => {
    const j = prior.findIndex((p, k) => !claimed.has(k) && test(p));
    if (j < 0) return;
    claimed.add(j);
    out[i] = prior[j];
  };
  next.forEach((n, i) => {
    if (!n.name) return;
    claim(
      i,
      (p) => p.name === n.name && publicPortProtocol(p.protocol) === publicPortProtocol(n.protocol)
    );
  });
  next.forEach((n, i) => {
    if (out[i]) return;
    claim(
      i,
      (p) =>
        p.port === n.servicePort &&
        publicPortProtocol(p.protocol) === publicPortProtocol(n.protocol)
    );
  });
  return out;
}

import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { HOME_CLUSTER } from '../kubernetes/cluster-registry.service';

export function shardName(clusterId: string, name: string): string {
  return clusterId === HOME_CLUSTER ? name : `${clusterId}/${name}`;
}

export function shardLease(clusterId: string, name: string): string {
  return clusterId === HOME_CLUSTER
    ? `orchard-mirror-${name}`
    : `orchard-mirror-${clusterId}-${name}`;
}

export function clusterOfShard(shard: string): string {
  const at = shard.indexOf('/');
  return at > 0 ? shard.slice(0, at) : HOME_CLUSTER;
}

export function shardClusterSql(shard: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN strpos(${shard}, '/') > 0 THEN split_part(${shard}, '/', 1) ELSE ${HOME_CLUSTER}::varchar END)`;
}

export function namespaceClusterSql(namespace: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE((SELECT e."cluster_id" FROM "environments" AS e WHERE e."namespace" = ${namespace}), ${HOME_CLUSTER}::varchar)`;
}

export class ClusterScope {
  constructor(private readonly placed: Map<string, string> = new Map()) {}

  static async load(prisma: PrismaService): Promise<ClusterScope> {
    const rows = await prisma.environment.findMany({
      where: { clusterId: { not: HOME_CLUSTER } },
      select: { namespace: true, clusterId: true }
    });
    const placed = new Map<string, string>();
    for (const row of rows ?? []) {
      if (row?.namespace && row.clusterId && row.clusterId !== HOME_CLUSTER) {
        placed.set(row.namespace, row.clusterId);
      }
    }
    return new ClusterScope(placed);
  }

  clusterOf(namespace: string | null | undefined): string {
    return (namespace && this.placed.get(namespace)) || HOME_CLUSTER;
  }

  owns(clusterId: string, namespace: string | null | undefined): boolean {
    return this.clusterOf(namespace) === clusterId;
  }
}

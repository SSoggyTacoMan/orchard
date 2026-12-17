import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Cluster, Prisma } from '@prisma/client';
import { HOME_CLUSTER, type ClusterRegistryService } from '../kubernetes/cluster-registry.service';

type ClusterReader = {
  cluster: {
    findFirst(args: {
      where: { isDefault: true };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
};

export async function defaultClusterIdFrom(db: ClusterReader): Promise<string> {
  const row = await db.cluster.findFirst({ where: { isDefault: true }, select: { id: true } });
  return row?.id ?? HOME_CLUSTER;
}

export function clusterUsable(registry: ClusterRegistryService, clusterId: string): boolean {
  if (!registry.kc(clusterId)) return false;
  if (clusterId === HOME_CLUSTER) return true;
  return registry.status(clusterId) === 'ready';
}

export function assertClusterUsable(registry: ClusterRegistryService, clusterId: string): void {
  if (clusterUsable(registry, clusterId)) return;
  const name = registry.name(clusterId);
  throw new ServiceUnavailableException({
    error: 'Cluster unavailable',
    message:
      clusterId === HOME_CLUSTER
        ? "Orchard can't reach its cluster right now, so nothing new can be created. Try again shortly."
        : `This organization runs on the ${name} cluster, which isn't available right now. Nothing was created; try again once it's back.`
  });
}

export async function placeNamespaceForOrg(
  registry: ClusterRegistryService,
  organizationId: string
): Promise<string> {
  const clusterId = await registry.clusterForOrg(organizationId);
  assertClusterUsable(registry, clusterId);
  return clusterId;
}

export function isPlaceableRow(
  row: Pick<Cluster, 'id' | 'status'>,
  homeConnected: boolean
): boolean {
  if (row.id === HOME_CLUSTER) return homeConnected && row.status !== 'disabled';
  return row.status === 'ready';
}

export function placeabilityError(row: Pick<Cluster, 'name' | 'status' | 'statusMessage'>): string {
  if (row.status === 'disabled') return `${row.name} is disabled.`;
  if (row.status === 'mismatch') return `${row.name} has credentials for a different cluster.`;
  if (row.status === 'unreachable') return `Orchard can't reach ${row.name} right now.`;
  return row.statusMessage
    ? `${row.name} isn't ready: ${row.statusMessage}`
    : `${row.name} isn't ready yet.`;
}

type RawQuery = Pick<Prisma.TransactionClient, '$queryRaw'>;

export async function lockOrgCluster(tx: RawQuery, organizationId: string): Promise<string> {
  const rows = await tx.$queryRaw<
    { cluster_id: string }[]
  >`SELECT cluster_id FROM organizations WHERE id = ${organizationId}::uuid FOR SHARE`;
  if (!rows.length) throw new NotFoundException('Organization not found');
  return rows[0].cluster_id;
}

export async function assertOrgStillOn(
  tx: RawQuery,
  organizationId: string,
  clusterId: string
): Promise<void> {
  if ((await lockOrgCluster(tx, organizationId)) === clusterId) return;
  throw new ConflictException(
    'This organization was moved to another cluster while this was being created. Nothing was created; try again.'
  );
}

export async function lockOrgForMove(tx: RawQuery, organizationId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

export function assertNamespaceCluster(actual: string | undefined, expected: string): void {
  if (actual === expected) return;
  throw new ConflictException(
    "The namespace landed on a different cluster than this organization's. Nothing was created; try again."
  );
}

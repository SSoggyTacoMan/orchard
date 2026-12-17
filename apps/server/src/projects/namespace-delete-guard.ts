import { ServiceUnavailableException } from '@nestjs/common';
import { HOME_CLUSTER, type ClusterRegistryService } from '../kubernetes/cluster-registry.service';

export function clusterReachable(registry: ClusterRegistryService, clusterId: string): boolean {
  if (!registry.kc(clusterId)) return false;
  return clusterId === HOME_CLUSTER || registry.status(clusterId) === 'ready';
}

export function assertClustersReachableForDelete(
  registry: ClusterRegistryService,
  clusterIds: Iterable<string>,
  thing: string
): void {
  for (const clusterId of new Set(clusterIds)) {
    if (clusterReachable(registry, clusterId)) continue;
    throw new ServiceUnavailableException({
      error: 'Cluster unavailable',
      message: `${registry.name(clusterId)} is unreachable, so ${thing} can't be deleted until it's back.`
    });
  }
}

export async function namespaceClusters(
  registry: ClusterRegistryService,
  namespaces: Iterable<string>,
  environments: { namespace: string; clusterId: string }[]
): Promise<string[]> {
  const placed = new Map(environments.map((env) => [env.namespace, env.clusterId]));
  const out: string[] = [];
  for (const namespace of new Set(namespaces)) {
    out.push(placed.get(namespace) ?? (await registry.clusterOf(namespace)));
  }
  return out;
}

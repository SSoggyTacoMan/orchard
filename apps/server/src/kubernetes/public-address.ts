import { ClusterRegistryService, HOME_CLUSTER } from './cluster-registry.service';

export function clusterPublicIp(
  registry: ClusterRegistryService,
  clusterId: string,
  homeDefault: () => string
): string {
  if (clusterId === HOME_CLUSTER) {
    return (registry.settings(HOME_CLUSTER).publicExposureIp ?? '').trim() || homeDefault().trim();
  }
  return (registry.setting(clusterId, 'publicExposureIp') ?? '').trim();
}

export async function publicIpForNamespace(
  registry: ClusterRegistryService,
  namespace: string,
  orgPublicIp: string | null | undefined,
  homeDefault: () => string
): Promise<string> {
  const own = (orgPublicIp ?? '').trim();
  if (own) return own;
  return clusterPublicIp(registry, await registry.clusterOf(namespace), homeDefault);
}

import {
  CLUSTER_LOCAL_SETTINGS,
  ClusterRegistryService,
  HOME_CLUSTER,
  type ClusterSettings
} from '../../src/kubernetes/cluster-registry.service';

export function fakeClusterRegistry(
  options: {
    kc?: unknown;
    clusters?: Record<string, unknown>;
    namespaces?: Record<string, string>;
    settings?: Record<string, ClusterSettings>;
  } = {}
) {
  const kcs: Record<string, unknown> = {
    [HOME_CLUSTER]: options.kc ?? null,
    ...(options.clusters ?? {})
  };
  const clusterOf = async (namespace: string | null | undefined) =>
    (namespace && options.namespaces?.[namespace]) || HOME_CLUSTER;
  const require = (clusterId: string) => {
    const kc = kcs[clusterId];
    if (!kc) throw new Error(`cluster ${clusterId} is not connected`);
    return kc;
  };
  return {
    clusterOf,
    kc: (clusterId: string) => kcs[clusterId] ?? null,
    require,
    kcFor: async (namespace: string) => require(await clusterOf(namespace)),
    kcForOrNull: async (namespace: string) => kcs[await clusterOf(namespace)] ?? null,
    usableIds: () => Object.keys(kcs).filter((id) => kcs[id]),
    name: (clusterId: string) => clusterId,
    settings: (clusterId: string) => options.settings?.[clusterId] ?? {},
    setting: (clusterId: string, key: keyof ClusterSettings) => {
      const own = options.settings?.[clusterId]?.[key];
      if (own !== undefined && own !== '') return String(own);
      if (clusterId !== HOME_CLUSTER && CLUSTER_LOCAL_SETTINGS.has(key)) return undefined;
      return process.env[ClusterRegistryService.envFor(key)] || undefined;
    }
  };
}

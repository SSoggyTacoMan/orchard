import { CLUSTER_ID_PATTERN, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';

export const CLUSTER_LABEL = 'orchard_cluster';

export interface StoreScope {
  readonly clusterId: string | null;
}

export const ALL_CLUSTERS: StoreScope = Object.freeze({ clusterId: null });

export function clusterScope(clusterId: string): StoreScope {
  if (typeof clusterId !== 'string' || !CLUSTER_ID_PATTERN.test(clusterId)) {
    throw new Error(`not a cluster id: ${JSON.stringify(clusterId)}`);
  }
  return Object.freeze({ clusterId });
}

export function scopeKey(scope: StoreScope): string {
  return scope.clusterId ?? '*';
}

function labelValue(clusterId: string): string {
  return clusterId === HOME_CLUSTER ? '' : clusterId;
}

export function metricsScopeFilter(scope: StoreScope): string | null {
  if (scope.clusterId === null) return null;
  return `{${CLUSTER_LABEL}="${labelValue(scope.clusterId)}"}`;
}

export function logsScopeFilter(scope: StoreScope): string | null {
  if (scope.clusterId === null) return null;
  const value = labelValue(scope.clusterId);
  return value ? `${CLUSTER_LABEL}:="${value}"` : `${CLUSTER_LABEL}:""`;
}

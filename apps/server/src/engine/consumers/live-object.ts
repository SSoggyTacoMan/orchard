import * as k8s from '@kubernetes/client-node';
import { Logger } from '@nestjs/common';
import type { ClusterRegistryService } from '../../kubernetes/cluster-registry.service';

export type LiveState = 'present' | 'absent' | 'unknown';

export type LiveClusters = Pick<ClusterRegistryService, 'kc' | 'clusterOf'>;

export async function readLive(
  registry: Pick<ClusterRegistryService, 'kc'>,
  clusterId: string,
  logger: Logger,
  read: (kc: k8s.KubeConfig) => Promise<unknown>
): Promise<LiveState> {
  const kc = registry.kc(clusterId);
  if (!kc) {
    logger.warn(`cluster ${clusterId} has no usable client, so nothing on it can be confirmed`);
    return 'unknown';
  }
  try {
    await read(kc);
    return 'present';
  } catch (err: any) {
    const code = err?.response?.statusCode ?? err?.statusCode;
    if (code === 404) return 'absent';
    logger.warn(
      `could not read from the apiserver of cluster ${clusterId} (${code ?? 'no status'}): ${err?.message ?? err}`
    );
    return 'unknown';
  }
}

export async function readLiveIn(
  registry: LiveClusters,
  namespace: string,
  logger: Logger,
  read: (kc: k8s.KubeConfig) => Promise<unknown>
): Promise<LiveState> {
  let clusterId: string;
  try {
    clusterId = await registry.clusterOf(namespace);
  } catch (err: any) {
    logger.warn(`could not tell which cluster ${namespace} is on: ${err?.message ?? err}`);
    return 'unknown';
  }
  return readLive(registry, clusterId, logger, read);
}

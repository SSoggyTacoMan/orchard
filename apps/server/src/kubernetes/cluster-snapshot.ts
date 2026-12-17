import * as k8s from '@kubernetes/client-node';
import { parseCpu, parseMemory } from './quantity';

const TTL_MS = Number(process.env.CLUSTER_SNAPSHOT_TTL_MS) || 10_000;

const HOME = 'home';

export interface PodSnapshot {
  nodeName: string | null;
  namespace: string;
  podName: string;
  phase: string | null;
  cpuRequestMilli: number;
  memoryRequestBytes: number;
  cpuLimitMilli: number;
  memoryLimitBytes: number;
  labels: Record<string, string>;
}

interface Entry<T> {
  at: number;
  value: T;
}

interface ClusterCache {
  pods: Entry<PodSnapshot[]> | null;
  podsInFlight: Promise<PodSnapshot[]> | null;
  services: Entry<Map<string, number>> | null;
  servicesInFlight: Promise<Map<string, number>> | null;
}

const caches = new Map<string, ClusterCache>();

function cacheFor(clusterId: string): ClusterCache {
  let cache = caches.get(clusterId);
  if (!cache) {
    cache = { pods: null, podsInFlight: null, services: null, servicesInFlight: null };
    caches.set(clusterId, cache);
  }
  return cache;
}

const fresh = <T>(e: Entry<T> | null): e is Entry<T> => !!e && Date.now() - e.at < TTL_MS;

function projectPod(pod: k8s.V1Pod): PodSnapshot {
  let cpuRequestMilli = 0;
  let memoryRequestBytes = 0;
  let cpuLimitMilli = 0;
  let memoryLimitBytes = 0;
  for (const c of pod.spec?.containers ?? []) {
    const req = c.resources?.requests ?? {};
    const lim = c.resources?.limits ?? {};
    if (req.cpu) cpuRequestMilli += parseCpu(String(req.cpu));
    if (req.memory) memoryRequestBytes += parseMemory(String(req.memory));
    const cpuLim = lim.cpu ?? req.cpu;
    const memLim = lim.memory ?? req.memory;
    if (cpuLim) cpuLimitMilli += parseCpu(String(cpuLim));
    if (memLim) memoryLimitBytes += parseMemory(String(memLim));
  }
  return {
    nodeName: pod.spec?.nodeName || null,
    namespace: pod.metadata?.namespace || '',
    podName: pod.metadata?.name || '',
    phase: pod.status?.phase ?? null,
    cpuRequestMilli,
    memoryRequestBytes,
    cpuLimitMilli,
    memoryLimitBytes,
    labels: pod.metadata?.labels || {}
  };
}

export interface SnapshotRead {
  staleMs?: number;
  clusterId?: string;
}

const usable = <T>(e: Entry<T> | null, opts: SnapshotRead): T | null =>
  e && opts.staleMs && Date.now() - e.at < opts.staleMs ? e.value : null;

export async function clusterPods(
  kc: k8s.KubeConfig | null,
  opts: SnapshotRead = {}
): Promise<PodSnapshot[]> {
  if (!kc) return [];
  const clusterId = opts.clusterId ?? HOME;
  const cache = cacheFor(clusterId);
  const stale = usable(cache.pods, opts);
  if (fresh(cache.pods)) return cache.pods.value;
  if (stale) {
    void refreshPods(clusterId, kc);
    return stale;
  }
  return refreshPods(clusterId, kc);
}

function refreshPods(clusterId: string, kc: k8s.KubeConfig): Promise<PodSnapshot[]> {
  const cache = cacheFor(clusterId);
  if (cache.podsInFlight) return cache.podsInFlight;

  cache.podsInFlight = (async () => {
    try {
      const api = kc.makeApiClient(k8s.CoreV1Api);
      const res = await api.listPodForAllNamespaces();
      const out = (res.body.items ?? [])
        .filter((p) => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed')
        .map(projectPod);
      cache.pods = { at: Date.now(), value: out };
      return out;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[K8s] pod snapshot for cluster ${clusterId} failed:`, message);
      return cache.pods?.value ?? [];
    } finally {
      cache.podsInFlight = null;
    }
  })();

  return cache.podsInFlight;
}

export async function clusterServiceCounts(
  kc: k8s.KubeConfig | null,
  opts: SnapshotRead = {}
): Promise<Map<string, number>> {
  if (!kc) return new Map();
  const clusterId = opts.clusterId ?? HOME;
  const cache = cacheFor(clusterId);
  const stale = usable(cache.services, opts);
  if (fresh(cache.services)) return cache.services.value;
  if (stale) {
    void refreshServices(clusterId, kc);
    return stale;
  }
  return refreshServices(clusterId, kc);
}

function refreshServices(clusterId: string, kc: k8s.KubeConfig): Promise<Map<string, number>> {
  const cache = cacheFor(clusterId);
  if (cache.servicesInFlight) return cache.servicesInFlight;

  cache.servicesInFlight = (async () => {
    try {
      const api = kc.makeApiClient(k8s.CoreV1Api);
      const res = await api.listServiceForAllNamespaces();
      const counts = new Map<string, number>();
      for (const s of res.body.items ?? []) {
        const ns = s.metadata?.namespace;
        if (!ns) continue;
        counts.set(ns, (counts.get(ns) ?? 0) + 1);
      }
      cache.services = { at: Date.now(), value: counts };
      return counts;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[K8s] service snapshot for cluster ${clusterId} failed:`, message);
      return cache.services?.value ?? new Map();
    } finally {
      cache.servicesInFlight = null;
    }
  })();

  return cache.servicesInFlight;
}

export function invalidateClusterSnapshot(clusterId?: string): void {
  if (clusterId === undefined) {
    caches.clear();
    return;
  }
  caches.delete(clusterId);
}

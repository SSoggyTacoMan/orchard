import type { PrismaService } from '../prisma/prisma.service';
import type { EngineEventType, EngineRefs, EngineResource } from './core';

const VERIFIED_TTL_MS = 10 * 60 * 1000;
const VERIFIED_MAX = 50_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_KEYS = new Set(['deploymentId', 'projectId', 'databaseId', 'jobId']);

export interface NamespaceClusters {
  clusterOf(namespace: string | null | undefined): Promise<string>;
}

export async function refInNamespace(
  prisma: PrismaService,
  key: string,
  id: string,
  namespace: string
): Promise<boolean> {
  if (!namespace || !UUID_RE.test(id)) return false;
  if (key === 'deploymentId') {
    const row = await prisma.deployment.findUnique({ where: { id }, select: { namespace: true } });
    return row?.namespace === namespace;
  }
  if (key === 'databaseId') {
    const row = await prisma.database.findUnique({ where: { id }, select: { namespace: true } });
    return row?.namespace === namespace;
  }
  if (key === 'jobId') {
    const row = await prisma.job.findUnique({
      where: { id },
      select: {
        project: { select: { namespace: true } },
        environment: { select: { namespace: true } }
      }
    });
    if (!row) return false;
    return row.environment
      ? row.environment.namespace === namespace
      : row.project?.namespace === namespace;
  }
  if (key === 'projectId') {
    const row = await prisma.project.findUnique({
      where: { id },
      select: { namespace: true, environments: { where: { namespace }, select: { id: true } } }
    });
    if (!row) return false;
    return row.namespace === namespace || (row.environments?.length ?? 0) > 0;
  }
  return false;
}

export class ClusterBinding {
  private readonly verified = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly clusters: NamespaceClusters
  ) {}

  async owns(clusterId: string, namespace: string | null | undefined): Promise<boolean> {
    return (await this.clusters.clusterOf(namespace || null)) === clusterId;
  }

  async belongs(namespace: string, refs: EngineRefs): Promise<boolean> {
    for (const [key, id] of Object.entries(refs)) {
      if (id === null || id === undefined) continue;
      if (!REF_KEYS.has(key)) return false;
      const cacheKey = `${key}:${id}:${namespace}`;
      const at = this.verified.get(cacheKey);
      if (at !== undefined && Date.now() - at < VERIFIED_TTL_MS) continue;
      if (!(await refInNamespace(this.prisma, key, id, namespace))) return false;
      this.remember(cacheKey);
    }
    return true;
  }

  async bind(
    clusterId: string,
    namespace: string | null | undefined,
    refs: EngineRefs
  ): Promise<EngineRefs | null> {
    if (!(await this.owns(clusterId, namespace))) return null;
    return (await this.belongs(namespace ?? '', refs)) ? refs : null;
  }

  private remember(key: string): void {
    if (this.verified.size >= VERIFIED_MAX) {
      const now = Date.now();
      for (const [k, at] of this.verified) {
        if (now - at >= VERIFIED_TTL_MS) this.verified.delete(k);
      }
      if (this.verified.size >= VERIFIED_MAX) this.verified.clear();
    }
    this.verified.set(key, Date.now());
  }
}

export const objectNamespace = (obj: any): string => obj?.metadata?.namespace ?? '';

export const namespaceName = (obj: any): string => obj?.metadata?.name ?? '';

export function bindResource(
  resource: EngineResource,
  clusterId: string,
  binding: ClusterBinding,
  namespaceOf: (obj: any) => string = objectNamespace
): EngineResource {
  const mapRefs = resource.mapRefs;
  const onEvent = resource.onEvent;
  const bound = async (obj: any): Promise<EngineRefs | null> =>
    binding.bind(clusterId, namespaceOf(obj), mapRefs ? await mapRefs.call(resource, obj) : {});
  return {
    ...resource,
    mapRefs: async (obj: any) => (await bound(obj)) ?? {},
    onEvent: onEvent
      ? async (type: EngineEventType, obj: any) => {
          if ((await bound(obj)) === null) return;
          await onEvent.call(resource, type, obj);
        }
      : undefined
  };
}

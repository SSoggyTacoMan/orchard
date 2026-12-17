import 'reflect-metadata';
import { ClusterRegistryService } from '../../src/kubernetes/cluster-registry.service';

export interface HomeRegistryOptions {
  namespaces?: Record<string, string>;
  members?: Record<string, { kc: unknown; status?: string }>;
}

export function homeRegistry(
  kubernetes: { kc: unknown },
  opts: HomeRegistryOptions = {}
): ClusterRegistryService {
  const namespaces = opts.namespaces ?? {};
  const prisma = {
    environment: {
      findUnique: async ({ where }: { where: { namespace: string } }) =>
        namespaces[where.namespace] ? { clusterId: namespaces[where.namespace] } : null,
      findMany: async ({ where }: { where: { namespace: { in: string[] } } }) =>
        where.namespace.in
          .filter((namespace) => namespaces[namespace])
          .map((namespace) => ({ namespace, clusterId: namespaces[namespace] }))
    }
  };
  const registry = new ClusterRegistryService(kubernetes as never, prisma as never, {} as never);
  const clusters = (registry as unknown as { clusters: Map<string, unknown> }).clusters;
  for (const [id, member] of Object.entries(opts.members ?? {})) {
    const status = member.status ?? 'ready';
    clusters.set(id, {
      id,
      name: id,
      isDefault: false,
      status,
      kubeSystemUid: null,
      settings: {},
      kc: status === 'ready' ? member.kc : null,
      credentialStamp: 'test'
    });
  }
  return registry;
}

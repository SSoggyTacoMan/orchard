import 'reflect-metadata';
import {
  ClusterRegistryService,
  HOME_CLUSTER,
  type ClusterSettings
} from '../../src/kubernetes/cluster-registry.service';

export interface FakeMember {
  kc: unknown;
  settings?: ClusterSettings;
  status?: string;
}

export interface FakeRegistryOptions {
  namespaces?: Record<string, string>;
  environmentIds?: Record<string, string>;
  members?: Record<string, FakeMember>;
  homeSettings?: ClusterSettings;
  orgs?: Record<string, string>;
}

export function fakeClusterRegistryFor(
  holder: { kubernetes?: { kc?: unknown } },
  opts: FakeRegistryOptions = {}
): ClusterRegistryService {
  return buildRegistry(
    {
      get kc() {
        return holder.kubernetes?.kc ?? null;
      }
    },
    opts
  );
}

export function fakeClusterRegistry(
  homeKc: unknown,
  opts: FakeRegistryOptions = {}
): ClusterRegistryService {
  return buildRegistry({ kc: homeKc }, opts);
}

function buildRegistry(kubernetes: { kc: unknown }, opts: FakeRegistryOptions): ClusterRegistryService {
  const namespaces = opts.namespaces ?? {};
  const prisma: any = {
    cluster: { findMany: async () => [] },
    environment: {
      findUnique: async ({ where }: any) =>
        namespaces[where.namespace]
          ? {
              id: opts.environmentIds?.[where.namespace] ?? `env-${where.namespace}`,
              clusterId: namespaces[where.namespace]
            }
          : null
    },
    organization: {
      findUniqueOrThrow: async ({ where }: any) => ({
        clusterId: opts.orgs?.[where.id] ?? HOME_CLUSTER
      })
    }
  };
  const registry = new ClusterRegistryService(
    kubernetes as any,
    prisma,
    { decrypt: (v: string) => v } as any
  );
  const clusters: Map<string, any> = (registry as any).clusters;
  clusters.get(HOME_CLUSTER).settings = opts.homeSettings ?? {};
  for (const [id, member] of Object.entries(opts.members ?? {})) {
    clusters.set(id, {
      id,
      name: id,
      isDefault: false,
      status: member.status ?? 'ready',
      kubeSystemUid: null,
      settings: member.settings ?? {},
      kc: member.kc,
      credentialStamp: 'test'
    });
  }
  (registry as any).loaded = true;
  return registry;
}

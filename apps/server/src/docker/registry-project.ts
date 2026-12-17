import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  HOME_CLUSTER,
  type ClusterRegistryService,
  type ClusterSettings
} from '../kubernetes/cluster-registry.service';

export const DEFAULT_REGISTRY_PROJECT = 'orchard';

export const REGISTRY_PROJECT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,254}$/;

export const REGISTRY_PROJECT_GAP =
  'A registry project of its own. Set a registry project for this cluster.';

export type RegistryProjectSettings = Pick<ClusterRegistryService, 'setting'>;

export type RegistryProjectSource = Pick<
  ClusterRegistryService,
  'ids' | 'name' | 'setting' | 'clusterOf'
>;

type DeploymentReader = {
  deployment: {
    findUnique(args: {
      where: { id: string };
      select: { namespace: true };
    }): Promise<{ namespace: string } | null>;
  };
};

export function homeRegistryProject(env: NodeJS.ProcessEnv = process.env): string {
  return env.REGISTRY_PROJECT || DEFAULT_REGISTRY_PROJECT;
}

export function effectiveRegistryProject(
  clusterId: string,
  settings: ClusterSettings | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const own = settings?.registryProject;
  if (typeof own === 'string' && own.trim()) return own.trim();
  return clusterId === HOME_CLUSTER ? homeRegistryProject(env) : null;
}

export function sameRegistryProject(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

export function registryProjectOf(
  registry: RegistryProjectSettings | null | undefined,
  clusterId: string
): string | null {
  if (!registry) return clusterId === HOME_CLUSTER ? homeRegistryProject() : null;
  const own = registry.setting(clusterId, 'registryProject');
  if (own) return own;
  return clusterId === HOME_CLUSTER ? DEFAULT_REGISTRY_PROJECT : null;
}

export function registryProjectGap(
  registry: RegistryProjectSettings | null | undefined,
  clusterId: string
): string | null {
  if (clusterId === HOME_CLUSTER) return null;
  return registryProjectOf(registry, clusterId) ? null : REGISTRY_PROJECT_GAP;
}

export function missingRegistryProject(
  registry: Pick<ClusterRegistryService, 'name'> | null | undefined,
  clusterId: string
): ServiceUnavailableException {
  const name = registry?.name(clusterId) ?? clusterId;
  return new ServiceUnavailableException({
    error: 'No registry project',
    message: `The ${name} cluster has no registry project, so Orchard won't build or store images for it. A superadmin needs to set a registry project for this cluster.`
  });
}

export function requireRegistryProject(
  registry: (RegistryProjectSettings & Pick<ClusterRegistryService, 'name'>) | null | undefined,
  clusterId: string
): string {
  const project = registryProjectOf(registry, clusterId);
  if (!project) throw missingRegistryProject(registry, clusterId);
  return project;
}

export async function registryProjectOfNamespace(
  registry: RegistryProjectSource | null | undefined,
  namespace: string | null | undefined
): Promise<string | null> {
  if (!registry) return homeRegistryProject();
  return registryProjectOf(registry, await registry.clusterOf(namespace));
}

export async function registryProjectForNamespace(
  registry: RegistryProjectSource | null | undefined,
  namespace: string | null | undefined
): Promise<string> {
  if (!registry) return homeRegistryProject();
  return requireRegistryProject(registry, await registry.clusterOf(namespace));
}

export async function registryProjectForDeployment(
  prisma: DeploymentReader,
  registry: RegistryProjectSource | null | undefined,
  deploymentId: string | null | undefined
): Promise<string> {
  if (!registry) return homeRegistryProject();
  if (!deploymentId) return requireRegistryProject(registry, HOME_CLUSTER);
  const row = await prisma.deployment.findUnique({
    where: { id: deploymentId },
    select: { namespace: true }
  });
  if (!row) throw new NotFoundException(`Deployment ${deploymentId} not found`);
  return registryProjectForNamespace(registry, row.namespace);
}

export function registryProjects(
  registry: (RegistryProjectSettings & Pick<ClusterRegistryService, 'ids'>) | null | undefined
): Map<string, string> {
  if (!registry) return new Map([[homeRegistryProject(), HOME_CLUSTER]]);
  const out = new Map<string, string>();
  for (const clusterId of [HOME_CLUSTER, ...registry.ids().filter((id) => id !== HOME_CLUSTER)]) {
    const project = registryProjectOf(registry, clusterId);
    if (project && !out.has(project)) out.set(project, clusterId);
  }
  return out;
}

export function registryProjectClash(
  clusterId: string,
  project: string | null,
  others: { id: string; name: string; settings: ClusterSettings | null | undefined }[],
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (!project) return null;
  for (const other of others) {
    if (other.id === clusterId) continue;
    if (sameRegistryProject(project, effectiveRegistryProject(other.id, other.settings, env))) {
      return other.id === HOME_CLUSTER
        ? `${project} is the home cluster's registry project. Each cluster needs a project of its own, so a member's nodes can't pull images of organizations on other clusters.`
        : `${other.name} already uses the registry project ${project}. Each cluster needs a project of its own, so a member's nodes can't pull images of organizations on other clusters.`;
    }
  }
  return null;
}

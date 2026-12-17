import { randomBytes, randomUUID } from 'crypto';
import { assertOrgCanCreate } from '../quotas/org-limits';
import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  NotFoundException
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { K8sNamespaceService } from '../kubernetes/k8s-namespace.service';
import { QuotasService } from '../quotas/quotas.service';
import { AuditService } from '../audit/audit.service';
import { OrgEventsService } from '../events/org-events.service';
import { assertDeleteConfirmation, formatSlug, truncateKeepingSuffix } from './projects.utils';
import { RegistryCredentialsService } from './registry-credentials.service';
import { NamespaceTeardownService } from './namespace-teardown.service';
import { assertClustersReachableForDelete, namespaceClusters } from './namespace-delete-guard';
import { ClusterRegistryService } from '../kubernetes/cluster-registry.service';
import {
  assertNamespaceCluster,
  assertOrgStillOn,
  placeNamespaceForOrg
} from '../clusters/cluster-placement';

const RESERVED_NAMESPACES = new Set<string>([
  'kube-system',
  'kube-public',
  'kube-node-lease',
  'default',
  'orchard',
  'orchard-builders',
  'orchard-r2-proxy',
  'orchard-metrics',
  'orchard-scans',
  'orchard-fc-builders',
  'orchard-object-storage',
  'orchard-sandboxes',
  'orchard-restore-drills',
  'cnpg-system',
  'traefik',
  'harbor',
  'postgresql',
  'network',
  'longhorn-system',
  'flux-system',
  'monitoring',
  'cert-manager',
  ...(process.env.RESERVED_NAMESPACES_EXTRA || '')
    .split(',')
    .map((ns) => ns.trim())
    .filter(Boolean)
]);

@Injectable()
export class EnvironmentsService {
  private readonly logger = new Logger(EnvironmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly k8sNamespace: K8sNamespaceService,
    private readonly quotas: QuotasService,
    private readonly audit: AuditService,
    private readonly orgEvents: OrgEventsService,
    private readonly registryCredentials: RegistryCredentialsService,
    private readonly teardown: NamespaceTeardownService,
    private readonly registry: ClusterRegistryService
  ) {}

  async listEnvironments(projectId: string) {
    return this.prisma.environment.findMany({
      where: { projectId },
      orderBy: [{ isProduction: 'desc' }, { createdAt: 'asc' }],
      include: { _count: { select: { deployments: true, databases: true, ingresses: true } } }
    });
  }

  /**
   * Resolve the environment a resource create should land in: the explicit id
   * (validated to belong to the project) or the project's default environment.
   * The back-compat shim so create endpoints that omit environmentId keep
   * landing in production.
   */
  async resolveEnvironment(projectId: string, environmentId?: string | null) {
    if (environmentId) {
      const env = await this.prisma.environment.findUnique({ where: { id: environmentId } });
      if (!env || env.projectId !== projectId) {
        throw new BadRequestException("Environment doesn't belong to this project");
      }
      return env;
    }
    const def = await this.prisma.environment.findFirst({
      where: { projectId, isDefault: true },
      orderBy: { isProduction: 'desc' }
    });
    if (def) return def;
    // Legacy safety: a project with no environment row yet, so synthesize the
    // prod env from the project namespace so nothing 500s mid-rollout.
    return this.ensureDefaultEnvironment(projectId);
  }

  /**
   * Idempotently guarantee a project has a default production environment.
   * Used by createProject and as a self-heal for any project the retrofit
   * missed.
   */
  async ensureDefaultEnvironment(projectId: string) {
    const existing = await this.prisma.environment.findFirst({
      where: { projectId, isDefault: true }
    });
    if (existing) return existing;
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, namespace: true, organizationId: true }
    });
    if (!project) throw new NotFoundException('Project not found');
    const clusterId = await this.registry.clusterForOrg(project.organizationId);
    const env = await this.prisma.environment.create({
      data: {
        projectId,
        name: 'Production',
        slug: 'production',
        namespace: project.namespace,
        clusterId,
        isDefault: true,
        isProduction: true
      }
    });
    this.registry.remember(env.namespace, env.clusterId);
    return env;
  }

  private buildEnvNamespace(parts: string[], suffix = ''): string {
    const sanitized = parts.map((p) => formatSlug(p)).filter((p) => p.length > 0);
    const namespace = sanitized.length ? truncateKeepingSuffix(sanitized.join('-'), suffix) : '';
    if (!namespace) throw new BadRequestException('Failed to build namespace');
    if (RESERVED_NAMESPACES.has(namespace)) {
      throw new ConflictException("This environment name isn't available");
    }
    return namespace;
  }

  private async deconflictNamespace(base: string[]): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const namespace = this.buildEnvNamespace(base, `-${randomBytes(3).toString('hex')}`);
      const [envUse, projUse, trashUse, retired] = await Promise.all([
        this.prisma.environment.findFirst({ where: { namespace }, select: { id: true } }),
        this.prisma.project.findFirst({ where: { namespace }, select: { id: true } }),
        this.prisma.deletedDatabase.findFirst({
          where: { namespace, purgedAt: null, restoredAs: null },
          select: { id: true }
        }),
        this.prisma.retiredNamespace.findUnique({
          where: { namespace },
          select: { namespace: true }
        })
      ]);
      if (!envUse && !projUse && !trashUse && !retired) return namespace;
    }
    throw new ConflictException("Couldn't pick a namespace for this environment. Try again.");
  }

  async createEnvironment(
    projectId: string,
    input: { name: string; slug?: string },
    userId: string
  ) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        slug: true,
        namespace: true,
        organizationId: true,
        organization: { select: { slug: true } }
      }
    });
    if (!project) throw new NotFoundException('Project not found');
    await assertOrgCanCreate(this.prisma, project.organizationId, 'environments');

    const name = String(input.name ?? '').trim();
    if (!name) throw new BadRequestException('Environment name is required');
    const slug = formatSlug(input.slug || name);
    if (!slug) throw new BadRequestException("Environment slug can't be empty");

    const slugClash = await this.prisma.environment.findUnique({
      where: { projectId_slug: { projectId, slug } },
      select: { id: true }
    });
    if (slugClash) throw new ConflictException(`An environment "${slug}" already exists`);

    const clusterId = await placeNamespaceForOrg(this.registry, project.organizationId);
    const elsewhere = await this.prisma.environment.findFirst({
      where: { projectId, clusterId: { not: clusterId } },
      select: { clusterId: true }
    });
    if (elsewhere) {
      throw new ConflictException(
        `This project runs on the ${this.registry.name(elsewhere.clusterId)} cluster, but its organization is on ${this.registry.name(clusterId)}. New environments can't be split across clusters.`
      );
    }

    const namespace = await this.deconflictNamespace([
      project.organization.slug,
      project.slug,
      slug
    ]);

    const environmentId = randomUUID();
    const nsResult = await this.k8sNamespace.createNamespace(
      namespace,
      project.namespace,
      {},
      { clusterId, organizationId: project.organizationId, environmentId }
    );
    if (!nsResult.created) {
      throw new ConflictException('Kubernetes namespace already exists');
    }

    let env;
    try {
      env = await this.prisma.$transaction(async (tx) => {
        assertNamespaceCluster(nsResult.clusterId, clusterId);
        await assertOrgStillOn(tx, project.organizationId, nsResult.clusterId);
        return tx.environment.create({
          data: {
            id: environmentId,
            projectId,
            name,
            slug,
            namespace,
            clusterId: nsResult.clusterId,
            isDefault: false,
            isProduction: false
          }
        });
      });
    } catch (err) {
      this.registry.remember(namespace, nsResult.clusterId);
      await this.k8sNamespace.deleteNamespace(namespace).catch(() => {});
      this.registry.forget(namespace);
      throw err;
    }
    this.registry.remember(namespace, clusterId);

    await this.quotas
      .applyProjectQuota(projectId)
      .catch((e) => this.logger.warn(`applyProjectQuota after env create failed: ${e?.message}`));
    await this.registryCredentials
      .syncNamespace(projectId, namespace)
      .catch((e) =>
        this.logger.warn(`registry secret sync after env create failed: ${e?.message}`)
      );
    await this.k8sNamespace
      .applyProjectDatabaseIngress(projectId)
      .catch((e) => this.logger.warn(`database ingress after env create failed: ${e?.message}`));

    this.emitChanged(project.organizationId, projectId, env.id);
    void this.audit.log({
      action: 'environment.created',
      actorUserId: userId,
      organizationId: project.organizationId,
      projectId,
      targetType: 'environment',
      targetId: env.id,
      targetLabel: env.name,
      metadata: { slug: env.slug, namespace: env.namespace }
    });
    return env;
  }

  async renameEnvironment(environmentId: string, name: string, userId: string) {
    const env = await this.getEnvOrThrow(environmentId);
    const trimmed = String(name ?? '').trim();
    if (!trimmed) throw new BadRequestException('Environment name is required');
    const updated = await this.prisma.environment.update({
      where: { id: environmentId },
      data: { name: trimmed }
    });
    this.emitChanged(env.project.organizationId, env.projectId, env.id);
    void this.audit.log({
      action: 'environment.renamed',
      actorUserId: userId,
      organizationId: env.project.organizationId,
      projectId: env.projectId,
      targetType: 'environment',
      targetId: env.id,
      targetLabel: trimmed
    });
    return updated;
  }

  async setDefaultEnvironment(environmentId: string, userId: string) {
    const env = await this.getEnvOrThrow(environmentId);
    await this.prisma.$transaction([
      this.prisma.environment.updateMany({
        where: { projectId: env.projectId, isDefault: true },
        data: { isDefault: false }
      }),
      this.prisma.environment.update({ where: { id: environmentId }, data: { isDefault: true } })
    ]);
    this.emitChanged(env.project.organizationId, env.projectId, env.id);
    void this.audit.log({
      action: 'environment.default_changed',
      actorUserId: userId,
      organizationId: env.project.organizationId,
      projectId: env.projectId,
      targetType: 'environment',
      targetId: env.id,
      targetLabel: env.name
    });
    return this.prisma.environment.findUnique({ where: { id: environmentId } });
  }

  async deleteEnvironment(
    environmentId: string,
    actor: { userId: string; email?: string },
    confirmName: unknown
  ) {
    const env = await this.getEnvOrThrow(environmentId);
    if (env.isDefault || env.isProduction) {
      throw new BadRequestException("The default production environment can't be deleted");
    }
    const count = await this.prisma.environment.count({ where: { projectId: env.projectId } });
    if (count <= 1) {
      throw new BadRequestException('A project must have at least one environment');
    }
    assertDeleteConfirmation(env.name, confirmName, 'environment');
    return this.destroyEnvironment(env, actor, {});
  }

  async deleteEnvironmentFromCluster(
    environmentId: string,
    cause: { reason: string; source: string; namespace: string }
  ) {
    const env = await this.prisma.environment.findUnique({
      where: { id: environmentId },
      include: { project: { select: { id: true, organizationId: true, namespace: true } } }
    });
    if (!env) return null;
    const result = await this.destroyEnvironment(env, null, cause);
    if (env.isDefault) {
      await this.prisma.environment.updateMany({
        where: { projectId: env.projectId, namespace: env.project.namespace },
        data: { isDefault: true }
      });
    }
    return result;
  }

  private async destroyEnvironment(
    env: {
      id: string;
      projectId: string;
      name: string;
      slug: string;
      namespace: string;
      clusterId: string;
      project: { organizationId: string };
    },
    actor: { userId: string; email?: string } | null,
    cause: Record<string, unknown>
  ) {
    assertClustersReachableForDelete(
      this.registry,
      await namespaceClusters(this.registry, [env.namespace], [env]),
      `the ${env.name} environment`
    );
    const summary = await this.teardown.teardown({
      projectId: env.projectId,
      organizationId: env.project.organizationId,
      environmentId: env.id,
      namespace: env.namespace,
      reason: 'environment.deleted',
      actor: actor ?? { userId: undefined },
      keepData: actor === null
    });
    try {
      await this.k8sNamespace.deleteNamespace(env.namespace);
    } catch (e: any) {
      this.logger.warn(
        `deleteNamespace(${env.namespace}) failed, keeping environment ${env.id}: ${e?.message}`
      );
      throw e;
    }
    await this.prisma.environment.deleteMany({ where: { id: env.id } });
    await this.k8sNamespace
      .applyProjectDatabaseIngress(env.projectId)
      .catch((e) => this.logger.warn(`database ingress after env delete failed: ${e?.message}`));

    this.emitChanged(env.project.organizationId, env.projectId, env.id);
    void this.audit.log({
      action: 'environment.deleted',
      actorUserId: actor?.userId,
      actorEmail: actor?.email,
      organizationId: env.project.organizationId,
      projectId: env.projectId,
      targetType: 'environment',
      targetId: env.id,
      targetLabel: env.name,
      metadata: { slug: env.slug, namespace: env.namespace, ...cause, ...summary }
    });
    return { success: true, ...summary };
  }

  async projectIdForEnv(environmentId: string): Promise<string> {
    const env = await this.prisma.environment.findUnique({
      where: { id: environmentId },
      select: { projectId: true }
    });
    if (!env) throw new NotFoundException('Environment not found');
    return env.projectId;
  }

  private async getEnvOrThrow(environmentId: string) {
    const env = await this.prisma.environment.findUnique({
      where: { id: environmentId },
      include: { project: { select: { id: true, organizationId: true } } }
    });
    if (!env) throw new NotFoundException('Environment not found');
    return env;
  }

  private emitChanged(organizationId: string, projectId: string, environmentId: string) {
    this.orgEvents.emit({
      organizationId,
      type: 'environment.changed',
      id: environmentId,
      projectId
    });
  }
}

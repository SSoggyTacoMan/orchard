import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { PrismaService } from '../prisma/prisma.service';
import { LeaseService } from '../coordination/lease.service';
import { ClusterRegistryService, HOME_CLUSTER } from './cluster-registry.service';
import { registryProjectOf } from '../docker/registry-project';
import {
  REGISTRY_FOREIGN_ANNOTATION,
  REGISTRY_OWN_ANNOTATION,
  REGISTRY_POLICY_NAME,
  REGISTRY_PREFIX_LABEL,
  namespaceRegistryMeta,
  registryPolicyBlockers,
  registryImagePolicy,
  registryImagePolicyBinding,
  registryPolicyMode,
  repoFromImage
} from './registry-image-policy';

const GROUP = 'admissionregistration.k8s.io';
const VERSION = 'v1';
const RECONCILE_MS = 5 * 60 * 1000;

@Injectable()
export class RegistryImagePolicyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RegistryImagePolicyService.name);

  private timer: NodeJS.Timeout | null = null;

  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ClusterRegistryService,
    private readonly lease: LeaseService
  ) {}

  onModuleInit(): void {
    if (!this.lease.canCoordinate) return;
    setTimeout(() => {
      this.tick().catch(() => {});
    }, 10_000).unref?.();
    this.timer = setInterval(() => {
      this.tick().catch(() => {});
    }, RECONCILE_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.reconcile();
    } catch (e: any) {
      this.logger.warn(`tenant image policy reconcile skipped: ${e?.message ?? e}`);
    } finally {
      this.running = false;
    }
  }

  private lastAutoMode: string | null = null;

  async reconcile(): Promise<void> {
    const setting = registryPolicyMode(process.env.REGISTRY_IMAGE_POLICY);
    const hosts = [process.env.DOCKER_REGISTRY_PULL, process.env.DOCKER_REGISTRY_PUSH]
      .filter((host): host is string => Boolean(host))
      .map((host) => host.toLowerCase().replace(/:443$/, ''));
    const clusters = this.registry.usableIds();
    if (clusters.length === 0) return;
    if (setting === 'off' || hosts.length === 0) {
      for (const clusterId of clusters) {
        await this.forCluster(clusterId, (kc) =>
          this.remove(kc.makeApiClient(k8s.CustomObjectsApi))
        );
      }
      return;
    }
    const projects = await this.loadProjects();
    const placement = await this.namespaceClusters();
    const wanted = namespaceRegistryMeta(
      projects.map((project) => ({
        namespace: project.namespace,
        environments: project.environments.map((env) => env.namespace),
        repos: project.deployments.flatMap((deployment) =>
          [deployment.image, ...deployment.imageHistory.map((entry) => entry.image)]
            .filter((image): image is string => Boolean(image))
            .map(repoFromImage)
        )
      }))
    );
    const mode =
      setting === 'auto' ? this.resolveAuto(projects, wanted, hosts, placement) : setting;
    for (const clusterId of clusters) {
      await this.forCluster(clusterId, async (kc) => {
        const custom = kc.makeApiClient(k8s.CustomObjectsApi);
        await this.syncNamespaces(
          kc,
          new Map([...wanted].filter(([ns]) => (placement.get(ns) ?? HOME_CLUSTER) === clusterId))
        );
        await this.upsert(
          custom,
          'validatingadmissionpolicies',
          registryImagePolicy(hosts, registryProjectOf(this.registry, clusterId))
        );
        await this.upsert(
          custom,
          'validatingadmissionpolicybindings',
          registryImagePolicyBinding(mode)
        );
      });
    }
  }

  private async forCluster(
    clusterId: string,
    apply: (kc: k8s.KubeConfig) => Promise<void>
  ): Promise<void> {
    const kc = this.registry.kc(clusterId);
    if (!kc) return;
    try {
      await apply(kc);
    } catch (e: any) {
      this.logger.warn(
        `tenant image policy reconcile skipped on cluster ${clusterId}: ${e?.body?.message ?? e?.message ?? e}`
      );
    }
  }

  private async namespaceClusters(): Promise<Map<string, string>> {
    const rows = await this.prisma.environment.findMany({
      select: { namespace: true, clusterId: true }
    });
    return new Map(rows.map((row) => [row.namespace, row.clusterId]));
  }

  private async loadProjects() {
    return this.prisma.project.findMany({
      select: {
        namespace: true,
        environments: { select: { namespace: true } },
        deployments: {
          select: { image: true, imageHistory: { select: { image: true } } }
        }
      }
    });
  }

  private resolveAuto(
    projects: Awaited<ReturnType<RegistryImagePolicyService['loadProjects']>>,
    wanted: ReturnType<typeof namespaceRegistryMeta>,
    hosts: string[],
    placement: Map<string, string>
  ): 'enforce' | 'warn' {
    const pinned = Object.entries(process.env)
      .filter(([key, value]) => /^POSTGRES_IMAGE_\d+$/.test(key) && value)
      .map(([, value]) => value as string);
    const blockers = registryPolicyBlockers(
      projects.map((project) => ({
        namespace: project.namespace,
        registryProject: registryProjectOf(this.registry, this.projectCluster(project, placement)),
        images: project.deployments
          .map((deployment) => deployment.image)
          .filter((image): image is string => Boolean(image))
      })),
      wanted,
      hosts,
      registryProjectOf(this.registry, HOME_CLUSTER),
      pinned
    );
    const mode = blockers.length === 0 ? 'enforce' : 'warn';
    if (this.lastAutoMode !== mode) {
      this.lastAutoMode = mode;
      if (mode === 'enforce') {
        this.logger.log('tenant image policy: enforcing (REGISTRY_IMAGE_POLICY unset)');
      } else {
        this.logger.warn(
          `tenant image policy: staying in warn mode because ${blockers.length} existing image(s) would be refused (first: ${blockers.slice(0, 3).join('; ')}). Fix or retire them, or set REGISTRY_IMAGE_POLICY=enforce.`
        );
      }
    }
    return mode;
  }

  private projectCluster(
    project: { namespace: string; environments: { namespace: string }[] },
    placement: Map<string, string>
  ): string {
    for (const namespace of [project.namespace, ...project.environments.map((e) => e.namespace)]) {
      const clusterId = placement.get(namespace);
      if (clusterId) return clusterId;
    }
    return HOME_CLUSTER;
  }

  private async syncNamespaces(
    kc: k8s.KubeConfig,
    wanted: ReturnType<typeof namespaceRegistryMeta>
  ): Promise<void> {
    const core = kc.makeApiClient(k8s.CoreV1Api);
    const live = await core.listNamespace();
    for (const ns of live.body.items) {
      const name = ns.metadata?.name;
      const meta = name ? wanted.get(name) : undefined;
      if (!name || !meta) continue;
      const annotations = ns.metadata?.annotations ?? {};
      if (
        ns.metadata?.labels?.[REGISTRY_PREFIX_LABEL] === meta.prefix &&
        (annotations[REGISTRY_FOREIGN_ANNOTATION] ?? null) === meta.foreign &&
        (annotations[REGISTRY_OWN_ANNOTATION] ?? null) === meta.own
      ) {
        continue;
      }
      await core
        .patchNamespace(
          name,
          {
            metadata: {
              labels: { [REGISTRY_PREFIX_LABEL]: meta.prefix },
              annotations: {
                [REGISTRY_FOREIGN_ANNOTATION]: meta.foreign,
                [REGISTRY_OWN_ANNOTATION]: meta.own
              }
            }
          },
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { headers: { 'Content-Type': 'application/merge-patch+json' } }
        )
        .catch((e: any) =>
          this.logger.warn(`couldn't label namespace ${name}: ${e?.body?.message ?? e?.message}`)
        );
    }
  }

  private async upsert(custom: k8s.CustomObjectsApi, plural: string, body: object): Promise<void> {
    try {
      const existing = await custom.getClusterCustomObject(
        GROUP,
        VERSION,
        plural,
        REGISTRY_POLICY_NAME
      );
      const resourceVersion = (existing.body as any)?.metadata?.resourceVersion;
      await custom.replaceClusterCustomObject(GROUP, VERSION, plural, REGISTRY_POLICY_NAME, {
        ...body,
        metadata: { name: REGISTRY_POLICY_NAME, resourceVersion }
      });
    } catch (e: any) {
      if (e?.statusCode !== 404 && e?.response?.statusCode !== 404) throw e;
      await custom.createClusterCustomObject(GROUP, VERSION, plural, body);
    }
  }

  private async remove(custom: k8s.CustomObjectsApi): Promise<void> {
    for (const plural of ['validatingadmissionpolicybindings', 'validatingadmissionpolicies']) {
      await custom
        .deleteClusterCustomObject(GROUP, VERSION, plural, REGISTRY_POLICY_NAME)
        .catch((e: any) => {
          if (e?.statusCode !== 404 && e?.response?.statusCode !== 404) throw e;
        });
    }
  }
}

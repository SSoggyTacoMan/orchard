import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus
} from '@nestjs/common';
import * as k8s from '@kubernetes/client-node';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { KubernetesService } from '../kubernetes/kubernetes.service';
import { AuthorizationService } from '../auth/authorization.service';
import { InstanceSettingsService } from '../instance-settings/instance-settings.service';
import { parseCpu, parseMemory } from '../kubernetes/quantity';
import { k8sErrorMessage, k8sHttpException } from '../kubernetes/k8s-error';
import { mapNodeToRow, NodeTaint } from './node-mapping';
import { nodeTransitions, type NodeTransition } from './node-transitions';
import type { PoolPlacement, PlacementOverride } from '../kubernetes/kubernetes.service';
import { AuditService } from '../audit/audit.service';
import { ClusterRegistryService, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';
import { clusterPods, type PodSnapshot } from '../kubernetes/cluster-snapshot';

const TAINT_EFFECTS = new Set(['NoSchedule', 'PreferNoSchedule', 'NoExecute']);

export interface PlacementScope {
  clusterId?: string | null;
  namespace?: string | null;
  organizationId?: string | null;
}

export function poolAppliesToCluster(
  poolClusterId: string | null | undefined,
  clusterId: string | null | undefined
): boolean {
  if (!poolClusterId) return true;
  return poolClusterId === clusterId;
}

function placementChanges(input: { nodePoolId?: unknown; placementOverride?: unknown }) {
  return input.nodePoolId !== undefined || input.placementOverride !== undefined;
}

type PodUsage = Pick<
  PodSnapshot,
  'nodeName' | 'namespace' | 'podName' | 'cpuRequestMilli' | 'memoryRequestBytes'
>;

interface AssignmentInput {
  mode?: 'allow' | 'deny';
  cpuLimit?: string | null;
  memoryLimit?: string | null;
  maxServices?: number | null;
}

@Injectable()
export class NodesService {
  private readonly logger = new Logger(NodesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly k8s: KubernetesService,
    private readonly authz: AuthorizationService,
    private readonly settings: InstanceSettingsService,
    private readonly audit: AuditService,
    private readonly registry: ClusterRegistryService
  ) {}

  private async clusterForScope(scope?: PlacementScope | null): Promise<string | null> {
    if (!scope) return null;
    if (scope.clusterId) return scope.clusterId;
    if (scope.namespace) return this.registry.clusterOf(scope.namespace);
    if (scope.organizationId) return this.registry.clusterForOrg(scope.organizationId);
    return null;
  }

  private async podUsage(clusterId: string): Promise<PodUsage[]> {
    if (clusterId === HOME_CLUSTER) return this.k8s.getClusterPodUsage();
    return clusterPods(this.registry.kc(clusterId), { clusterId });
  }

  private async patchClusterNode(clusterId: string, name: string, patch: object) {
    if (clusterId === HOME_CLUSTER) return this.k8s.patchNode(name, patch);
    const api = this.registry.require(clusterId).makeApiClient(k8s.CoreV1Api);
    const res = await api.patchNode(
      name,
      patch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { headers: { 'Content-Type': 'application/merge-patch+json' } }
    );
    return res.body;
  }

  private async listClusterNodes(clusterId: string): Promise<k8s.V1Node[]> {
    if (clusterId === HOME_CLUSTER) return this.k8s.listClusterNodes();
    const api = this.registry.require(clusterId).makeApiClient(k8s.CoreV1Api);
    const res = await api.listNode();
    return res.body.items;
  }

  /**
   * Map the namespaces a set of pods live in to their owning organization.
   * Namespaces belong to a project directly or through one of its
   * environments; joining on Project.namespace alone drops every pod outside
   * the default environment out of the usage numbers.
   */
  private async namespaceOrgMap(namespaces: string[]) {
    type Org = { id: string; name: string; slug: string; avatarUrl: string | null };
    const nsToOrg = new Map<string, Org>();
    if (!namespaces.length) return nsToOrg;
    const orgSelect = { select: { id: true, name: true, slug: true, avatarUrl: true } };
    const [projects, environments] = await Promise.all([
      this.prisma.project.findMany({
        where: { namespace: { in: namespaces } },
        select: { namespace: true, organization: orgSelect }
      }),
      this.prisma.environment.findMany({
        where: { namespace: { in: namespaces } },
        select: { namespace: true, project: { select: { organization: orgSelect } } }
      })
    ]);
    for (const env of environments) nsToOrg.set(env.namespace, env.project.organization);
    for (const project of projects) nsToOrg.set(project.namespace, project.organization);
    return nsToOrg;
  }

  // Full reconcile against the live cluster. The node informer keeps the table
  // fresh in the steady state; this is the manual/forced-refresh path (and the
  // cold-start fallback when no informer is running).
  async syncFromCluster(clusterId?: string) {
    const targets = clusterId ? [clusterId] : this.registry.usableIds();
    let synced = 0;
    const clusters: { clusterId: string; synced: number; error?: string }[] = [];
    for (const id of targets) {
      let live: k8s.V1Node[];
      try {
        live = await this.listClusterNodes(id);
      } catch (err) {
        clusters.push({ clusterId: id, synced: 0, error: k8sErrorMessage(err) });
        continue;
      }
      for (const n of live) {
        const row = mapNodeToRow(n);
        if (row) await this.upsertNodeRow(row, new Date(), id);
      }
      synced += live.length;
      clusters.push({ clusterId: id, synced: live.length });
    }
    return { synced, clusters };
  }

  // Upsert a single node snapshot. Shared with the node informer so live-watch
  // events and manual reconcile write identical rows. Capacity is always
  // overwritten from the cluster (measured); admin caps live in updateNode.
  async upsertNodeRow(
    row: ReturnType<typeof mapNodeToRow>,
    seenAt = new Date(),
    clusterId: string = HOME_CLUSTER
  ) {
    if (!row) return;
    const previous = await this.prisma.node.findUnique({
      where: { clusterId_name: { clusterId, name: row.name } },
      select: { schedulable: true, taints: true }
    });
    await this.prisma.node.upsert({
      where: { clusterId_name: { clusterId, name: row.name } },
      create: {
        clusterId,
        name: row.name,
        labels: row.labels,
        taints: row.taints as unknown as Prisma.InputJsonValue,
        schedulable: row.schedulable,
        cpuCapacity: row.cpuCapacity,
        memoryCapacity: row.memoryCapacity,
        lastSeenAt: seenAt
      },
      update: {
        labels: row.labels,
        taints: row.taints as unknown as Prisma.InputJsonValue,
        schedulable: row.schedulable,
        cpuCapacity: row.cpuCapacity,
        memoryCapacity: row.memoryCapacity,
        lastSeenAt: seenAt
      }
    });
    const transitions = nodeTransitions(
      row.name,
      previous
        ? {
            schedulable: previous.schedulable,
            taints: (previous.taints as unknown as NodeTaint[] | null) ?? []
          }
        : null,
      { schedulable: row.schedulable, taints: row.taints }
    );
    if (transitions.length > 0) {
      await this.recordNodeTransitions(clusterId, row.name, transitions, seenAt);
    }
  }

  private async recordNodeTransitions(
    clusterId: string,
    nodeName: string,
    transitions: NodeTransition[],
    at: Date
  ) {
    const pods = await this.prisma.pod.findMany({
      where: { nodeName },
      select: { deploymentId: true, name: true, deployment: { select: { namespace: true } } }
    });
    const byDeployment = new Map<string, { namespace: string; pod: string }>();
    for (const pod of pods) {
      if ((await this.registry.clusterOf(pod.deployment.namespace)) !== clusterId) continue;
      if (!byDeployment.has(pod.deploymentId)) {
        byDeployment.set(pod.deploymentId, { namespace: pod.deployment.namespace, pod: pod.name });
      }
    }
    const keyNode = clusterId === HOME_CLUSTER ? nodeName : `${clusterId}/${nodeName}`;
    for (const t of transitions) {
      for (const [deploymentId, ref] of byDeployment) {
        const key = `node:${keyNode}:${t.reason}:${deploymentId}:${at.getTime()}`;
        await this.prisma.clusterEvent
          .upsert({
            where: { key },
            create: {
              key,
              deploymentId,
              namespace: ref.namespace,
              kind: 'node',
              reason: t.reason,
              objectName: ref.pod,
              nodeName,
              message: t.message,
              at,
              lastAt: at
            },
            update: {}
          })
          .catch(() => undefined);
      }
    }
  }

  // A node object was removed from the cluster. Drop the row; its per-org
  // assignments cascade away (schema onDelete: Cascade).
  async removeNodeByName(name: string, clusterId: string = HOME_CLUSTER) {
    await this.prisma.node.deleteMany({ where: { clusterId, name } });
  }

  async listNodes() {
    const nodes = await this.prisma.node.findMany({
      orderBy: [{ clusterId: 'asc' }, { name: 'asc' }],
      include: {
        _count: { select: { assignments: true } }
      }
    });
    const clusterIds = [...new Set(nodes.map((n) => n.clusterId))];
    const perNode = new Map<string, { cpuMilli: number; memBytes: number; pods: number }>();
    await Promise.all(
      clusterIds.map(async (clusterId) => {
        for (const p of await this.podUsage(clusterId)) {
          if (!p.nodeName) continue;
          const key = `${clusterId}/${p.nodeName}`;
          const cur = perNode.get(key) || { cpuMilli: 0, memBytes: 0, pods: 0 };
          cur.cpuMilli += p.cpuRequestMilli;
          cur.memBytes += p.memoryRequestBytes;
          cur.pods += 1;
          perNode.set(key, cur);
        }
      })
    );
    return nodes.map((n) => {
      const u = perNode.get(`${n.clusterId}/${n.name}`) || { cpuMilli: 0, memBytes: 0, pods: 0 };
      return {
        ...n,
        usage: {
          cpuMilli: u.cpuMilli,
          memoryBytes: u.memBytes,
          pods: u.pods
        }
      };
    });
  }

  async getNode(id: string) {
    const node = await this.prisma.node.findUnique({
      where: { id },
      include: {
        assignments: {
          include: {
            organization: { select: { id: true, name: true, slug: true, avatarUrl: true } }
          },
          orderBy: { createdAt: 'desc' }
        }
      }
    });
    if (!node) throw new NotFoundException('Node not found');

    const usage = await this.podUsage(node.clusterId);
    const onThisNode = usage.filter((p) => p.nodeName === node.name);
    // Aggregate per-org usage using the "leaf.project" or namespace label. Namespaces are per-project;
    // we join by project.namespace → project.organizationId.
    const namespaces = Array.from(new Set(onThisNode.map((p) => p.namespace)));
    const nsToOrg = await this.namespaceOrgMap(namespaces);
    const perOrg = new Map<string, { cpuMilli: number; memBytes: number; pods: number }>();
    for (const p of onThisNode) {
      const orgId = nsToOrg.get(p.namespace)?.id;
      if (!orgId) continue;
      const cur = perOrg.get(orgId) || { cpuMilli: 0, memBytes: 0, pods: 0 };
      cur.cpuMilli += p.cpuRequestMilli;
      cur.memBytes += p.memoryRequestBytes;
      cur.pods += 1;
      perOrg.set(orgId, cur);
    }

    return {
      ...node,
      usage: {
        cpuMilli: onThisNode.reduce((a, b) => a + b.cpuRequestMilli, 0),
        memoryBytes: onThisNode.reduce((a, b) => a + b.memoryRequestBytes, 0),
        pods: onThisNode.length
      },
      perOrgUsage: Array.from(perOrg.entries()).map(([orgId, u]) => ({ orgId, ...u }))
    };
  }

  async updateNode(
    id: string,
    data: {
      schedulable?: boolean;
      notes?: string | null;
      cpuCapacity?: string | null;
      memoryCapacity?: string | null;
    },
    actorEmail: string | null = null
  ) {
    const node = await this.prisma.node.findUnique({ where: { id } });
    if (!node) throw new NotFoundException('Node not found');
    if (data.schedulable !== undefined) {
      if (typeof data.schedulable !== 'boolean') {
        throw new BadRequestException('schedulable must be a boolean');
      }
      await this.setSchedulable(node, data.schedulable, actorEmail);
    }
    return this.prisma.node.update({
      where: { id },
      data: {
        ...(data.notes !== undefined && { notes: data.notes }),
        ...(data.cpuCapacity !== undefined && { cpuCapacity: data.cpuCapacity }),
        ...(data.memoryCapacity !== undefined && { memoryCapacity: data.memoryCapacity })
      }
    });
  }

  private async setSchedulable(
    node: { id: string; name: string; clusterId?: string },
    schedulable: boolean,
    actorEmail: string | null
  ) {
    const verb = schedulable ? 'uncordon' : 'cordon';
    const clusterId = node.clusterId ?? HOME_CLUSTER;
    let patched: k8s.V1Node;
    try {
      patched = await this.patchClusterNode(clusterId, node.name, {
        spec: { unschedulable: !schedulable }
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        `Couldn't ${verb} ${node.name}: ${k8sErrorMessage(error)}`,
        k8sHttpException(error)?.getStatus() ?? HttpStatus.BAD_GATEWAY
      );
    }
    await this.upsertNodeRow(mapNodeToRow(patched), new Date(), clusterId);
    void this.audit.log({
      action: schedulable ? 'node.uncordoned' : 'node.cordoned',
      actorEmail,
      targetType: 'node',
      targetId: node.id,
      targetLabel: node.name
    });
  }

  async upsertAssignment(nodeId: string, orgId: string, input: AssignmentInput) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId } });
    if (!node) throw new NotFoundException('Node not found');
    const org = await this.prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) throw new NotFoundException('Organization not found');

    if (input.cpuLimit && parseCpu(input.cpuLimit) <= 0) {
      throw new BadRequestException('Invalid cpuLimit');
    }
    if (input.memoryLimit && parseMemory(input.memoryLimit) <= 0) {
      throw new BadRequestException('Invalid memoryLimit');
    }

    return this.prisma.orgNodeAssignment.upsert({
      where: {
        organizationId_nodeId: { organizationId: orgId, nodeId }
      },
      create: {
        nodeId,
        organizationId: orgId,
        mode: input.mode ?? 'allow',
        cpuLimit: input.cpuLimit ?? null,
        memoryLimit: input.memoryLimit ?? null,
        maxServices: input.maxServices ?? null
      },
      update: {
        ...(input.mode !== undefined && { mode: input.mode }),
        ...(input.cpuLimit !== undefined && { cpuLimit: input.cpuLimit }),
        ...(input.memoryLimit !== undefined && { memoryLimit: input.memoryLimit }),
        ...(input.maxServices !== undefined && { maxServices: input.maxServices })
      }
    });
  }

  async deleteAssignment(nodeId: string, orgId: string) {
    await this.prisma.orgNodeAssignment.deleteMany({
      where: { nodeId, organizationId: orgId }
    });
    return { success: true };
  }

  // Org-wide usage summary across the cluster.
  async getUsageSummary() {
    const usage = (
      await Promise.all(
        this.registry
          .usableIds()
          .map(async (clusterId) =>
            (await this.podUsage(clusterId)).map((p) => ({ ...p, clusterId }))
          )
      )
    ).flat();
    const namespaces = Array.from(new Set(usage.map((p) => p.namespace)));
    const nsToOrg = await this.namespaceOrgMap(namespaces);

    const perOrg = new Map<
      string,
      {
        org: { id: string; name: string; slug: string; avatarUrl: string | null };
        cpuMilli: number;
        memBytes: number;
        pods: number;
        byNode: Map<
          string,
          { clusterId: string; nodeName: string; cpuMilli: number; memBytes: number; pods: number }
        >;
      }
    >();
    for (const p of usage) {
      const org = nsToOrg.get(p.namespace);
      if (!org) continue;
      let bucket = perOrg.get(org.id);
      if (!bucket) {
        bucket = { org, cpuMilli: 0, memBytes: 0, pods: 0, byNode: new Map() };
        perOrg.set(org.id, bucket);
      }
      bucket.cpuMilli += p.cpuRequestMilli;
      bucket.memBytes += p.memoryRequestBytes;
      bucket.pods += 1;
      if (p.nodeName) {
        const key = `${p.clusterId}/${p.nodeName}`;
        const cur = bucket.byNode.get(key) || {
          clusterId: p.clusterId,
          nodeName: p.nodeName,
          cpuMilli: 0,
          memBytes: 0,
          pods: 0
        };
        cur.cpuMilli += p.cpuRequestMilli;
        cur.memBytes += p.memoryRequestBytes;
        cur.pods += 1;
        bucket.byNode.set(key, cur);
      }
    }

    return Array.from(perOrg.values()).map((b) => ({
      organization: b.org,
      cpuMilli: b.cpuMilli,
      memoryBytes: b.memBytes,
      pods: b.pods,
      byNode: Array.from(b.byNode.values())
    }));
  }

  // Enforcement helper used by projects/k8s deploy path.
  // Returns { allowedNodes: string[] | null, deniedNodes: string[] }.
  // allowedNodes === null means no restriction.
  async getPlacementForOrg(
    organizationId: string,
    scope?: PlacementScope | null
  ): Promise<{
    allowedNodes: string[] | null;
    deniedNodes: string[];
    quotas: {
      nodeName: string;
      cpuLimitMilli: number | null;
      memoryLimitBytes: number | null;
      maxServices: number | null;
    }[];
  }> {
    const clusterId =
      (await this.clusterForScope({ organizationId, ...(scope ?? {}) })) ?? HOME_CLUSTER;
    const all = await this.prisma.orgNodeAssignment.findMany({
      where: { organizationId },
      include: { node: true }
    });
    const assignments = all.filter((a) => a.node.clusterId === clusterId);
    const allows = assignments.filter((a) => a.mode === 'allow');
    const denies = assignments.filter((a) => a.mode === 'deny');
    const allowedElsewhere = all.filter(
      (a) => a.mode === 'allow' && a.node.clusterId !== clusterId
    );
    if (allows.length === 0 && allowedElsewhere.length > 0) {
      const names = [...new Set(allowedElsewhere.map((a) => this.registry.name(a.node.clusterId)))];
      throw new ConflictException(
        `This organization is restricted to nodes on ${names.join(', ')}, and none of them are on ${this.registry.name(clusterId)}`
      );
    }
    return {
      allowedNodes: allows.length > 0 ? allows.map((a) => a.node.name) : null,
      deniedNodes: denies.map((a) => a.node.name),
      quotas: assignments.map((a) => ({
        nodeName: a.node.name,
        cpuLimitMilli: a.cpuLimit ? parseCpu(a.cpuLimit) : null,
        memoryLimitBytes: a.memoryLimit ? parseMemory(a.memoryLimit) : null,
        maxServices: a.maxServices
      }))
    };
  }

  // Resolve an assigned node pool into the placement primitives buildPlacement
  // consumes. Null pool id (or a deleted pool) yields null → no pool placement.
  async resolvePool(
    nodePoolId: string | null | undefined,
    scope?: PlacementScope | null
  ): Promise<PoolPlacement | null> {
    if (!nodePoolId) return null;
    const pool = await this.prisma.nodePool.findUnique({ where: { id: nodePoolId } });
    if (!pool) return null;
    if (pool.clusterId) {
      const clusterId = await this.clusterForScope(scope);
      if (!poolAppliesToCluster(pool.clusterId, clusterId)) {
        this.logger.warn(
          `node pool ${pool.slug} is bound to cluster ${pool.clusterId} but the workload runs on ${clusterId ?? 'an unknown cluster'}; placing it without the pool`
        );
        return null;
      }
    }
    return {
      nodeSelector: (pool.nodeSelector as unknown as PoolPlacement['nodeSelector']) ?? [],
      tolerations: (pool.tolerations as unknown as PoolPlacement['tolerations']) ?? [],
      affinityMode: pool.affinityMode
    };
  }

  // Normalize a stored placementOverride JSON blob into a typed override.
  toPlacementOverride(raw: unknown): PlacementOverride | null {
    if (!raw || typeof raw !== 'object') return null;
    return raw as PlacementOverride;
  }

  // Replace a node's taints (spec.taints). The informer reflects the result
  // back into the DB, so we don't dual-write the row here.
  async setNodeTaints(id: string, taints: NodeTaint[], actorEmail: string | null = null) {
    const node = await this.prisma.node.findUnique({ where: { id } });
    if (!node) throw new NotFoundException('Node not found');
    if (!Array.isArray(taints)) throw new BadRequestException('taints must be an array');
    const clean = taints.map((t) => {
      if (!t?.key) throw new BadRequestException('each taint needs a key');
      if (!t.effect || !TAINT_EFFECTS.has(t.effect)) {
        throw new BadRequestException(
          `taint effect must be one of ${[...TAINT_EFFECTS].join(', ')}`
        );
      }
      return { key: t.key, ...(t.value ? { value: t.value } : {}), effect: t.effect };
    });
    await this.patchClusterNode(node.clusterId, node.name, { spec: { taints: clean } });
    void this.audit.log({
      action: 'node.taints.updated',
      actorEmail,
      targetType: 'node',
      targetId: node.id,
      targetLabel: node.name,
      metadata: {
        taints:
          clean.map((t) => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`).join(', ') || null
      }
    });
    return { success: true };
  }

  // Merge-patch node labels. A null value removes that label key.
  async setNodeLabels(id: string, labels: Record<string, string | null>) {
    const node = await this.prisma.node.findUnique({ where: { id } });
    if (!node) throw new NotFoundException('Node not found');
    if (!labels || typeof labels !== 'object')
      throw new BadRequestException('labels must be an object');
    await this.patchClusterNode(node.clusterId, node.name, { metadata: { labels } });
    return { success: true };
  }

  // Authorization gate for assigning a node pool / raw override to a workload.
  // Superadmins may set anything; tenants may only pick a userSelectable pool,
  // and only when the instance opted into userspace scheduling.
  async assertPoolAssignable(
    input: {
      nodePoolId?: string | null;
      placementOverride?: unknown;
      userId: string;
    } & PlacementScope
  ) {
    const { nodePoolId, placementOverride, userId } = input;
    if (await this.authz.isUnrestrictedSuperAdmin(userId)) {
      await this.assertPoolOnCluster(nodePoolId, input);
      if (placementChanges(input)) await this.assertOrgPlaceable(input);
      return;
    }
    if (placementOverride != null) {
      throw new ForbiddenException('placementOverride can only be set by superadmins');
    }
    if (!nodePoolId) {
      if (placementChanges(input)) await this.assertOrgPlaceable(input);
      return;
    }
    if (!(await this.settings.isUserspaceSchedulingEnabled())) {
      throw new ForbiddenException("Node pool selection isn't enabled on this instance");
    }
    const pool = await this.prisma.nodePool.findUnique({
      where: { id: nodePoolId },
      select: { userSelectable: true }
    });
    if (!pool) throw new NotFoundException('Node pool not found');
    if (!pool.userSelectable) {
      throw new ForbiddenException("That node pool isn't available for selection");
    }
    await this.assertPoolOnCluster(nodePoolId, input);
    await this.assertOrgPlaceable(input);
  }

  async projectScope(projectId: string): Promise<PlacementScope> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { namespace: true, organizationId: true }
    });
    if (!project) throw new NotFoundException('Project not found');
    return { namespace: project.namespace, organizationId: project.organizationId };
  }

  async assertOrgPlaceable(scope: PlacementScope) {
    if (!scope.organizationId) return;
    await this.getPlacementForOrg(scope.organizationId, scope);
  }

  private async assertPoolOnCluster(nodePoolId: string | null | undefined, scope: PlacementScope) {
    if (!nodePoolId) return;
    const pool = await this.prisma.nodePool.findUnique({
      where: { id: nodePoolId },
      select: { clusterId: true }
    });
    if (!pool?.clusterId) return;
    const clusterId = await this.clusterForScope(scope);
    if (poolAppliesToCluster(pool.clusterId, clusterId)) return;
    throw new BadRequestException(
      clusterId
        ? `That node pool only applies on cluster ${this.registry.name(pool.clusterId)}, and this workload runs on ${this.registry.name(clusterId)}`
        : `That node pool only applies on cluster ${this.registry.name(pool.clusterId)}`
    );
  }
}

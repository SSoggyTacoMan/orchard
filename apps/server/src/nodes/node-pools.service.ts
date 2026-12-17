import {
  Injectable,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException
} from '@nestjs/common';
import { Prisma, NodePoolAffinityMode } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ClusterRegistryService, HOME_CLUSTER } from '../kubernetes/cluster-registry.service';
import { AuthorizationService } from '../auth/authorization.service';
import { requestAuthStorage } from '../auth/request-context';

const SELECTOR_OPERATORS = new Set(['In', 'NotIn', 'Exists', 'DoesNotExist', 'Gt', 'Lt']);
const TOLERATION_OPERATORS = new Set(['Exists', 'Equal']);
const TAINT_EFFECTS = new Set(['NoSchedule', 'PreferNoSchedule', 'NoExecute']);

export interface NodePoolInput {
  name?: string;
  description?: string | null;
  nodeSelector?: unknown;
  tolerations?: unknown;
  affinityMode?: NodePoolAffinityMode;
  userSelectable?: boolean;
  clusterId?: string | null;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

// Validate a nodeSelector as an array of k8s matchExpressions.
function validateNodeSelector(raw: unknown): Prisma.InputJsonValue {
  if (raw == null) return [];
  if (!Array.isArray(raw))
    throw new BadRequestException('nodeSelector must be an array of match expressions');
  for (const expr of raw) {
    if (!expr || typeof expr !== 'object')
      throw new BadRequestException('Invalid nodeSelector expression');
    const e = expr as Record<string, unknown>;
    if (typeof e.key !== 'string' || !e.key)
      throw new BadRequestException('nodeSelector expression needs a key');
    if (typeof e.operator !== 'string' || !SELECTOR_OPERATORS.has(e.operator)) {
      throw new BadRequestException(
        `nodeSelector operator must be one of ${[...SELECTOR_OPERATORS].join(', ')}`
      );
    }
    if (e.values != null && !Array.isArray(e.values))
      throw new BadRequestException('nodeSelector values must be an array');
  }
  return raw as Prisma.InputJsonValue;
}

// Validate tolerations as an array of k8s tolerations.
function validateTolerations(raw: unknown): Prisma.InputJsonValue {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new BadRequestException('tolerations must be an array');
  for (const tol of raw) {
    if (!tol || typeof tol !== 'object') throw new BadRequestException('Invalid toleration');
    const t = tol as Record<string, unknown>;
    if (
      t.operator != null &&
      (typeof t.operator !== 'string' || !TOLERATION_OPERATORS.has(t.operator))
    ) {
      throw new BadRequestException('toleration operator must be Exists or Equal');
    }
    if (t.effect != null && (typeof t.effect !== 'string' || !TAINT_EFFECTS.has(t.effect))) {
      throw new BadRequestException(
        `toleration effect must be one of ${[...TAINT_EFFECTS].join(', ')}`
      );
    }
    if (t.key != null && typeof t.key !== 'string')
      throw new BadRequestException('toleration key must be a string');
  }
  return raw as Prisma.InputJsonValue;
}

@Injectable()
export class NodePoolsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly authz?: AuthorizationService,
    @Optional() private readonly registry?: ClusterRegistryService
  ) {}

  async callerClusters(userId: string, projectId?: string | null): Promise<string[]> {
    if (projectId) {
      await this.authz!.requireProjectView(projectId, userId);
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: {
          organizationId: true,
          environments: { select: { clusterId: true } }
        }
      });
      if (!project) return [];
      const stamped = [...new Set(project.environments.map((e) => e.clusterId))];
      if (stamped.length > 0) return stamped;
      return [await this.registry!.clusterForOrg(project.organizationId)];
    }
    const sessionOrg = requestAuthStorage.getStore()?.sessionOrgId;
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId, ...(sessionOrg ? { organizationId: sessionOrg } : {}) },
      select: { organizationId: true }
    });
    const ids = await Promise.all(
      memberships.map((m) => this.registry!.clusterForOrg(m.organizationId))
    );
    return [...new Set(ids)];
  }

  private async validateClusterId(raw: unknown): Promise<string | null> {
    if (raw == null || raw === '') return null;
    if (typeof raw !== 'string') throw new BadRequestException('clusterId must be a string');
    const cluster = await this.prisma.cluster.findUnique({
      where: { id: raw },
      select: { id: true }
    });
    if (!cluster) throw new BadRequestException(`Unknown cluster "${raw}"`);
    return cluster.id;
  }

  private async assertNoWorkloadsElsewhere(poolId: string, clusterId: string) {
    const elsewhere = {
      nodePoolId: poolId,
      OR: [
        { environment: { clusterId: { not: clusterId } } },
        ...(clusterId === HOME_CLUSTER ? [] : [{ environmentId: null }])
      ]
    };
    const [deployments, jobs, databases] = await Promise.all([
      this.prisma.deployment.count({ where: elsewhere }),
      this.prisma.job.count({ where: elsewhere }),
      this.prisma.database.count({ where: elsewhere })
    ]);
    const total = deployments + jobs + databases;
    if (total > 0) {
      throw new ConflictException(
        `${total} workload${total === 1 ? '' : 's'} on other clusters would lose this pool. Move ${total === 1 ? 'it' : 'them'} off the pool before binding it to cluster ${clusterId}.`
      );
    }
  }

  // Full detail for superadmins, including how many workloads reference each pool.
  async list() {
    return this.prisma.nodePool.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { deployments: true, jobs: true, databases: true } } }
    });
  }

  // Trimmed, safe projection for tenants: friendly names only, no raw
  // selectors/taints. Only pools the superadmin opted into userspace.
  async listSelectable(clusterIds: string[]) {
    return this.prisma.nodePool.findMany({
      where: {
        userSelectable: true,
        OR: [{ clusterId: null }, ...(clusterIds.length ? [{ clusterId: { in: clusterIds } }] : [])]
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true, description: true }
    });
  }

  async get(id: string) {
    const pool = await this.prisma.nodePool.findUnique({
      where: { id },
      include: { _count: { select: { deployments: true, jobs: true, databases: true } } }
    });
    if (!pool) throw new NotFoundException('Node pool not found');
    return pool;
  }

  async create(input: NodePoolInput) {
    const name = (input.name ?? '').trim();
    if (!name) throw new BadRequestException('name is required');
    const slug = slugify(name);
    if (!slug) throw new BadRequestException('name must contain alphanumeric characters');
    const existing = await this.prisma.nodePool.findUnique({ where: { slug } });
    if (existing) throw new BadRequestException(`A node pool with slug "${slug}" already exists`);
    return this.prisma.nodePool.create({
      data: {
        name,
        slug,
        description: input.description ?? null,
        nodeSelector: validateNodeSelector(input.nodeSelector),
        tolerations: validateTolerations(input.tolerations),
        affinityMode: input.affinityMode ?? 'preferred',
        userSelectable: input.userSelectable ?? false,
        clusterId: await this.validateClusterId(input.clusterId)
      }
    });
  }

  async update(id: string, input: NodePoolInput) {
    const pool = await this.prisma.nodePool.findUnique({ where: { id } });
    if (!pool) throw new NotFoundException('Node pool not found');
    const data: Prisma.NodePoolUpdateInput = {};
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new BadRequestException("name can't be empty");
      data.name = name;
    }
    if (input.description !== undefined) data.description = input.description;
    if (input.nodeSelector !== undefined)
      data.nodeSelector = validateNodeSelector(input.nodeSelector);
    if (input.tolerations !== undefined) data.tolerations = validateTolerations(input.tolerations);
    if (input.affinityMode !== undefined) data.affinityMode = input.affinityMode;
    if (input.userSelectable !== undefined) data.userSelectable = input.userSelectable;
    if (input.clusterId !== undefined) {
      const clusterId = await this.validateClusterId(input.clusterId);
      if (clusterId && clusterId !== pool.clusterId) {
        await this.assertNoWorkloadsElsewhere(id, clusterId);
      }
      data.cluster = clusterId ? { connect: { id: clusterId } } : { disconnect: true };
    }
    return this.prisma.nodePool.update({ where: { id }, data });
  }

  async remove(id: string) {
    const pool = await this.prisma.nodePool.findUnique({ where: { id } });
    if (!pool) throw new NotFoundException('Node pool not found');
    // Workload FKs are onDelete: SetNull, so assigned workloads simply revert
    // to default scheduling on their next deploy.
    await this.prisma.nodePool.delete({ where: { id } });
    return { success: true };
  }
}

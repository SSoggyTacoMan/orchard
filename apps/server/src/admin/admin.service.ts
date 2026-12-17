import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from '@nestjs/common';
import { InstanceSettingsService } from '../instance-settings/instance-settings.service';
import { Prisma } from '@prisma/client';
import { randomBytes, createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthorizationService } from '../auth/authorization.service';
import { ACCOUNT_SCOPE } from '../users/account-scope';
import { UsersService } from '../users/users.service';
import { ModuleRef } from '@nestjs/core';
import { ClusterRegistryService } from '../kubernetes/cluster-registry.service';
import {
  assertClustersReachableForDelete,
  namespaceClusters
} from '../projects/namespace-delete-guard';
import type { ProjectsService as ProjectsServiceType } from '../projects/projects.service';
import {
  defaultClusterIdFrom,
  isPlaceableRow,
  lockOrgForMove,
  placeabilityError
} from '../clusters/cluster-placement';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly authz: AuthorizationService,
    private readonly settings: InstanceSettingsService,
    private readonly users: UsersService,
    private readonly registry: ClusterRegistryService,
    private readonly moduleRef: ModuleRef
  ) {}

  async getStats() {
    const [userCount, orgCount, projectCount, deploymentCount] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.organization.count(),
      this.prisma.project.count(),
      this.prisma.deployment.count()
    ]);

    return { userCount, orgCount, projectCount, deploymentCount };
  }

  async getAllUsers(page = 1, limit = 20, search?: string) {
    const where: Prisma.UserWhereInput = search
      ? {
          OR: [
            { email: { contains: search, mode: 'insensitive' } },
            { username: { contains: search, mode: 'insensitive' } },
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } }
          ]
        }
      : {};

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          email: true,
          username: true,
          firstName: true,
          lastName: true,
          imageUrl: true,
          isSuperAdmin: true,
          createdAt: true,
          disabledAt: true,
          homeOrganizationId: true,
          _count: {
            select: {
              organizationMembers: true,
              projectMembers: true
            }
          }
        }
      }),
      this.prisma.user.count({ where })
    ]);

    return {
      users,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  async getUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        imageUrl: true,
        isSuperAdmin: true,
        createdAt: true,
        updatedAt: true,
        organizationMembers: {
          include: { organization: { select: { id: true, name: true, slug: true } } }
        },
        projectMembers: {
          include: {
            project: { select: { id: true, name: true, slug: true } },
            role: { select: { name: true } }
          }
        }
      }
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  async updateUser(
    userId: string,
    requesterId: string,
    data: {
      firstName?: string;
      lastName?: string;
      isSuperAdmin?: boolean;
    }
  ) {
    if (data.isSuperAdmin === false && userId === requesterId) {
      throw new ForbiddenException("You can't remove your own superadmin status");
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.firstName !== undefined && { firstName: data.firstName }),
        ...(data.lastName !== undefined && { lastName: data.lastName }),
        ...(data.isSuperAdmin !== undefined && { isSuperAdmin: data.isSuperAdmin })
      },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        isSuperAdmin: true
      }
    });

    if (data.isSuperAdmin !== undefined && data.isSuperAdmin !== user.isSuperAdmin) {
      this.authz.invalidateSuperAdmin(userId);
      void this.audit.log({
        action: data.isSuperAdmin ? 'user.superadmin.granted' : 'user.superadmin.revoked',
        actorUserId: requesterId,
        targetType: 'user',
        targetId: userId,
        targetLabel: user.email
      });
    }

    return updated;
  }

  async setUserDisabled(userId: string, requesterId: string, disabled: boolean, reason?: string) {
    if (userId === requesterId) {
      throw new ForbiddenException("You can't turn off your own account");
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (disabled && user.isSuperAdmin) {
      const others = await this.prisma.user.count({
        where: { isSuperAdmin: true, disabledAt: null, id: { not: userId } }
      });
      if (others === 0) throw new ForbiddenException("You can't turn off the last superadmin");
    }
    await this.users.setDisabled(userId, disabled, reason);
    void this.audit.log({
      action: disabled ? 'user.disabled' : 'user.enabled',
      actorUserId: requesterId,
      targetType: 'user',
      targetId: userId,
      targetLabel: user.email
    });
    return { success: true, disabled };
  }

  async deleteUser(userId: string, requesterId: string) {
    if (userId === requesterId) {
      throw new ForbiddenException("You can't delete your own account");
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    await this.prisma.user.delete({ where: { id: userId } });

    void this.audit.log({
      action: 'user.deleted',
      actorUserId: requesterId,
      targetType: 'user',
      targetId: userId,
      targetLabel: user.email
    });

    return { success: true };
  }

  async getAllOrganizations(page = 1, limit = 20, search?: string) {
    const where: Prisma.OrganizationWhereInput = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { slug: { contains: search, mode: 'insensitive' } }
          ]
        }
      : {};

    const [organizations, total] = await Promise.all([
      this.prisma.organization.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          slug: true,
          description: true,
          avatarUrl: true,
          plan: true,
          clusterId: true,
          createdAt: true,
          creator: {
            select: { id: true, email: true, username: true, firstName: true, lastName: true }
          },
          _count: {
            select: {
              members: true,
              projects: true
            }
          }
        }
      }),
      this.prisma.organization.count({ where })
    ]);

    return {
      organizations,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  async createOrganization(
    data: {
      name: string;
      slug: string;
      description?: string;
      avatarUrl?: string;
      plan?: string;
      primaryOwnerEmail?: string;
    },
    inviterId?: string,
    options: { applyDefaultCaps?: boolean } = {}
  ) {
    let primaryOwnerId: string | undefined;

    if (data.primaryOwnerEmail?.trim()) {
      const email = data.primaryOwnerEmail.trim().toLowerCase();
      const user = await this.prisma.user.findFirst({
        where: { emailScope: ACCOUNT_SCOPE, email: { equals: email, mode: 'insensitive' } }
      });
      if (user) {
        primaryOwnerId = user.id;
      }
    }

    const org = await this.prisma.organization.create({
      data: {
        name: data.name,
        slug: data.slug,
        description: data.description,
        avatarUrl: data.avatarUrl,
        plan: data.plan,
        createdBy: primaryOwnerId,
        clusterId: await defaultClusterIdFrom(this.prisma),
        ...(options.applyDefaultCaps === false ? {} : await this.settings.getNewOrgCaps())
      }
    });

    void this.audit.log({
      action: 'org.created',
      actorUserId: inviterId ?? null,
      organizationId: org.id,
      targetType: 'organization',
      targetId: org.id,
      targetLabel: org.name,
      metadata: { slug: org.slug, plan: org.plan ?? null, clusterId: org.clusterId }
    });

    if (primaryOwnerId) {
      await this.prisma.organizationMember.create({
        data: {
          organizationId: org.id,
          userId: primaryOwnerId,
          role: 'owner'
        }
      });
      void this.audit.log({
        action: 'org.member.added',
        actorUserId: inviterId ?? null,
        organizationId: org.id,
        targetType: 'user',
        targetId: primaryOwnerId,
        metadata: { role: 'owner', via: 'admin_create' }
      });
      return { organization: org };
    }

    if (data.primaryOwnerEmail?.trim() && inviterId) {
      const email = data.primaryOwnerEmail.trim().toLowerCase();
      const token = randomBytes(32).toString('hex');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + 7);
      await this.prisma.organizationInvitation.create({
        data: {
          organizationId: org.id,
          email,
          role: 'owner',
          token: null,
          tokenHash,
          invitedBy: inviterId,
          expiresAt
        }
      });
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      const inviteLink = `${frontendUrl}/invite/${token}`;
      return { organization: org, inviteLink };
    }

    return { organization: org };
  }

  async updateOrganization(
    orgId: string,
    data: { name?: string; description?: string; clusterId?: string },
    actorUserId?: string | null
  ) {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      omit: { backupR2AccessKey: false, backupR2SecretKey: false }
    });
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    const { updated, clusterId, previousClusterId } = await this.prisma.$transaction(async (tx) => {
      if (!(await lockOrgForMove(tx, orgId))) {
        throw new NotFoundException('Organization not found');
      }
      const locked = await tx.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: { clusterId: true }
      });
      const clusterId =
        data.clusterId !== undefined && data.clusterId !== locked.clusterId
          ? await this.validateOrgCluster(tx, orgId, data.clusterId)
          : undefined;
      const updated = await tx.organization.update({
        where: { id: orgId },
        omit: { backupR2AccessKey: false, backupR2SecretKey: false },
        data: {
          ...(data.name !== undefined && { name: data.name }),
          ...(data.description !== undefined && { description: data.description }),
          ...(clusterId !== undefined && { clusterId })
        }
      });
      return { updated, clusterId, previousClusterId: locked.clusterId };
    });

    const meta: Record<string, [unknown, unknown]> = {};
    if (data.name !== undefined && data.name !== org.name) meta.name = [org.name, data.name];
    if (data.description !== undefined && data.description !== org.description)
      meta.description = [org.description, data.description];
    if (clusterId !== undefined) meta.clusterId = [previousClusterId, clusterId];
    if (Object.keys(meta).length) {
      void this.audit.log({
        action: 'org.updated',
        actorUserId: actorUserId ?? null,
        organizationId: orgId,
        targetType: 'organization',
        targetId: orgId,
        targetLabel: updated.name,
        metadata: meta
      });
    }

    // Backup credentials are write-only over the API.
    const { backupR2AccessKey, backupR2SecretKey, ...safe } = updated as any;
    return {
      ...safe,
      backupR2AccessKeyConfigured: Boolean(backupR2AccessKey),
      backupR2SecretKeyConfigured: Boolean(backupR2SecretKey)
    };
  }

  private async validateOrgCluster(
    tx: Prisma.TransactionClient,
    orgId: string,
    raw: unknown
  ): Promise<string> {
    if (typeof raw !== 'string' || !raw)
      throw new BadRequestException('clusterId must be a cluster id');
    const cluster = await tx.cluster.findUnique({
      where: { id: raw },
      select: { id: true, name: true, status: true, statusMessage: true, settings: true }
    });
    if (!cluster) throw new BadRequestException('Unknown cluster');
    if (!isPlaceableRow(cluster, Boolean(this.registry.home()))) {
      throw new ConflictException(
        `${placeabilityError(cluster)} Organizations can only be placed on a ready cluster.`
      );
    }
    const elsewhere = await tx.environment.findFirst({
      where: { project: { organizationId: orgId }, clusterId: { not: cluster.id } },
      select: { clusterId: true }
    });
    if (elsewhere) {
      const count = await tx.environment.count({
        where: { project: { organizationId: orgId }, clusterId: elsewhere.clusterId }
      });
      throw new ConflictException(
        `This org has ${count} environment${count === 1 ? '' : 's'} on ${this.registry.name(elsewhere.clusterId)}; moving orgs between clusters is not supported yet.`
      );
    }
    return cluster.id;
  }

  async deleteOrganization(orgId: string, actorUserId: string | null = null) {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      omit: { backupR2AccessKey: false, backupR2SecretKey: false }
    });
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    const projects = await this.prisma.project.findMany({
      where: { organizationId: orgId },
      select: {
        id: true,
        namespace: true,
        environments: { select: { namespace: true, clusterId: true } }
      }
    });
    const clusterIds: string[] = [];
    for (const project of projects) {
      clusterIds.push(
        ...(await namespaceClusters(
          this.registry,
          [project.namespace, ...project.environments.map((env) => env.namespace)],
          project.environments
        ))
      );
    }
    assertClustersReachableForDelete(this.registry, clusterIds, `the ${org.name} organization`);

    if (projects.length > 0) {
      const { ProjectsService } = await import('../projects/projects.service.js');
      const projectsService: ProjectsServiceType = this.moduleRef.get(ProjectsService, {
        strict: false
      });
      for (const project of projects) {
        await projectsService.deleteProjectForOrganizationDelete(project.id, actorUserId);
      }
    }

    await this.prisma.$transaction(async (tx) => {
      const left = await tx.project.findFirst({
        where: { organizationId: orgId },
        select: { name: true }
      });
      if (left) {
        throw new ConflictException(
          `The ${left.name} project was created while this organization was being deleted. Try deleting it again.`
        );
      }
      await tx.organization.delete({ where: { id: orgId } });
    });

    // Log to global ledger only (organizationId is null because the org no longer exists / cascade safety).
    void this.audit.log({
      action: 'org.deleted',
      actorUserId: actorUserId ?? undefined,
      targetType: 'organization',
      targetId: orgId,
      targetLabel: org.name,
      metadata: { slug: org.slug }
    });

    return { success: true };
  }
}

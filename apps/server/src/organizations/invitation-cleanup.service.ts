import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { GLOBAL_LEADER_LEASE, LeaseService } from '../coordination/lease.service';
import { PrismaService } from '../prisma/prisma.service';

export const INVITATION_CLEANUP_MS = 10 * 60 * 1000;
export const INVITATION_CLEANUP_BATCH = 1000;
export const INVITATION_CLEANUP_MAX_BATCHES = 20;

@Injectable()
export class InvitationCleanupService {
  private readonly logger = new Logger(InvitationCleanupService.name);

  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly lease: LeaseService
  ) {}

  @Interval(INVITATION_CLEANUP_MS)
  async tick(): Promise<void> {
    if (!this.lease.canCoordinate || !this.lease.isHolder(GLOBAL_LEADER_LEASE) || this.running) {
      return;
    }
    this.running = true;
    try {
      await this.cleanupExpired();
    } catch (err: any) {
      this.logger.warn(`invitation cleanup failed: ${err?.message ?? err}`);
    } finally {
      this.running = false;
    }
  }

  async cleanupExpired(now = new Date()): Promise<number> {
    let total = 0;
    for (let i = 0; i < INVITATION_CLEANUP_MAX_BATCHES; i++) {
      const stale = await this.prisma.organizationInvitation.findMany({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take: INVITATION_CLEANUP_BATCH
      });
      if (stale.length === 0) break;
      const result = await this.prisma.organizationInvitation.deleteMany({
        where: { id: { in: stale.map((row) => row.id) }, expiresAt: { lt: now } }
      });
      total += result.count;
      if (stale.length < INVITATION_CLEANUP_BATCH) break;
    }
    return total;
  }
}

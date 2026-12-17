import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { LeaderElectionService } from '../events/leader-election.service';
import { EdgeService } from './edge.service';

export const EDGE_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

@Injectable()
export class EdgeRefreshService {
  private readonly logger = new Logger(EdgeRefreshService.name);

  private running = false;

  constructor(
    private readonly edge: EdgeService,
    private readonly leader: LeaderElectionService
  ) {}

  @Interval(EDGE_REFRESH_INTERVAL_MS)
  async tick(): Promise<void> {
    if (!this.leader.isLeader() || this.running) return;
    this.running = true;
    try {
      const result = await this.edge.refreshAll();
      if (result?.checked) this.logger.debug(`edge detection checked ${result.checked} domain(s)`);
    } catch (e) {
      this.logger.warn(`edge detection failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}

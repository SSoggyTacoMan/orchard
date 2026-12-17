import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { ApplyModule } from '../apply/apply.module';
import { KubernetesModule } from '../kubernetes/kubernetes.module';
import { EdgeCloudflareClient } from './cloudflare.client';
import { CloudflareEdge } from './cloudflare-edge';
import { EdgeAdminController } from './edge-admin.controller';
import { EdgeController } from './edge.controller';
import { EdgeProbeService } from './edge-probe.service';
import { EdgeRefreshService } from './edge-refresh.service';
import { EdgeService } from './edge.service';
import { EdgeSyncService } from './edge-sync.service';
import { EdgeEvents } from './edge-events';
import { EdgeVercelClient } from './vercel.client';
import { EdgeVercelSync } from './edge-vercel-sync.service';

@Module({
  imports: [AuthModule, UsersModule, ApplyModule, KubernetesModule],
  controllers: [EdgeController, EdgeAdminController],
  providers: [
    EdgeEvents,
    EdgeVercelClient,
    EdgeVercelSync,
    EdgeCloudflareClient,
    CloudflareEdge,
    EdgeSyncService,
    EdgeProbeService,
    EdgeService,
    EdgeRefreshService
  ],
  exports: [EdgeService]
})
export class EdgeModule {}

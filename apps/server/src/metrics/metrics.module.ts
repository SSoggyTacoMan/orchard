import { Module } from '@nestjs/common';
import { MetricsService } from './metrics.service';
import { VictoriaMetricsService } from './victoria-metrics.service';
import { SignalPresenceService } from './signal-presence.service';
import { StoreScopeService } from './store-scope.service';
import { MetricsController } from './metrics.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { KubernetesModule } from '../kubernetes/kubernetes.module';

@Module({
  imports: [PrismaModule, OrganizationsModule, KubernetesModule],
  providers: [MetricsService, VictoriaMetricsService, SignalPresenceService, StoreScopeService],
  controllers: [MetricsController],
  exports: [MetricsService, VictoriaMetricsService, SignalPresenceService, StoreScopeService]
})
export class MetricsModule {}

import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { KubernetesModule } from '../kubernetes/kubernetes.module';
import { DoctorModule } from '../doctor/doctor.module';
import { ClustersController } from './clusters.controller';
import { ClustersService } from './clusters.service';
import { ClusterHealthService } from './cluster-health.service';
import { ClusterProbeService } from './cluster-probe.service';

@Module({
  imports: [PrismaModule, AuthModule, KubernetesModule, DoctorModule],
  controllers: [ClustersController],
  providers: [ClustersService, ClusterHealthService, ClusterProbeService],
  exports: [ClustersService, ClusterHealthService]
})
export class ClustersModule {}

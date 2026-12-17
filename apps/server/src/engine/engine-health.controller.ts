import { Controller, Get, Req } from '@nestjs/common';
import { Auth } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { EngineService } from './engine.service';
import { holdsSuperAdminPower, requestAuthStorage } from '../auth/request-context';
import { HOME_CLUSTER } from '../kubernetes/cluster-registry.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Auth()
@Controller('engine')
export class EngineHealthController {
  constructor(
    private readonly mirror: EngineService,
    private readonly prisma: PrismaService
  ) {}

  private async isSuperAdmin(req: any): Promise<boolean> {
    const sub = req?.user?.sub as string | undefined;
    if (!sub || !holdsSuperAdminPower(requestAuthStorage.getStore())) return false;
    const user = await this.prisma.user.findFirst({
      where: { OR: [...(UUID_RE.test(sub) ? [{ id: sub }] : []), { externalAuthId: sub }] },
      select: { isSuperAdmin: true }
    });
    return Boolean(user?.isSuperAdmin);
  }

  private async clustersOf(req: any): Promise<Set<string>> {
    const clusters = new Set<string>([HOME_CLUSTER]);
    const sub = req?.user?.sub as string | undefined;
    if (!sub) return clusters;
    const envs = await this.prisma.environment.findMany({
      where: {
        project: {
          organization: {
            members: {
              some: {
                user: {
                  OR: [...(UUID_RE.test(sub) ? [{ id: sub }] : []), { externalAuthId: sub }]
                }
              }
            }
          }
        }
      },
      select: { clusterId: true },
      distinct: ['clusterId']
    });
    for (const env of envs) clusters.add(env.clusterId);
    return clusters;
  }

  @Get('health')
  async health(@Req() req: any) {
    const full = await this.mirror.health();
    if (await this.isSuperAdmin(req)) return full;
    const staleClusters = new Set(
      full.shards.filter((s) => s.stale).map((s) => s.cluster ?? HOME_CLUSTER)
    );
    const stale =
      staleClusters.size > 0 &&
      (staleClusters.has(HOME_CLUSTER) ||
        [...(await this.clustersOf(req))].some((id) => staleClusters.has(id)));
    return {
      shards: [{ shard: 'cluster', holder: null, stale }],
      replicas: [] as string[],
      undelivered: 0
    };
  }
}

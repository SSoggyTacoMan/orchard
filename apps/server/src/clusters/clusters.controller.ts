import { Body, Controller, Delete, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { SuperAdmin } from '../auth/decorators';
import { ClustersService } from './clusters.service';
import type { CreateClusterBody, UpdateClusterBody } from './dto/cluster.dto';

function actorOf(req: any): string | null {
  return (req?.auth?.userId ?? null) as string | null;
}

@SuperAdmin()
@Controller('admin/clusters')
export class ClustersController {
  constructor(private readonly clusters: ClustersService) {}

  @Get()
  async list() {
    return this.clusters.list();
  }

  @Post()
  async create(@Body() body: CreateClusterBody, @Req() req: any) {
    return this.clusters.create(body, actorOf(req));
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return this.clusters.get(id);
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: UpdateClusterBody, @Req() req: any) {
    return this.clusters.update(id, body, actorOf(req));
  }

  @Post(':id/default')
  async makeDefault(@Param('id') id: string, @Req() req: any) {
    return this.clusters.makeDefault(id, actorOf(req));
  }

  @Post(':id/disable')
  async disable(@Param('id') id: string, @Req() req: any) {
    return this.clusters.disable(id, actorOf(req));
  }

  @Post(':id/enable')
  async enable(@Param('id') id: string, @Req() req: any) {
    return this.clusters.enable(id, actorOf(req));
  }

  @Post(':id/test')
  async test(@Param('id') id: string) {
    return this.clusters.test(id);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    return this.clusters.remove(id, actorOf(req));
  }
}

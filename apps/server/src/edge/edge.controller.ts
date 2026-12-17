import { Body, Controller, Get, Param, Post, Put, Request } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Auth } from '../auth/decorators';
import { EdgeService } from './edge.service';

function who(req: any) {
  return {
    email: req.user.email,
    username: req.user.username,
    firstName: req.user.firstName,
    lastName: req.user.lastName,
    imageUrl: req.user.imageUrl
  };
}

@Auth()
@Controller('deployments/:id/edge')
export class EdgeController {
  constructor(private readonly edge: EdgeService) {}

  @Get()
  async get(@Param('id') id: string, @Request() req) {
    return this.edge.forDeployment(id, req.user.sub, who(req));
  }

  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  @Post('check')
  async check(@Param('id') id: string, @Request() req) {
    return this.edge.check(id, req.user.sub, who(req));
  }

  @Put('presets')
  async presets(@Param('id') id: string, @Body() body: unknown, @Request() req) {
    return this.edge.updatePresets(id, body, req.user.sub, who(req));
  }

  @Put('domains/:ingressId')
  async domain(
    @Param('id') id: string,
    @Param('ingressId') ingressId: string,
    @Body() body: unknown,
    @Request() req
  ) {
    return this.edge.updateDomain(id, ingressId, body, req.user.sub, who(req));
  }
}

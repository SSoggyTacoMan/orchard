import { Body, Controller, Get, Put, Request } from '@nestjs/common';
import { EdgeService } from './edge.service';

@Controller('edge')
export class EdgeAdminController {
  constructor(private readonly edge: EdgeService) {}

  @Get('status')
  async status() {
    return this.edge.status();
  }

  @Put('kill-switch')
  async killSwitch(@Body() body: unknown, @Request() req) {
    return this.edge.setKillSwitch(body, req.user?.email ?? null);
  }
}

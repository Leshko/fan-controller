import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { powerRequestSchema, type PowerRequest } from './system.schemas.js';
import {
  SystemService,
  type PowerAction,
  type SystemStats,
} from './system.service.js';

@Controller('system')
export class SystemController {
  constructor(private readonly system: SystemService) {}

  /** How the Pi is doing, and whether it may be powered off from here. */
  @Get()
  stats(): Promise<SystemStats> {
    return this.system.stats();
  }

  /** 202: the Pi shuts down a moment after answering. */
  @Post('shutdown')
  @HttpCode(202)
  shutdown(@Body({ schema: powerRequestSchema }) _body: PowerRequest): {
    action: PowerAction;
  } {
    return this.system.power('shutdown');
  }

  /** 202: the Pi reboots a moment after answering. */
  @Post('reboot')
  @HttpCode(202)
  reboot(@Body({ schema: powerRequestSchema }) _body: PowerRequest): {
    action: PowerAction;
  } {
    return this.system.power('reboot');
  }
}

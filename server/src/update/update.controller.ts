import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { UpdateService, type UpdateStatus } from './update.service.js';

@Controller('update')
export class UpdateController {
  constructor(private readonly updates: UpdateService) {}

  @Get()
  status(): UpdateStatus {
    return this.updates.status;
  }

  @Post('check')
  @HttpCode(200)
  check(): Promise<UpdateStatus> {
    return this.updates.check();
  }

  /** 202: the install carries on after the response; follow it on /api/events. */
  @Post('install')
  @HttpCode(202)
  install(): Promise<UpdateStatus> {
    return this.updates.install();
  }
}

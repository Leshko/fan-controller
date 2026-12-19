import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { RfModule } from '../rf/rf.module.js';
import { FansController } from './fans.controller.js';
import { FansService } from './fans.service.js';

@Module({
  imports: [CoreModule, RfModule],
  controllers: [FansController],
  providers: [FansService],
  exports: [FansService],
})
export class FansModule {}

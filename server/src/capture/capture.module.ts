import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { CaptureController } from './capture.controller.js';
import { CaptureService } from './capture.service.js';

@Module({
  imports: [CoreModule],
  controllers: [CaptureController],
  providers: [CaptureService],
})
export class CaptureModule {}

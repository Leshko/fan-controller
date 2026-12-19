import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { FansModule } from '../fans/fans.module.js';
import { RfModule } from '../rf/rf.module.js';
import { CaptureController } from './capture.controller.js';
import { CaptureService } from './capture.service.js';
import { RemoteListenerService } from './remote-listener.service.js';

@Module({
  imports: [CoreModule, FansModule, RfModule],
  controllers: [CaptureController],
  providers: [CaptureService, RemoteListenerService],
})
export class CaptureModule {}

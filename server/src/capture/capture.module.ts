import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { FansModule } from '../fans/fans.module.js';
import { RfModule } from '../rf/rf.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { CaptureController } from './capture.controller.js';
import { CaptureService } from './capture.service.js';
import { RemoteListenerService } from './remote-listener.service.js';
import { RemoteLogService } from './remote-log.service.js';

@Module({
  imports: [CoreModule, FansModule, RfModule, SettingsModule],
  controllers: [CaptureController],
  providers: [CaptureService, RemoteListenerService, RemoteLogService],
  exports: [CaptureService],
})
export class CaptureModule {}

import { Module } from '@nestjs/common';
import { CaptureModule } from '../capture/capture.module.js';
import { CoreModule } from '../core/core.module.js';
import { RfModule } from '../rf/rf.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { SystemController } from './system.controller.js';
import { SystemService } from './system.service.js';

@Module({
  imports: [CoreModule, SettingsModule, RfModule, CaptureModule],
  controllers: [SystemController],
  providers: [SystemService],
})
export class SystemModule {}

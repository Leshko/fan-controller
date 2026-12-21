import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { ModuleSetupService } from './module-setup.service.js';
import { RadioActivity } from './radio-activity.js';
import { RfController } from './rf.controller.js';
import { TransmitterService } from './transmitter.service.js';

@Module({
  imports: [CoreModule, SettingsModule],
  controllers: [RfController],
  providers: [TransmitterService, RadioActivity, ModuleSetupService],
  exports: [TransmitterService, RadioActivity, ModuleSetupService],
})
export class RfModule {}

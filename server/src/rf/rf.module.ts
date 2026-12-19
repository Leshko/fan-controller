import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { RadioActivity } from './radio-activity.js';
import { RfController } from './rf.controller.js';
import { TransmitterService } from './transmitter.service.js';

@Module({
  imports: [SettingsModule],
  controllers: [RfController],
  providers: [TransmitterService, RadioActivity],
  exports: [TransmitterService, RadioActivity],
})
export class RfModule {}

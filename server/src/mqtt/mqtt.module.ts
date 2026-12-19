import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { FansModule } from '../fans/fans.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { MqttController } from './mqtt.controller.js';
import { MqttService } from './mqtt.service.js';

@Module({
  imports: [CoreModule, SettingsModule, FansModule],
  controllers: [MqttController],
  providers: [MqttService],
})
export class MqttModule {}

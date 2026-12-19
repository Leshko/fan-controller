import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module.js';
import { FansModule } from './fans/fans.module.js';
import { MqttModule } from './mqtt/mqtt.module.js';
import { RfModule } from './rf/rf.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { UpdateModule } from './update/update.module.js';

@Module({
  imports: [
    CoreModule,
    SettingsModule,
    RfModule,
    FansModule,
    MqttModule,
    UpdateModule,
  ],
})
export class AppModule {}

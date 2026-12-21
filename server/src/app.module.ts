import { Module } from '@nestjs/common';
import { CaptureModule } from './capture/capture.module.js';
import { CoreModule } from './core/core.module.js';
import { FansModule } from './fans/fans.module.js';
import { MqttModule } from './mqtt/mqtt.module.js';
import { RfModule } from './rf/rf.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { SystemModule } from './system/system.module.js';
import { UpdateModule } from './update/update.module.js';

@Module({
  imports: [
    CoreModule,
    SettingsModule,
    RfModule,
    FansModule,
    MqttModule,
    UpdateModule,
    CaptureModule,
    SystemModule,
  ],
})
export class AppModule {}

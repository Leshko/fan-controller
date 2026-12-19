import { Module } from '@nestjs/common';
import { CoreModule } from '../core/core.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { UpdateController } from './update.controller.js';
import { UpdateService } from './update.service.js';

@Module({
  imports: [CoreModule, SettingsModule],
  controllers: [UpdateController],
  providers: [UpdateService],
})
export class UpdateModule {}

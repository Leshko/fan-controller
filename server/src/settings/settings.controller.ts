import { Body, Controller, Get, Patch } from '@nestjs/common';
import {
  updateSettingsSchema,
  type SettingsView,
  type UpdateSettings,
} from './settings.schemas.js';
import { SettingsService } from './settings.service.js';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  get(): SettingsView {
    return this.settings.view();
  }

  @Patch()
  update(
    @Body({ schema: updateSettingsSchema }) body: UpdateSettings,
  ): Promise<SettingsView> {
    return this.settings.update(body);
  }
}

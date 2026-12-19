import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  fanCommandSchema,
  fanIdSchema,
  fanInputSchema,
  syncStateSchema,
  type CommandResult,
  type Fan,
  type FanCommand,
  type FanInput,
  type SyncState,
} from './fans.schemas.js';
import { FansService } from './fans.service.js';

@Controller('fans')
export class FansController {
  constructor(private readonly fans: FansService) {}

  @Get()
  list(): Fan[] {
    return this.fans.list();
  }

  @Post()
  create(@Body({ schema: fanInputSchema }) body: FanInput): Promise<Fan> {
    return this.fans.create(body);
  }

  @Get(':id')
  get(@Param('id', { schema: fanIdSchema }) id: string): Fan {
    return this.fans.get(id);
  }

  @Put(':id')
  update(
    @Param('id', { schema: fanIdSchema }) id: string,
    @Body({ schema: fanInputSchema }) body: FanInput,
  ): Promise<Fan> {
    return this.fans.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', { schema: fanIdSchema }) id: string): Promise<void> {
    return this.fans.remove(id);
  }

  /** Control the fan: transmits and records the new state. */
  @Post(':id/command')
  @HttpCode(200)
  command(
    @Param('id', { schema: fanIdSchema }) id: string,
    @Body({ schema: fanCommandSchema }) body: FanCommand,
  ): Promise<CommandResult> {
    return this.fans.command(id, body);
  }

  /** Advanced: correct the tracked state without transmitting. */
  @Put(':id/state')
  syncState(
    @Param('id', { schema: fanIdSchema }) id: string,
    @Body({ schema: syncStateSchema }) body: SyncState,
  ): Promise<Fan> {
    return this.fans.syncState(id, body);
  }
}

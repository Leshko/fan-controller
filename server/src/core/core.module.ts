import { Module } from '@nestjs/common';
import { AppPaths } from './app-paths.js';
import { EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';

@Module({
  controllers: [EventsController],
  providers: [AppPaths, EventsService],
  exports: [AppPaths, EventsService],
})
export class CoreModule {}

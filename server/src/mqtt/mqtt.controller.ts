import { Controller, Get } from '@nestjs/common';
import { MqttService, type MqttStatus } from './mqtt.service.js';

@Controller('mqtt')
export class MqttController {
  constructor(private readonly mqtt: MqttService) {}

  @Get('status')
  status(): MqttStatus {
    return this.mqtt.status;
  }
}

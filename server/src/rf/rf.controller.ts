import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  ModuleSetupService,
  type EnableResult,
  type ModuleStatus,
} from './module-setup.service.js';
import { testTransmitSchema, type TestTransmit } from './rf.schemas.js';
import {
  TransmitterService,
  type TransmitResult,
} from './transmitter.service.js';

@Controller('rf')
export class RfController {
  constructor(
    private readonly transmitter: TransmitterService,
    private readonly setup: ModuleSetupService,
  ) {}

  /** Sends one code without touching any fan: for trying codes while adding a fan. */
  @Post('test')
  @HttpCode(200)
  test(
    @Body({ schema: testTransmitSchema }) body: TestTransmit,
  ): Promise<TransmitResult> {
    return this.transmitter.send(body.rf, body.code);
  }

  /** Whether the Pi is ready for a CC1101 module. */
  @Get('module')
  moduleStatus(): ModuleStatus {
    return this.setup.status();
  }

  /** Turns SPI on; the app may restart to be allowed to use it. */
  @Post('module/enable')
  @HttpCode(200)
  enableModule(): Promise<EnableResult> {
    return this.setup.enable();
  }

  /** Looks whether a CC1101 module answers. Nothing goes out over the air. */
  @Post('module/check')
  @HttpCode(200)
  checkModule(): Promise<{ message: string }> {
    return this.transmitter.checkModule();
  }
}

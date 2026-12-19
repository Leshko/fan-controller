import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { testTransmitSchema, type TestTransmit } from './rf.schemas.js';
import {
  TransmitterService,
  type TransmitResult,
} from './transmitter.service.js';

@Controller('rf')
export class RfController {
  constructor(private readonly transmitter: TransmitterService) {}

  /** Sends one code without touching any fan: for trying codes while adding a fan. */
  @Post('test')
  @HttpCode(200)
  test(
    @Body({ schema: testTransmitSchema }) body: TestTransmit,
  ): Promise<TransmitResult> {
    return this.transmitter.send(body.rf, body.code);
  }
}

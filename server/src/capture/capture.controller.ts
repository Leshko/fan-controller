import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { z } from 'zod';
import { rfConfigSchema } from '../rf/rf.schemas.js';
import {
  CaptureService,
  type CaptureStatus,
  type FrequencyResult,
  type RecordResult,
} from './capture.service.js';

const recordSchema = z.object({
  /** Where the remote is expected to transmit. */
  frequencyHz: rfConfigSchema.shape.frequencyHz,
});

type RecordRequest = z.infer<typeof recordSchema>;

@Controller('capture')
export class CaptureController {
  constructor(private readonly capture: CaptureService) {}

  /** Whether a receiver is plugged in and usable. */
  @Get()
  status(): CaptureStatus {
    return this.capture.status();
  }

  /** Listens for a few seconds and answers with the code that was heard. */
  @Post('record')
  @HttpCode(200)
  record(
    @Body({ schema: recordSchema }) body: RecordRequest,
  ): Promise<RecordResult> {
    return this.capture.listen(body.frequencyHz);
  }

  /** Tries the common bands in turn while a button is held on the remote. */
  @Post('find-frequency')
  @HttpCode(200)
  findFrequency(): Promise<FrequencyResult> {
    return this.capture.findFrequency();
  }

  /** The raw samples of a recent recording. */
  @Get('recordings/:name')
  recording(@Param('name') name: string): StreamableFile {
    return new StreamableFile(createReadStream(this.capture.recordingPath(name)), {
      type: 'application/octet-stream',
      disposition: `attachment; filename="${name}"`,
    });
  }
}

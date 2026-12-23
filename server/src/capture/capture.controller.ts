import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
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
import { RemoteLogService, type RemoteLogEntry } from './remote-log.service.js';

const recordSchema = z.object({
  /** Where the remote is expected to transmit. */
  frequencyHz: rfConfigSchema.shape.frequencyHz,
});

type RecordRequest = z.infer<typeof recordSchema>;

const time = z
  .union([z.iso.datetime({ offset: true }), z.coerce.number().int()])
  .optional();
const logQuerySchema = z.object({
  /** Only what was heard from then on: an ISO time or ms since 1970. */
  since: time,
  /** Only what was heard up to then. */
  until: time,
  limit: z.coerce.number().int().min(1).max(20_000).optional(),
});

type LogQuery = z.infer<typeof logQuerySchema>;

const ms = (value: string | number | undefined) =>
  value === undefined
    ? undefined
    : typeof value === 'number'
      ? value
      : Date.parse(value);

@Controller('capture')
export class CaptureController {
  constructor(
    private readonly capture: CaptureService,
    private readonly log: RemoteLogService,
  ) {}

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

  /** What the receiver heard while listening for remotes, newest first, up to 48 hours back. */
  @Get('log')
  remoteLog(
    @Query({ schema: logQuerySchema }) query: LogQuery,
  ): RemoteLogEntry[] {
    return this.log.list({
      since: ms(query.since),
      until: ms(query.until),
      limit: query.limit,
    });
  }

  /** Forgets everything in the log. */
  @Delete('log')
  @HttpCode(204)
  clearLog(): Promise<void> {
    return this.log.clear();
  }

  /** The raw samples of a recent recording. */
  @Get('recordings/:name')
  recording(@Param('name') name: string): StreamableFile {
    return new StreamableFile(
      createReadStream(this.capture.recordingPath(name)),
      {
        type: 'application/octet-stream',
        disposition: `attachment; filename="${name}"`,
      },
    );
  }
}

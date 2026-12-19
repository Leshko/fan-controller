import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { SettingsService } from '../settings/settings.service.js';
import { RadioActivity } from './radio-activity.js';
import type { RfConfig } from './rf.schemas.js';

export interface TransmitResult {
  /** False when dry run is on and nothing went out over the air. */
  sent: boolean;
}

/** Runs a program and resolves with its output; replaced in tests. */
export type Runner = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

const run: Runner = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 20_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stderr }));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });

/** Keys the Pi's radio through rpitx's sendook. */
@Injectable()
export class TransmitterService {
  private readonly logger = new Logger(TransmitterService.name);
  /** There is one radio: transmissions go out one after another. */
  private queue: Promise<unknown> = Promise.resolve();
  runner: Runner = run;

  constructor(
    private readonly settings: SettingsService,
    private readonly activity: RadioActivity,
  ) {}

  send(rf: RfConfig, code: string): Promise<TransmitResult> {
    const result = this.queue.then(() => this.transmit(rf, code));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async transmit(rf: RfConfig, code: string): Promise<TransmitResult> {
    // The code reaches sendook as one argument of execFile, never through a
    // shell; this check is what keeps it a list of symbols and nothing else.
    if (!/^[01]+$/.test(code)) {
      throw new ServiceUnavailableException('Refusing to send a malformed code');
    }
    const { sendookPath, useSudo, dryRun } = this.settings.get().rf;
    const args = [
      '-f', String(rf.frequencyHz),
      '-0', String(rf.bit0Us),
      '-1', String(rf.bit1Us),
      '-r', String(rf.repeat),
      '-p', String(rf.pauseUs),
      code,
    ];

    if (dryRun) {
      this.logger.log(`[dry run] ${sendookPath} ${args.join(' ')}`);
      return { sent: false };
    }

    const [file, fileArgs] = useSudo
      ? ['sudo', ['-n', sendookPath, ...args]]
      : [sendookPath, args];
    try {
      // A receiver listening for the remote hears this too, and must not
      // take it for someone pressing a button.
      await this.activity.during(() => this.runner(file, fileArgs));
      this.logger.log(`Sent ${code} at ${rf.frequencyHz} Hz`);
      return { sent: true };
    } catch (error) {
      const detail = describe(error, sendookPath);
      this.logger.error(`sendook failed: ${detail}`);
      throw new ServiceUnavailableException(`Could not transmit: ${detail}`);
    }
  }
}

function describe(error: unknown, sendookPath: string): string {
  const e = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
  if (e.code === 'ENOENT') {
    return `${sendookPath} was not found - set the sendook path in Settings`;
  }
  if (e.code === 'EACCES') {
    return `${sendookPath} is not executable by this user`;
  }
  if (e.killed) return 'sendook did not finish in time';
  const stderr = e.stderr?.trim().split('\n').pop();
  return stderr || e.message || 'unknown error';
}

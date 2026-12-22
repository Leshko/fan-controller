import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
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

/** Drives a CC1101 module; copied beside the compiled code (see nest-cli.json). */
const CC1101_SCRIPT = join(import.meta.dirname, 'cc1101.py');

/**
 * Transmits through rpitx's sendook or a CC1101 module: whichever the fan
 * chooses, or else whichever Settings says.
 */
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

  /**
   * Looks whether a CC1101 module answers, transmitting nothing. Works before
   * the module is chosen in Settings, so its wiring can be tried first.
   */
  checkModule(): Promise<{ message: string }> {
    const result = this.queue.then(async () => {
      try {
        const { stdout } = await this.runner('python3', [CC1101_SCRIPT, '--check']);
        return { message: stdout.trim() };
      } catch (error) {
        throw new ServiceUnavailableException(describe(error, 'python3'));
      }
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async transmit(rf: RfConfig, code: string): Promise<TransmitResult> {
    // The code reaches sendook as one argument of execFile, never through a
    // shell; this check is what keeps it a list of symbols and nothing else.
    if (!/^[01]+$/.test(code)) {
      throw new ServiceUnavailableException('Refusing to send a malformed code');
    }
    const settings = this.settings.get().rf;
    const { cc1101PowerDbm, sendookPath, useSudo, dryRun } = settings;
    const transmitter = rf.transmitter ?? settings.transmitter;
    const args = [
      '-f', String(rf.frequencyHz),
      '-0', String(rf.bit0Us),
      '-1', String(rf.bit1Us),
      '-r', String(rf.repeat),
      '-p', String(rf.pauseUs),
      code,
    ];

    // Both take the same arguments.
    const [program, programArgs] =
      transmitter === 'cc1101'
        ? ['python3', [CC1101_SCRIPT, `--power=${cc1101PowerDbm}`, ...args]]
        : [sendookPath, args];

    if (dryRun) {
      this.logger.log(`[dry run] ${program} ${programArgs.join(' ')}`);
      return { sent: false };
    }

    // Only rpitx needs root; the module is reached through the spi group.
    const [file, fileArgs] =
      useSudo && transmitter !== 'cc1101'
        ? ['sudo', ['-n', program, ...programArgs]]
        : [program, programArgs];
    try {
      // A receiver listening for the remote hears this too, and must not
      // take it for someone pressing a button.
      await this.activity.during(() => this.runner(file, fileArgs));
      this.logger.log(`Sent ${code} at ${rf.frequencyHz} Hz`);
      return { sent: true };
    } catch (error) {
      const detail = describe(error, program);
      this.logger.error(`${transmitter === 'cc1101' ? 'CC1101' : 'sendook'} failed: ${detail}`);
      throw new ServiceUnavailableException(`Could not transmit: ${detail}`);
    }
  }
}

function describe(error: unknown, program: string): string {
  const e = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
  if (e.code === 'ENOENT') {
    return program === 'python3'
      ? 'Python 3 is not installed on the Pi - run: sudo apt install python3'
      : `${program} was not found - set the sendook path in Settings`;
  }
  if (e.code === 'EACCES') {
    return `${program} is not executable by this user`;
  }
  if (e.killed) return 'the transmitter did not finish in time';
  const stderr = e.stderr?.trim().split('\n').pop();
  return stderr || e.message || 'unknown error';
}

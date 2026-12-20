import {
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { AppPaths } from '../core/app-paths.js';
import { restartApp } from '../core/restart.js';

export interface ModuleStatus {
  /**
   * unsupported      not running on a Pi
   * needs-installer  SPI is off, and the installer has not yet allowed this
   *                  app to turn it on (it was last run for an older version)
   * off              SPI is off; this app can turn it on
   * ready            SPI can be used, so a module can be looked for
   */
  state: 'unsupported' | 'needs-installer' | 'off' | 'ready';
}

export interface EnableResult extends ModuleStatus {
  /** The app is restarting to pick up its new permission; ask again shortly. */
  restarting: boolean;
}

const run = (file: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 60_000 }, (error, _out, stderr) => {
      if (error) {
        reject(new Error(stderr.trim().split('\n').pop() || error.message));
      } else {
        resolve();
      }
    });
  });

/**
 * Gets the Pi ready for a CC1101 module from the web UI.
 *
 * Turning SPI on needs root, which this app does not have. The installer puts
 * a small root-owned script in place that does that one thing, takes no
 * arguments, and is the only thing besides sendook sudo lets this app run.
 */
@Injectable()
export class ModuleSetupService {
  private readonly logger = new Logger(ModuleSetupService.name);
  private enabling = false;

  /** Replaced in tests. */
  platform: NodeJS.Platform = process.platform;
  device = '/dev/spidev0.0';
  helper = '/usr/local/sbin/fancontroller-enable-spi';
  runner = run;
  restart = restartApp;
  /** How long the device may take to appear once SPI is on. */
  waitMs = 5000;
  canUse = (path: string): boolean => {
    try {
      accessSync(path, constants.R_OK | constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };

  constructor(private readonly paths: AppPaths) {}

  status(): ModuleStatus {
    if (this.platform !== 'linux') return { state: 'unsupported' };
    if (this.canUse(this.device)) return { state: 'ready' };
    return { state: existsSync(this.helper) ? 'off' : 'needs-installer' };
  }

  /** Turns SPI on and lets this app use it. Does nothing when that is already so. */
  async enable(): Promise<EnableResult> {
    const { state } = this.status();
    if (state === 'ready') return { state, restarting: false };
    if (state !== 'off') {
      throw new ConflictException(
        state === 'unsupported'
          ? 'SPI can only be turned on where the app runs on a Raspberry Pi'
          : 'Run the installer on the Pi once more, so this app may turn SPI on',
      );
    }
    if (this.enabling) throw new ConflictException('SPI is already being turned on');
    this.enabling = true;
    try {
      await this.runner('sudo', ['-n', this.helper]).catch((error: Error) => {
        this.logger.error(`Could not turn SPI on: ${error.message}`);
        throw new ServiceUnavailableException(`Could not turn SPI on: ${error.message}`);
      });
      const deadline = Date.now() + this.waitMs;
      while (!existsSync(this.device)) {
        if (Date.now() >= deadline) {
          throw new ServiceUnavailableException(
            'SPI is turned on, but the Pi has to restart first. Unplug it, plug it back in, and open this page again.',
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      this.enabling = false;
    }
    this.logger.log('SPI is on');
    if (this.canUse(this.device)) return { state: 'ready', restarting: false };

    // A process keeps the groups it was started with, so the permission just
    // given only counts after a restart.
    if (!this.paths.installRoot) {
      throw new ServiceUnavailableException('SPI is on. Restart this app to use it.');
    }
    this.logger.log('Restarting to be allowed to use SPI');
    setTimeout(() => this.restart(), 500).unref();
    return { state: 'off', restarting: true };
  }
}

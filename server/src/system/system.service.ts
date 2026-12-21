import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';
import { CaptureService } from '../capture/capture.service.js';
import { AppPaths } from '../core/app-paths.js';
import { EventsService } from '../core/events.service.js';
import {
  ModuleSetupService,
  type ModuleStatus,
} from '../rf/module-setup.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { TransmitterKind } from '../settings/settings.schemas.js';

export type PowerAction = 'shutdown' | 'reboot';

/** Decoded from the firmware's get_throttled bit field. */
export interface ThrottleState {
  raw: number;
  underVoltageNow: boolean;
  freqCappedNow: boolean;
  throttledNow: boolean;
  softTempLimitNow: boolean;
  underVoltageSinceBoot: boolean;
  freqCappedSinceBoot: boolean;
  throttledSinceBoot: boolean;
  softTempLimitSinceBoot: boolean;
}

export interface PowerStatus {
  /** True when this app may shut down or reboot the Pi. */
  available: boolean;
  /** Why not, in words fit to show. */
  reason: string | null;
}

export interface SystemStats {
  /** °C, or null where the system does not say. */
  cpuTempC: number | null;
  /** Percent busy since the previous request; null on the first. */
  cpuPercent: number | null;
  load: [number, number, number];
  cores: number;
  memory: { totalBytes: number; availableBytes: number; appBytes: number };
  disk: { totalBytes: number; freeBytes: number } | null;
  throttle: ThrottleState | null;
  uptimeSeconds: number;
  appUptimeSeconds: number;
  hostname: string;
  ip: string | null;
  model: string | null;
  os: string;
  appVersion: string;
  nodeVersion: string;
  radio: {
    transmitter: TransmitterKind;
    dryRun: boolean;
    /** For rpitx: whether sendook is where Settings says. Null for a CC1101. */
    sendookFound: boolean | null;
    module: ModuleStatus['state'];
    receiver: { ready: boolean; message: string };
  };
  power: PowerStatus;
}

export type Runner = (file: string, args: string[]) => Promise<string>;

const run: Runner = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr.trim().split('\n').pop() || error.message));
      } else {
        resolve(stdout);
      }
    });
  });

/** Reads the bit field the Pi firmware keeps about power and heat. */
export function decodeThrottled(raw: number): ThrottleState {
  const bit = (n: number) => (raw & (1 << n)) !== 0;
  return {
    raw,
    underVoltageNow: bit(0),
    freqCappedNow: bit(1),
    throttledNow: bit(2),
    softTempLimitNow: bit(3),
    underVoltageSinceBoot: bit(16),
    freqCappedSinceBoot: bit(17),
    throttledSinceBoot: bit(18),
    softTempLimitSinceBoot: bit(19),
  };
}

/** Total and available memory from /proc/meminfo, in bytes; null if unreadable. */
export function parseMeminfo(
  text: string,
): { total: number; available: number } | null {
  const kb = (key: string) => {
    const match = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const total = kb('MemTotal');
  const available = kb('MemAvailable') ?? kb('MemFree');
  return total === null || available === null ? null : { total, available };
}

/**
 * How the Pi is doing, and turning it off or restarting it.
 *
 * Powering off needs root, which this app does not have. The installer puts a
 * small root-owned script in place that does only that, and sudo lets this app
 * run it with exactly `poweroff` or `reboot`.
 */
@Injectable()
export class SystemService {
  private readonly logger = new Logger(SystemService.name);
  private lastCpu: { idle: number; total: number } | null = null;
  private powering: PowerAction | null = null;

  /** Replaced in tests. */
  platform: NodeJS.Platform = process.platform;
  helper = '/usr/local/sbin/fancontroller-power';
  runner: Runner = run;
  /** How long to wait before powering off, so the answer reaches the browser. */
  delayMs = 1000;
  readText = (path: string): string | null => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  };
  exists = existsSync;

  constructor(
    private readonly paths: AppPaths,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
    private readonly moduleSetup: ModuleSetupService,
    private readonly capture: CaptureService,
  ) {}

  async stats(): Promise<SystemStats> {
    const memory = parseMeminfo(this.readText('/proc/meminfo') ?? '');
    const rf = this.settings.get().rf;
    const receiver = this.capture.status();
    return {
      cpuTempC: this.cpuTemp(),
      cpuPercent: this.cpuPercent(),
      load: os.loadavg() as [number, number, number],
      cores: os.cpus().length,
      memory: {
        totalBytes: memory?.total ?? os.totalmem(),
        availableBytes: memory?.available ?? os.freemem(),
        appBytes: process.memoryUsage().rss,
      },
      disk: this.disk(),
      throttle: await this.throttle(),
      uptimeSeconds: Math.round(os.uptime()),
      appUptimeSeconds: Math.round(process.uptime()),
      hostname: os.hostname(),
      ip: this.ip(),
      model:
        this.readText('/proc/device-tree/model')?.replace(/\0/g, '').trim() ||
        null,
      os: this.osName(),
      appVersion: this.paths.version,
      nodeVersion: process.version,
      radio: {
        transmitter: rf.transmitter,
        dryRun: rf.dryRun,
        sendookFound:
          rf.transmitter === 'cc1101' ? null : this.exists(rf.sendookPath),
        module: this.moduleSetup.status().state,
        receiver: { ready: receiver.ready, message: receiver.message },
      },
      power: this.powerStatus(),
    };
  }

  powerStatus(): PowerStatus {
    if (this.powering) {
      return {
        available: false,
        reason: `The Pi is already going to ${this.powering === 'shutdown' ? 'shut down' : 'reboot'}`,
      };
    }
    if (this.platform !== 'linux') {
      return {
        available: false,
        reason: 'Only where the app runs on a Raspberry Pi',
      };
    }
    if (!this.paths.installRoot) {
      return {
        available: false,
        reason: 'Only when the app was set up by the installer',
      };
    }
    if (!this.exists(this.helper)) {
      return {
        available: false,
        reason: 'Run the installer on the Pi once more to allow this from here',
      };
    }
    return { available: true, reason: null };
  }

  /** Shuts the Pi down or reboots it, just after answering. */
  power(action: PowerAction): { action: PowerAction } {
    const { available, reason } = this.powerStatus();
    if (!available) throw new ConflictException(reason);
    this.powering = action;
    this.logger.warn(
      action === 'shutdown' ? 'Shutting the Pi down' : 'Rebooting the Pi',
    );
    this.events.emit('system', { power: action });
    setTimeout(() => {
      this.runner('sudo', [
        '-n',
        this.helper,
        action === 'shutdown' ? 'poweroff' : 'reboot',
      ]).catch((error: Error) => {
        this.powering = null;
        this.logger.error(`Could not ${action}: ${error.message}`);
        this.events.emit('system', { power: null, error: error.message });
      });
    }, this.delayMs).unref();
    return { action };
  }

  private cpuTemp(): number | null {
    const text = this.readText('/sys/class/thermal/thermal_zone0/temp');
    const milli = text ? Number(text.trim()) : NaN;
    return Number.isFinite(milli) ? Math.round(milli / 100) / 10 : null;
  }

  private cpuPercent(): number | null {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
      const t = cpu.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.irq + t.idle;
    }
    const last = this.lastCpu;
    this.lastCpu = { idle, total };
    if (!last || total <= last.total) return null;
    const busy = 1 - (idle - last.idle) / (total - last.total);
    return Math.round(Math.min(Math.max(busy, 0), 1) * 1000) / 10;
  }

  private disk(): SystemStats['disk'] {
    try {
      const fs = statfsSync(
        this.platform === 'win32' ? this.paths.dataDir : '/',
      );
      return {
        totalBytes: fs.blocks * fs.bsize,
        freeBytes: fs.bavail * fs.bsize,
      };
    } catch {
      return null;
    }
  }

  private async throttle(): Promise<ThrottleState | null> {
    if (this.platform !== 'linux') return null;
    const sysfs = this.readText(
      '/sys/devices/platform/soc/soc:firmware/get_throttled',
    );
    let raw = sysfs ? parseInt(sysfs.trim(), 16) : NaN;
    if (Number.isNaN(raw)) {
      try {
        const out = await this.runner('vcgencmd', ['get_throttled']);
        raw = parseInt(/throttled=(0x[0-9a-f]+)/i.exec(out)?.[1] ?? '', 16);
      } catch {
        return null;
      }
    }
    return Number.isNaN(raw) ? null : decodeThrottled(raw);
  }

  private ip(): string | null {
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family === 'IPv4' && !address.internal)
          return address.address;
      }
    }
    return null;
  }

  private osName(): string {
    const release = this.readText('/etc/os-release');
    const pretty = release && /^PRETTY_NAME="?([^"\n]*)"?/m.exec(release)?.[1];
    return pretty || `${os.type()} ${os.release()}`;
  }
}

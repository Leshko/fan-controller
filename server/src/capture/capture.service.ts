import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { AppPaths } from '../core/app-paths.js';
import { EventsService } from '../core/events.service.js';
import type { ListenGain } from '../settings/settings.schemas.js';
import { SettingsService } from '../settings/settings.service.js';
import { decodeOok, type CodeCandidate, type IqFormat } from './ook-decoder.js';

export type ReceiverKind = 'rtl-sdr' | 'hackrf' | 'file';

export interface CaptureStatus {
  /** True when a press of a remote button can be recorded right now. */
  ready: boolean;
  receiver: ReceiverKind | null;
  /** What the plugged-in receiver calls itself over USB, when it says. */
  device: string | null;
  /** What is plugged in, or what to do about it not being usable. */
  message: string;
  /** Following the real remote; null when no fan asks for it. */
  listening: ListeningStatus | null;
}

/** The receiver left listening for remotes, so the tracked state follows them. */
export interface ListeningStatus {
  /** True while the receiver is listening. */
  active: boolean;
  /**
   * Where it listens: one frequency, or several that it takes turns on.
   * Empty while it is not listening.
   */
  frequenciesHz: number[];
  /** The fans whose remotes it can hear there. */
  fanIds: string[];
  /** Fans that ask for it but transmit too far from where it listens. */
  outOfRangeFanIds: string[];
  /**
   * When taking turns with a priority fan: the fans on its frequency, which
   * gets most of the time. Empty otherwise.
   */
  priorityFanIds: string[];
  /** Why it is not listening although a fan asks for it. */
  problem: string | null;
  /** `strengthDb` is how far the press stood above the background. */
  lastHeard: { fanId: string; what: string; at: string; strengthDb: number } | null;
}

/** Whoever keeps the receiver busy between recordings, and must let go for one. */
export interface ReceiverGuest {
  pause(): Promise<void>;
  resume(): void;
}

/** How to get a continuous stream of samples out of the plugged-in receiver. */
export interface StreamPlan {
  tool: string;
  args: string[];
  format: IqFormat;
  /** Where the receiver is tuned: a little below the frequency asked for. */
  centreHz: number;
  /** How far apart two remotes may be for one stream to take in both. */
  spanHz: number;
}

export interface RecordResult {
  heard: boolean;
  strengthDb: number;
  /** Where the remote was heard, to the nearest kHz. */
  frequencyHz: number | null;
  symbolUs: number | null;
  pauseUs: number | null;
  candidates: CodeCandidate[];
  /** Name of the kept recording, for downloading it. */
  recording: string | null;
}

export interface FrequencyResult {
  found: boolean;
  frequencyHz: number | null;
  tried: { frequencyHz: number; strengthDb: number; heard: boolean }[];
}

/** Runs a receiver's command-line tool and resolves with the samples it wrote to stdout. */
export type Recorder = (
  tool: string,
  args: string[],
  bytes: number,
  timeoutMs: number,
) => Promise<Buffer>;

interface UsbReceiver {
  name: string;
  tool: string;
  aptPackage: string;
  usbIds: string[];
  sampleRate: number;
  signed: boolean;
  args: (centreHz: number, samples: number) => string[];
  /** The same, but going on until the tool is stopped. */
  streamArgs: (centreHz: number, gain: ListenGain) => string[];
}

const RECEIVERS: Record<'rtl-sdr' | 'hackrf', UsbReceiver> = {
  'rtl-sdr': {
    name: 'RTL-SDR',
    tool: 'rtl_sdr',
    aptPackage: 'rtl-sdr',
    usbIds: ['0bda:2832', '0bda:2838'],
    sampleRate: 1_000_000,
    signed: false,
    args: (centreHz, samples) => [
      '-f', String(centreHz),
      '-s', '1000000',
      '-n', String(samples),
      '-',
    ],
    // Small blocks, so a press is heard within a few hundredths of a second.
    // Without -g the tuner sets its own gain; the values are the R820T's,
    // and rtl_sdr takes the nearest one another tuner has.
    streamArgs: (centreHz, gain) => [
      '-f', String(centreHz),
      '-s', '1000000',
      '-b', '65536',
      ...(gain === 'normal' ? [] : ['-g', gain === 'high' ? '40.2' : '49.6']),
      '-',
    ],
  },
  hackrf: {
    name: 'HackRF',
    tool: 'hackrf_transfer',
    aptPackage: 'hackrf',
    usbIds: ['1d50:6089', '1d50:604b', '1d50:cc15'],
    sampleRate: 2_000_000,
    signed: true,
    args: (centreHz, samples) => [
      '-r', '-',
      '-f', String(centreHz),
      '-s', '2000000',
      '-n', String(samples),
      '-a', '0',
      '-l', '24',
      '-g', '20',
    ],
    // The amplifier stays off: it sits next to this app's own transmitter.
    streamArgs: (centreHz, gain) => [
      '-r', '-',
      '-f', String(centreHz),
      '-s', '2000000',
      '-a', '0',
      '-l', gain === 'normal' ? '24' : gain === 'high' ? '32' : '40',
      '-g', gain === 'normal' ? '20' : gain === 'high' ? '32' : '40',
    ],
  },
};

/** Long enough to find the button, press it and hold it. */
const RECORD_SECONDS = 4;
const SCAN_SECONDS = 0.7;
/** The first samples after tuning are the receiver settling, not the air. */
const SETTLE_MS = 100;
/** Where remotes for fans, garage doors and sockets transmit. */
const COMMON_BANDS = [
  303_875_000, 315_000_000, 390_000_000, 418_000_000, 433_920_000, 868_350_000,
  915_000_000,
];
const KEPT_RECORDINGS = 6;
/** How often to look whether a receiver was plugged in or pulled out. */
const WATCH_MS = 2000;
const RECORDING_NAME = /^[0-9TZ]{16}_\d+Hz_\d+sps\.c[su]8$/;

const run: Recorder = (tool, args, bytes, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      tool,
      args,
      { encoding: 'buffer', maxBuffer: bytes + 4_194_304, timeout: timeoutMs },
      (error, stdout, stderr) => {
        // Some tools exit non-zero after delivering everything that was asked for.
        if (error && stdout.length < bytes / 2) {
          reject(Object.assign(error, { stderr: stderr.toString() }));
        } else {
          resolve(stdout);
        }
      },
    );
  });

interface Take {
  iq: Buffer;
  format: IqFormat;
  /** Null when replaying a file: the frequency it was recorded at is not known. */
  centreHz: number | null;
  settleMs: number;
}

/**
 * Listens to a remote through a USB radio receiver plugged into the Pi, so a
 * fan's codes can be recorded instead of typed in.
 */
@Injectable()
export class CaptureService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CaptureService.name);
  private readonly recordingsDir: string;
  /** Development and tests: replay this recording instead of listening. */
  private readonly replayFile = process.env.CAPTURE_FILE;
  private readonly replayRate = Number(process.env.CAPTURE_FILE_RATE ?? 1_000_000);
  /** For receivers the USB id list does not know: "rtl-sdr" or "hackrf". */
  private readonly forced = process.env.CAPTURE_DEVICE;
  private busy = false;
  private watcher?: NodeJS.Timeout;
  /** The status open pages were last told about. */
  private told = '';
  private logged = '';
  private listening: ListeningStatus | null = null;
  /** Set by the listener for remotes, which holds the receiver between recordings. */
  guest: ReceiverGuest | null = null;

  recorder: Recorder = run;
  usbDevicesDir = '/sys/bus/usb/devices';
  hasTool: (tool: string) => boolean = onPath;

  constructor(
    paths: AppPaths,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
  ) {
    this.recordingsDir = paths.dataFile('recordings');
  }

  onModuleInit(): void {
    this.told = JSON.stringify(this.status());
    this.watcher = setInterval(() => this.checkForChange(), WATCH_MS);
    // Looking for a receiver is no reason to keep the process alive.
    this.watcher.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.watcher);
  }

  /** Tells open pages when a receiver was plugged in, pulled out or became usable. */
  checkForChange(): void {
    const status = this.status();
    const now = JSON.stringify(status);
    if (now === this.told) return;
    this.told = now;
    if (status.message !== this.logged) {
      this.logged = status.message;
      this.logger.log(status.message);
    }
    this.events.emit('capture', status);
  }

  status(): CaptureStatus {
    return { ...this.receiverStatus(), listening: this.listening };
  }

  /** Records what the listener for remotes is doing and tells open pages. */
  setListening(listening: ListeningStatus | null): void {
    this.listening = listening;
    this.checkForChange();
  }

  /**
   * How to stream samples from just below `targetHz` upwards, or null when
   * there is no receiver to stream from.
   */
  streamPlan(targetHz: number): StreamPlan | null {
    const status = this.receiverStatus();
    if (!status.ready || status.receiver === null || status.receiver === 'file') {
      return null;
    }
    const receiver = RECEIVERS[status.receiver];
    // Tuned a little to one side: receivers have a false signal at dead centre.
    const centreHz = targetHz - receiver.sampleRate / 8;
    return {
      tool: receiver.tool,
      args: receiver.streamArgs(centreHz, this.settings.get().receiver.listenGain),
      format: { sampleRate: receiver.sampleRate, signed: receiver.signed },
      centreHz,
      // From an eighth to three eighths of the sample rate above the tuning.
      spanHz: receiver.sampleRate / 4,
    };
  }

  private receiverStatus(): Omit<CaptureStatus, 'listening'> {
    if (this.replayFile) {
      return existsSync(this.replayFile)
        ? {
            ready: true,
            receiver: 'file',
            device: null,
            message: `Replaying ${this.replayFile} instead of listening.`,
          }
        : {
            ready: false,
            receiver: 'file',
            device: null,
            message: `CAPTURE_FILE points at ${this.replayFile}, which does not exist.`,
          };
    }

    const plugged = this.plugged();
    if (!plugged) {
      return {
        ready: false,
        receiver: null,
        device: null,
        message:
          process.platform === 'linux'
            ? 'No USB receiver found. Plug an RTL-SDR or HackRF into the Pi.'
            : 'A USB receiver is only looked for where the app runs on Linux (the Pi).',
      };
    }
    const { kind, device } = plugged;
    const receiver = RECEIVERS[kind];
    if (!this.hasTool(receiver.tool)) {
      return {
        ready: false,
        receiver: kind,
        device,
        message: `${receiver.name} is plugged in, but ${receiver.tool} is not installed. On the Pi, run: sudo apt install ${receiver.aptPackage}`,
      };
    }
    return {
      ready: true,
      receiver: kind,
      device,
      message: `${receiver.name} connected.`,
    };
  }

  /** Records a few seconds around `frequencyHz` and reads the remote's code out of it. */
  listen(frequencyHz: number): Promise<RecordResult> {
    return this.exclusive(async () => {
      const take = await this.capture(frequencyHz, RECORD_SECONDS);
      const decoded = decodeOok(take.iq, take.format, take.settleMs);
      const recording = await this.keep(take, frequencyHz).catch((error: unknown) => {
        this.logger.warn(`Could not keep the recording: ${String(error)}`);
        return null;
      });
      const heard = decoded.candidates.length > 0;
      this.logger.log(
        heard
          ? `Heard ${decoded.candidates[0].code} ${decoded.candidates[0].seen}x near ${frequencyHz} Hz (${decoded.strengthDb} dB)`
          : `Heard nothing near ${frequencyHz} Hz (${decoded.strengthDb} dB)`,
      );
      return {
        heard,
        strengthDb: decoded.strengthDb,
        frequencyHz: heard ? heardAt(take, frequencyHz, decoded.offsetHz) : null,
        symbolUs: decoded.symbolUs,
        pauseUs: decoded.pauseUs,
        candidates: decoded.candidates,
        recording,
      };
    });
  }

  /** Listens briefly on each common band while a remote button is held down. */
  findFrequency(): Promise<FrequencyResult> {
    return this.exclusive(async () => {
      const bands = this.replayFile ? [COMMON_BANDS[0]] : COMMON_BANDS;
      const tried: FrequencyResult['tried'] = [];
      let best: { strengthDb: number; frequencyHz: number } | null = null;
      for (const band of bands) {
        const take = await this.capture(band, SCAN_SECONDS);
        const decoded = decodeOok(take.iq, take.format, take.settleMs);
        const heard = decoded.candidates.length > 0;
        tried.push({ frequencyHz: band, strengthDb: decoded.strengthDb, heard });
        if (heard && (!best || decoded.strengthDb > best.strengthDb)) {
          best = {
            strengthDb: decoded.strengthDb,
            frequencyHz: heardAt(take, band, decoded.offsetHz),
          };
        }
      }
      return { found: best !== null, frequencyHz: best?.frequencyHz ?? null, tried };
    });
  }

  /** Full path of a kept recording, for sending it to the browser. */
  recordingPath(name: string): string {
    const path = join(this.recordingsDir, name);
    if (!RECORDING_NAME.test(name) || !existsSync(path)) {
      throw new NotFoundException('That recording is no longer kept');
    }
    return path;
  }

  /** There is one receiver: a second listener would only get an error from it. */
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ConflictException('Already listening - wait for it to finish');
    this.busy = true;
    try {
      // Whatever is following the remotes has to let go of the receiver first.
      await this.guest?.pause();
      return await work();
    } finally {
      this.busy = false;
      this.guest?.resume();
    }
  }

  private async capture(targetHz: number, seconds: number): Promise<Take> {
    const status = this.status();
    if (!status.ready) throw new ServiceUnavailableException(status.message);

    if (this.replayFile) {
      return {
        iq: await readFile(this.replayFile),
        format: {
          sampleRate: this.replayRate,
          signed: !/\.(cu8|complex16u)$/i.test(this.replayFile),
        },
        centreHz: null,
        settleMs: 0,
      };
    }

    const receiver = RECEIVERS[status.receiver as 'rtl-sdr' | 'hackrf'];
    // Tuned a little to one side: receivers have a false signal at dead centre.
    const centreHz = targetHz - receiver.sampleRate / 8;
    const samples = Math.round(receiver.sampleRate * seconds);
    try {
      const iq = await this.recorder(
        receiver.tool,
        receiver.args(centreHz, samples),
        samples * 2,
        (seconds + 10) * 1000,
      );
      return {
        iq,
        format: { sampleRate: receiver.sampleRate, signed: receiver.signed },
        centreHz,
        settleMs: SETTLE_MS,
      };
    } catch (error) {
      const detail = describe(error, receiver);
      this.logger.error(`${receiver.tool} failed: ${detail}`);
      throw new ServiceUnavailableException(`Could not listen: ${detail}`);
    }
  }

  private plugged(): { kind: 'rtl-sdr' | 'hackrf'; device: string | null } | null {
    if (this.forced === 'rtl-sdr' || this.forced === 'hackrf') {
      return { kind: this.forced, device: null };
    }
    /** USB id of each device, with the folder that describes it. */
    const found = new Map<string, string>();
    try {
      for (const device of readdirSync(this.usbDevicesDir)) {
        const dir = join(this.usbDevicesDir, device);
        try {
          const read = (file: string) => readFileSync(join(dir, file), 'utf8').trim();
          found.set(`${read('idVendor')}:${read('idProduct')}`, dir);
        } catch {
          // Not every entry is a device (interfaces have no ids).
        }
      }
    } catch {
      return null;
    }
    for (const kind of ['rtl-sdr', 'hackrf'] as const) {
      const id = RECEIVERS[kind].usbIds.find((id) => found.has(id));
      if (id) return { kind, device: usbName(found.get(id) as string) };
    }
    return null;
  }

  /** Keeps the raw samples so an unclear recording can be looked at afterwards. */
  private async keep(take: Take, targetHz: number): Promise<string> {
    mkdirSync(this.recordingsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
    const name = `${stamp}_${take.centreHz ?? targetHz}Hz_${take.format.sampleRate}sps.${take.format.signed ? 'cs8' : 'cu8'}`;
    await writeFile(join(this.recordingsDir, name), take.iq);
    const kept = (await readdir(this.recordingsDir))
      .filter((file) => RECORDING_NAME.test(file))
      .sort();
    for (const old of kept.slice(0, -KEPT_RECORDINGS)) {
      await unlink(join(this.recordingsDir, old)).catch(() => undefined);
    }
    return name;
  }
}

function heardAt(take: Take, targetHz: number, offsetHz: number | null): number {
  if (take.centreHz === null || offsetHz === null) return targetHz;
  return Math.round((take.centreHz + offsetHz) / 1000) * 1000;
}

/** The maker and product a USB device reports, e.g. "Realtek RTL2838UHIDIR". */
function usbName(dir: string): string | null {
  const parts = ['manufacturer', 'product'].flatMap((file) => {
    try {
      const text = readFileSync(join(dir, file), 'utf8').trim();
      return text ? [text] : [];
    } catch {
      return [];
    }
  });
  return parts.length > 0 ? parts.join(' ').slice(0, 80) : null;
}

function onPath(tool: string): boolean {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .some((dir) => dir !== '' && existsSync(join(dir, tool)));
}

function describe(error: unknown, receiver: UsbReceiver): string {
  const e = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
  if (e.code === 'ENOENT') {
    return `${receiver.tool} is not installed - run: sudo apt install ${receiver.aptPackage}`;
  }
  if (e.killed) return `${receiver.name} did not answer in time`;
  const stderr = (e.stderr ?? '').trim();
  if (/usb_open error|permission|access denied/i.test(stderr)) {
    return `this app is not allowed to use the ${receiver.name}. Run the installer again, then unplug the receiver and plug it back in`;
  }
  if (/usb_claim_interface|resource busy|in use/i.test(stderr)) {
    return `the ${receiver.name} is in use by another program`;
  }
  return stderr.split('\n').pop() || e.message || 'unknown error';
}

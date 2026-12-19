import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { spawn } from 'node:child_process';
import type { Subscription } from 'rxjs';
import type { Fan } from '../fans/fans.schemas.js';
import { FansService } from '../fans/fans.service.js';
import { RadioActivity } from '../rf/radio-activity.js';
import { BurstFinder, type Burst } from './burst-finder.js';
import {
  CaptureService,
  type ListeningStatus,
  type StreamPlan,
} from './capture.service.js';
import { decodeOok } from './ook-decoder.js';
import { chooseBand, controlFor } from './remote-match.js';

/** A receiver tool left running, delivering samples until it is stopped. */
export interface SampleStream {
  onData(listener: (samples: Buffer) => void): void;
  /** Called once, with what went wrong unless it was stopped on purpose. */
  onEnd(listener: (problem: string | null) => void): void;
  /** Resolves when the tool has gone and the receiver is free again. */
  stop(): Promise<void>;
}

export type Streamer = (tool: string, args: string[]) => SampleStream;

/** How often to look whether listening should start, stop or move. */
const CHECK_MS = 3000;
/** After the receiver fails, wait this long before trying it again. */
const RETRY_MS = 15_000;
/**
 * The app's own transmissions are heard too. Anything heard from this long
 * before the app went on the air to this long after it came off is the app,
 * not a person: the margins cover the delay between the air and this code.
 */
const OWN_BEFORE_MS = 500;
const OWN_AFTER_MS = 1000;
/** The same button again this soon is the same press, still held or still repeating. */
const SAME_PRESS_MS = 500;
/** A code counts once it was heard this many times in a row. */
const MIN_SEEN = 2;

/** Runs the receiver's own tool and passes on what it writes. */
export const streamFrom: Streamer = (tool, args) => {
  const child = spawn(tool, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stopping = false;
  let stderr = '';
  let ended: ((problem: string | null) => void) | undefined;
  const exited = new Promise<void>((resolve) => {
    let done = false;
    const finish = (problem: string | null) => {
      if (done) return;
      done = true;
      ended?.(stopping ? null : problem);
      resolve();
    };
    child.on('error', (error: NodeJS.ErrnoException) =>
      finish(error.code === 'ENOENT' ? `${tool} is not installed` : error.message),
    );
    child.on('exit', (code) =>
      finish(stderr.trim().split('\n').pop() || `${tool} stopped (exit code ${code})`),
    );
  });
  child.stderr.on('data', (text: Buffer) => {
    stderr = (stderr + text.toString()).slice(-2000);
  });
  return {
    onData: (listener) => void child.stdout.on('data', listener),
    onEnd: (listener) => {
      ended = listener;
    },
    stop: () => {
      stopping = true;
      child.kill('SIGTERM');
      // A tool stuck in a USB transfer may ignore being asked nicely.
      const force = setTimeout(() => child.kill('SIGKILL'), 2000);
      return exited.finally(() => clearTimeout(force));
    },
  };
};

interface Running {
  stream: SampleStream;
  frequencyHz: number;
  plan: StreamPlan;
  finder: BurstFinder;
}

/**
 * Leaves the USB receiver listening for the real remotes of the fans that ask
 * for it. A press on a remote reaches the fan directly, so the app would
 * otherwise never know; here it is heard, matched to the fan's codes and the
 * tracked state is moved along, without transmitting anything.
 */
@Injectable()
export class RemoteListenerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RemoteListenerService.name);
  private running: Running | null = null;
  /** One start, stop or retune at a time. */
  private settling: Promise<void> = Promise.resolve();
  /** While a code is being recorded the receiver is not ours. */
  private paused = false;
  private problem: string | null = null;
  private failedAt = Number.NEGATIVE_INFINITY;
  private lastHeard: ListeningStatus['lastHeard'] = null;
  /** When each button of each fan was last heard, in the stream's own time. */
  private readonly presses = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private fanChanges?: Subscription;

  /** Replaced in tests. */
  streamer: Streamer = streamFrom;
  now: () => number = Date.now;

  constructor(
    private readonly capture: CaptureService,
    private readonly fans: FansService,
    private readonly activity: RadioActivity,
  ) {}

  onApplicationBootstrap(): void {
    this.capture.guest = {
      pause: () => this.pause(),
      resume: () => this.resume(),
    };
    this.fanChanges = this.fans.changes.subscribe((change) => {
      // Tracked state changes all the time and never decide what to listen to.
      if (change.kind !== 'state') void this.reconcile();
    });
    this.timer = setInterval(() => void this.reconcile(), CHECK_MS);
    this.timer.unref();
    void this.reconcile();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    this.fanChanges?.unsubscribe();
    this.paused = true;
    await this.reconcile();
  }

  /** Brings what the receiver is doing in line with what the fans ask for. */
  reconcile(): Promise<void> {
    const next = this.settling.then(() => this.settle());
    this.settling = next.catch((error: unknown) => {
      this.logger.error(`Could not set up listening: ${String(error)}`);
    });
    return this.settling;
  }

  private async pause(): Promise<void> {
    this.paused = true;
    await this.reconcile();
  }

  private resume(): void {
    this.paused = false;
    void this.reconcile();
  }

  private async settle(): Promise<void> {
    const asking = this.fans.list().filter((fan) => fan.followRemote);
    if (asking.length === 0) {
      await this.stop();
      this.problem = null;
      this.capture.setListening(null);
      return;
    }
    if (this.paused) {
      await this.stop();
      return;
    }

    // The receiver decides how wide a stretch one stream takes in.
    const probe = this.capture.streamPlan(asking[0].rf.frequencyHz);
    if (!probe) {
      await this.stop();
      // A receiver that comes back is tried at once, not after the wait that
      // follows a failure.
      this.failedAt = Number.NEGATIVE_INFINITY;
      const status = this.capture.status();
      this.report(asking, [], {
        problem:
          status.receiver === 'file'
            ? 'A sample recording stands in for the receiver here, so there is nothing to listen to.'
            : status.message,
      });
      return;
    }
    const band = chooseBand(asking, probe.spanHz);
    if (!band) return;

    if (this.running?.frequencyHz !== band.frequencyHz) {
      await this.stop();
      if (this.now() - this.failedAt < RETRY_MS) {
        this.report(band.inside, band.outside, { problem: this.problem });
        return;
      }
      const plan = this.capture.streamPlan(band.frequencyHz);
      if (!plan) return;
      this.start(band.frequencyHz, plan);
    }
    this.report(band.inside, band.outside, { problem: null });
  }

  private start(frequencyHz: number, plan: StreamPlan): void {
    const stream = this.streamer(plan.tool, plan.args);
    const running: Running = {
      stream,
      frequencyHz,
      plan,
      finder: new BurstFinder(plan.format),
    };
    this.running = running;
    this.problem = null;
    this.presses.clear();
    stream.onData((samples) => this.hear(running, samples));
    stream.onEnd((problem) => {
      if (this.running !== running) return;
      // Unplugged, or taken by another program.
      this.running = null;
      this.failedAt = this.now();
      this.problem = problem ?? 'The receiver stopped.';
      this.logger.warn(`Stopped listening for remotes: ${this.problem}`);
      void this.reconcile();
    });
    this.logger.log(`Listening for remotes near ${frequencyHz} Hz`);
  }

  private async stop(): Promise<void> {
    const running = this.running;
    if (!running) return;
    this.running = null;
    await running.stream.stop();
    this.logger.log('Stopped listening for remotes');
  }

  private report(
    inside: Fan[],
    outside: Fan[],
    { problem }: { problem: string | null },
  ): void {
    this.capture.setListening({
      active: this.running !== null,
      frequencyHz: this.running?.frequencyHz ?? null,
      fanIds: this.running ? inside.map((fan) => fan.id) : [],
      outOfRangeFanIds: this.running ? outside.map((fan) => fan.id) : [],
      problem: this.running ? null : problem,
      lastHeard: this.lastHeard,
    });
  }

  private hear(running: Running, samples: Buffer): void {
    if (this.running !== running) return;
    const bursts = running.finder.push(samples);
    if (bursts.length === 0) return;
    // The last sample just arrived, so the stream's clock can be read off ours.
    const streamStartedAt = this.now() - running.finder.positionMs;
    for (const burst of bursts) {
      void this.consider(running, burst, streamStartedAt).catch((error: unknown) => {
        this.logger.error(`Could not act on what was heard: ${String(error)}`);
      });
    }
  }

  private async consider(
    running: Running,
    burst: Burst,
    streamStartedAt: number,
  ): Promise<void> {
    const from = streamStartedAt + burst.startMs;
    const to = streamStartedAt + burst.endMs;
    if (this.activity.overlaps(from - OWN_AFTER_MS, to + OWN_BEFORE_MS)) return;

    const heard = decodeOok(burst.iq, running.plan.format)
      .candidates.filter((candidate) => candidate.seen >= MIN_SEEN)
      .map((candidate) => candidate.code);
    if (heard.length === 0) return;

    const band = chooseBand(
      this.fans.list().filter((fan) => fan.followRemote),
      running.plan.spanHz,
    );
    let acted = false;
    for (const fan of band?.inside ?? []) {
      const match = controlFor(fan, heard);
      if (!match) continue;
      const key = `${fan.id} ${JSON.stringify(match.control)}`;
      const before = this.presses.get(key);
      this.presses.set(key, burst.endMs);
      if (before !== undefined && burst.startMs - before < SAME_PRESS_MS) continue;

      this.logger.log(`Remote: ${fan.name}, ${match.label}`);
      await this.fans.pressedOnRemote(fan.id, match.control);
      this.lastHeard = {
        fanId: fan.id,
        what: match.label,
        at: new Date(this.now()).toISOString(),
      };
      acted = true;
    }
    // Open pages show what was last heard.
    if (acted && this.running === running) await this.reconcile();
  }
}

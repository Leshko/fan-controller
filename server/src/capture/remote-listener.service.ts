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
import { SettingsService } from '../settings/settings.service.js';
import { BurstFinder, type Burst } from './burst-finder.js';
import {
  CaptureService,
  type ListeningStatus,
  type StreamPlan,
} from './capture.service.js';
import { Channelizer } from './channelizer.js';
import { decodeOok, type IqFormat } from './ook-decoder.js';
import { allBands, controlFor, type HeardControl } from './remote-match.js';
import { RemoteLogService } from './remote-log.service.js';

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
/** When taking turns between frequencies: how long each gets. */
const TURN_MS = 3000;
/** How long the priority fan's frequency gets, between every other one's turn. */
const PRIORITY_TURN_MS = 12_000;
/**
 * A remote that was just used is likely to be used again (a second button, a
 * correction), so the receiver stays this long after a press before moving on,
 * though never longer than MAX_STAY_MS in all.
 */
const STAY_AFTER_PRESS_MS = 10_000;
const MAX_STAY_MS = 30_000;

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
      finish(
        error.code === 'ENOENT' ? `${tool} is not installed` : error.message,
      ),
    );
    child.on('exit', (code) =>
      finish(
        stderr.trim().split('\n').pop() ||
          `${tool} stopped (exit code ${code})`,
      ),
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

/** A narrow slice of the band around one remote's frequency. */
interface Channel {
  frequencyHz: number;
  mixer: Channelizer;
  finder: BurstFinder;
}

interface Running {
  stream: SampleStream;
  frequencyHz: number;
  plan: StreamPlan;
  /** Everything it would take a restart to change. */
  setup: string;
  /** Looks across the whole band: hears any remote in it, if it is loud enough. */
  finder: BurstFinder;
  /** One per frequency in use: hears fainter presses, on that frequency only. */
  channels: Channel[];
}

/** A button of a fan, heard recently. */
interface Press {
  /** When it was last heard, in the stream's own time. */
  endMs: number;
  /** The clearest it was heard, in dB above the background. */
  strengthDb: number;
}

/**
 * Leaves the USB receiver listening for the real remotes of the fans that ask
 * for it. A press on a remote reaches the fan directly, so the app would
 * otherwise never know; here it is heard, matched to the fan's codes and the
 * tracked state is moved along, without transmitting anything.
 */
@Injectable()
export class RemoteListenerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(RemoteListenerService.name);
  private running: Running | null = null;
  /** One start, stop or retune at a time. */
  private settling: Promise<void> = Promise.resolve();
  /** While a code is being recorded the receiver is not ours. */
  private paused = false;
  private problem: string | null = null;
  private failedAt = Number.NEGATIVE_INFINITY;
  private lastHeard: ListeningStatus['lastHeard'] = null;
  /** Which press `lastHeard` is about. */
  private lastHeardKey = '';
  private readonly presses = new Map<string, Press>();
  /** Taking turns: which frequency has the receiver, since when, and until when at least. */
  private turn = { index: 0, since: 0, stayUntil: 0 };
  private turnTimer?: NodeJS.Timeout;
  private takingTurns = false;
  private timer?: NodeJS.Timeout;
  private fanChanges?: Subscription;
  private settingsChanges?: Subscription;

  /** Replaced in tests. */
  streamer: Streamer = streamFrom;
  now: () => number = Date.now;

  constructor(
    private readonly capture: CaptureService,
    private readonly fans: FansService,
    private readonly activity: RadioActivity,
    private readonly settings: SettingsService,
    private readonly log: RemoteLogService,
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
    // The gain the receiver listens with is a setting.
    this.settingsChanges = this.settings.changed.subscribe(
      () => void this.reconcile(),
    );
    this.timer = setInterval(() => void this.reconcile(), CHECK_MS);
    this.timer.unref();
    void this.reconcile();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    clearTimeout(this.turnTimer);
    this.fanChanges?.unsubscribe();
    this.settingsChanges?.unsubscribe();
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
      this.report([], asking, [], [], {
        problem:
          status.receiver === 'file'
            ? 'A sample recording stands in for the receiver here, so there is nothing to listen to.'
            : status.message,
      });
      return;
    }
    // One frequency is listened to unless taking turns is switched on: the
    // priority fan's if there is one, else the one that takes in the most fans.
    const every = allBands(asking, probe.spanHz);
    const { hopBands, priorityFanId } = this.settings.get().receiver;
    const preferred = every.findIndex((each) =>
      each.inside.some((fan) => fan.id === priorityFanId),
    );
    if (preferred > 0) every.unshift(...every.splice(preferred, 1));
    const bands = hopBands ? every : every.slice(0, 1);
    if (bands.length === 0) return;
    // With a priority fan its frequency comes round between every other one,
    // and for longer.
    const prioritised = preferred >= 0 && bands.length > 1;
    const turns = prioritised
      ? bands.slice(1).flatMap((other) => [
          { band: bands[0], ms: PRIORITY_TURN_MS },
          { band: other, ms: TURN_MS },
        ])
      : bands.map((each) => ({ band: each, ms: TURN_MS }));
    const now = this.now();
    this.turn.index %= turns.length;
    if (bands.length > 1 && this.running) {
      // Not in the middle of a press, and not straight after one.
      const pressed =
        this.running.finder.busy ||
        this.running.channels.some((each) => each.finder.busy);
      const stay = Math.min(
        pressed ? Infinity : this.turn.stayUntil,
        this.turn.since + MAX_STAY_MS,
      );
      if (now - this.turn.since >= turns[this.turn.index].ms && now >= stay)
        this.turn.index++;
    }
    if (bands.length > 1 !== this.takingTurns) {
      this.takingTurns = bands.length > 1;
      if (this.takingTurns) {
        this.logger.log(
          `Taking turns between ${bands.map((each) => `${each.frequencyHz} Hz`).join(' and ')}`,
        );
      }
    }
    this.turn.index %= turns.length;
    const { band, ms: turnMs } = turns[this.turn.index];
    const priority = prioritised ? bands[0].inside : [];
    const inside = bands.flatMap((each) => each.inside);
    const outside = asking.filter((fan) => !inside.includes(fan));
    const listenedTo = bands.map((each) => each.frequencyHz);

    const plan = this.capture.streamPlan(band.frequencyHz);
    if (!plan) return;
    const frequencies = [
      ...new Set(band.inside.map((fan) => fan.rf.frequencyHz)),
    ].sort((a, b) => a - b);
    const setup = JSON.stringify([plan.tool, plan.args, frequencies]);
    if (this.running?.setup !== setup) {
      await this.stop();
      if (now - this.failedAt < RETRY_MS) {
        this.report(listenedTo, inside, outside, priority, {
          problem: this.problem,
        });
        return;
      }
      this.start(band.frequencyHz, plan, frequencies, setup);
      this.turn.since = now;
      this.turn.stayUntil = 0;
    }
    clearTimeout(this.turnTimer);
    if (bands.length > 1) {
      // The next frequency's turn comes round without waiting for the regular check.
      const left = this.turn.since + turnMs - now;
      this.turnTimer = setTimeout(
        () => void this.reconcile(),
        Math.max(left, 250) + 20,
      );
      this.turnTimer.unref();
    }
    this.report(listenedTo, inside, outside, priority, { problem: null });
  }

  private start(
    frequencyHz: number,
    plan: StreamPlan,
    frequencies: number[],
    setup: string,
  ): void {
    const stream = this.streamer(plan.tool, plan.args);
    const running: Running = {
      stream,
      frequencyHz,
      plan,
      setup,
      finder: new BurstFinder(plan.format),
      channels: frequencies.map((hz) => {
        const mixer = new Channelizer(plan.format, hz - plan.centreHz);
        return {
          frequencyHz: hz,
          mixer,
          finder: new BurstFinder(mixer.format),
        };
      }),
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
    // Taking turns would otherwise fill the log with a line every few seconds.
    if (!this.takingTurns)
      this.logger.log(`Listening for remotes near ${frequencyHz} Hz`);
  }

  private async stop(): Promise<void> {
    const running = this.running;
    if (!running) return;
    this.running = null;
    await running.stream.stop();
    if (!this.takingTurns) this.logger.log('Stopped listening for remotes');
  }

  private report(
    frequenciesHz: number[],
    inside: Fan[],
    outside: Fan[],
    priority: Fan[],
    { problem }: { problem: string | null },
  ): void {
    this.capture.setListening({
      active: this.running !== null,
      frequenciesHz: this.running ? frequenciesHz : [],
      fanIds: this.running ? inside.map((fan) => fan.id) : [],
      outOfRangeFanIds: this.running ? outside.map((fan) => fan.id) : [],
      priorityFanIds: this.running ? priority.map((fan) => fan.id) : [],
      problem: this.running ? null : problem,
      lastHeard: this.lastHeard,
    });
  }

  private hear(running: Running, samples: Buffer): void {
    if (this.running !== running) return;
    // A press loud enough for both is found twice, and counted once.
    const found: {
      burst: Burst;
      format: IqFormat;
      frequencyHz: number | null;
    }[] = [];
    for (const burst of running.finder.push(samples)) {
      found.push({ burst, format: running.plan.format, frequencyHz: null });
    }
    for (const channel of running.channels) {
      for (const burst of channel.finder.push(channel.mixer.push(samples))) {
        found.push({
          burst,
          format: channel.mixer.format,
          frequencyHz: channel.frequencyHz,
        });
      }
    }
    if (found.length === 0) return;
    // The last sample just arrived, so the stream's clock can be read off ours.
    const streamStartedAt = this.now() - running.finder.positionMs;
    for (const { burst, format, frequencyHz } of found) {
      void this.consider(
        running,
        burst,
        format,
        frequencyHz,
        streamStartedAt,
      ).catch((error: unknown) => {
        this.logger.error(`Could not act on what was heard: ${String(error)}`);
      });
    }
  }

  /**
   * `frequencyHz` is the one frequency the burst was heard on, or null when it
   * was heard across the whole band.
   */
  private async consider(
    running: Running,
    burst: Burst,
    format: IqFormat,
    frequencyHz: number | null,
    streamStartedAt: number,
  ): Promise<void> {
    const from = streamStartedAt + burst.startMs;
    const to = streamStartedAt + burst.endMs;
    const own = this.activity.overlaps(from - OWN_AFTER_MS, to + OWN_BEFORE_MS);

    const decoded = decodeOok(burst.iq, format);
    const heard = decoded.candidates
      .filter((candidate) => candidate.seen >= MIN_SEEN)
      .map((candidate) => candidate.code);

    // The fans whose remotes are in the stretch the receiver is on just now.
    const fans = this.fans
      .list()
      .filter(
        (fan) =>
          fan.followRemote &&
          fan.rf.frequencyHz >= running.frequencyHz &&
          fan.rf.frequencyHz <= running.frequencyHz + running.plan.spanHz &&
          (frequencyHz === null || fan.rf.frequencyHz === frequencyHz),
      );
    const matches =
      heard.length === 0
        ? []
        : fans
            .map((fan) => ({ fan, match: controlFor(fan, heard) }))
            .filter(
              (each): each is { fan: Fan; match: HeardControl } =>
                each.match !== null,
            );

    // Everything heard goes in the log, whether or not it is any fan's.
    const top = decoded.candidates[0];
    if (top) {
      const first = matches[0];
      this.log.heard({
        at: new Date(from).toISOString(),
        atMs: from,
        code: heard[0] ?? top.code,
        seen:
          decoded.candidates.find(
            (each) => each.code === (heard[0] ?? top.code),
          )?.seen ?? top.seen,
        strengthDb: decoded.strengthDb,
        symbolUs: decoded.symbolUs,
        frequencyHz: frequencyHz ?? running.frequencyHz,
        match: first
          ? {
              fanId: first.fan.id,
              fanName: first.fan.name,
              what: first.match.label,
            }
          : null,
        own,
      });
    }
    if (own || matches.length === 0) return;

    let changed = false;
    for (const { fan, match } of matches) {
      const key = `${fan.id} ${JSON.stringify(match.control)}`;
      const before = this.presses.get(key);
      const samePress =
        before !== undefined && burst.startMs - before.endMs < SAME_PRESS_MS;
      const press: Press = {
        endMs: Math.max(burst.endMs, samePress ? before.endMs : 0),
        strengthDb: Math.max(
          decoded.strengthDb,
          samePress ? before.strengthDb : 0,
        ),
      };
      this.presses.set(key, press);
      if (samePress) {
        // Still held, or the same press heard the other way: only how clearly
        // it came through can have changed.
        if (
          this.lastHeard &&
          this.lastHeardKey === key &&
          this.lastHeard.strengthDb < press.strengthDb
        ) {
          this.lastHeard = { ...this.lastHeard, strengthDb: press.strengthDb };
          changed = true;
        }
        continue;
      }

      this.logger.log(
        `Remote: ${fan.name}, ${match.label} (${decoded.strengthDb} dB)`,
      );
      // Set before anything is awaited: the next turn must not start meanwhile.
      this.turn.stayUntil = this.now() + STAY_AFTER_PRESS_MS;
      await this.fans.pressedOnRemote(fan.id, match.control);
      this.lastHeardKey = key;
      this.lastHeard = {
        fanId: fan.id,
        what: match.label,
        at: new Date(this.now()).toISOString(),
        // It may have been heard more clearly the other way in the meantime.
        strengthDb: this.presses.get(key)?.strengthDb ?? press.strengthDb,
      };
      changed = true;
    }
    // Open pages show what was last heard.
    if (changed && this.running === running) await this.reconcile();
  }
}

import type { IqFormat } from './ook-decoder.js';

/** A stretch of the stream in which something was transmitting. */
export interface Burst {
  /** The raw samples, with a little quiet before and after. */
  iq: Buffer;
  /** Where it starts and ends, in milliseconds of samples since the stream began. */
  startMs: number;
  endMs: number;
}

/** Loudness is judged a millisecond at a time. */
const BLOCK_MS = 1;
/** Quiet kept in front of a burst, so the decoder can tell signal from background. */
const LEAD_MS = 60;
/** This much quiet means the button was let go (the gap between repeats is ~12 ms). */
const QUIET_MS = 120;
/** A held button is handed over in pieces this long, so it is acted on promptly. */
const MAX_MS = 700;
/** Shorter than this is a click of interference, not a remote. */
const MIN_LOUD_MS = 10;
/**
 * A block this many times louder than the background is part of a
 * transmission. Low on purpose: a false alarm costs one decoding that finds
 * nothing, a missed press leaves the app out of step.
 */
const RISE = 2.5;
/** Loudness is estimated from this many samples a second: plenty, and cheap on a Pi. */
const ESTIMATE_RATE = 250_000;
/** Blocks used to learn the background before anything is looked for. */
const WARM_UP = 50;

/**
 * Watches a continuous stream of samples and hands back the pieces in which
 * something transmitted, so that only those are decoded. Listening around the
 * clock then costs almost nothing while the air is quiet.
 */
export class BurstFinder {
  private readonly blockBytes: number;
  private carry: Buffer = Buffer.alloc(0);
  /** The most recent quiet blocks. */
  private lead: Buffer[] = [];
  private burst: Buffer[] | null = null;
  private burstStart = 0;
  /** Quiet blocks at the end of the burst so far, and loud and quiet ones in all. */
  private trailing = 0;
  private loud = 0;
  private quiet = 0;
  /** Power of the background. */
  private floor = 0;
  private warmUp: number[] = [];
  /** Whole blocks seen since the stream began. */
  private blocks = 0;

  /** Every how many samples one is looked at. */
  private readonly step: number;

  constructor(private readonly format: IqFormat) {
    this.blockBytes = 2 * Math.round((format.sampleRate * BLOCK_MS) / 1000);
    this.step = Math.max(1, Math.round(format.sampleRate / ESTIMATE_RATE));
  }

  /** How much of the stream has been looked at, in milliseconds. */
  get positionMs(): number {
    return this.blocks * BLOCK_MS;
  }

  /** True while something is transmitting: its burst has not ended yet. */
  get busy(): boolean {
    return this.burst !== null;
  }

  /** Takes the next samples and returns the bursts that ended in them. */
  push(chunk: Buffer): Burst[] {
    const done: Burst[] = [];
    const data = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk;
    let at = 0;
    for (; at + this.blockBytes <= data.length; at += this.blockBytes) {
      const burst = this.take(data.subarray(at, at + this.blockBytes));
      if (burst) done.push(burst);
    }
    this.carry = Buffer.from(data.subarray(at));
    return done;
  }

  private take(block: Buffer): Burst | null {
    const power = this.power(block);
    this.blocks++;

    if (this.warmUp.length < WARM_UP) {
      this.warmUp.push(power);
      if (this.warmUp.length === WARM_UP) {
        this.floor = [...this.warmUp].sort((a, b) => a - b)[WARM_UP / 2];
      }
      this.keepLead(block);
      return null;
    }

    const isLoud = power > Math.max(this.floor, 0.5) * RISE;

    if (this.burst === null) {
      if (!isLoud) {
        this.floor += (power - this.floor) * 0.02;
        this.keepLead(block);
        return null;
      }
      this.burstStart = this.blocks - 1 - this.lead.length;
      this.burst = [...this.lead, block];
      this.lead = [];
      this.trailing = 0;
      this.loud = 1;
      this.quiet = 0;
      return null;
    }

    this.burst.push(block);
    if (isLoud) {
      this.loud++;
      this.trailing = 0;
    } else {
      this.quiet++;
      this.trailing++;
    }

    const letGo = this.trailing >= QUIET_MS / BLOCK_MS;
    const longEnough = this.blocks - this.burstStart >= MAX_MS / BLOCK_MS;
    if (!letGo && !longEnough) return null;

    const blocks = this.burst;
    const loud = this.loud;
    const wasSteady = !letGo && this.quiet * 20 < blocks.length;
    this.burst = null;
    if (letGo) {
      // The quiet at the end is also the quiet in front of whatever comes next.
      this.lead = blocks.slice(-LEAD_MS / BLOCK_MS);
    }
    if (wasSteady) {
      // A remote is silent between repeats. Something that never lets up is
      // interference: call it the background, or it would be decoded forever.
      this.floor = power;
      return null;
    }
    if (loud < MIN_LOUD_MS / BLOCK_MS) return null;
    return {
      iq: Buffer.concat(blocks),
      startMs: this.burstStart * BLOCK_MS,
      endMs: this.blocks * BLOCK_MS,
    };
  }

  private keepLead(block: Buffer): void {
    this.lead.push(block);
    if (this.lead.length > LEAD_MS / BLOCK_MS) this.lead.shift();
  }

  /** Mean power of a block, around the middle of the receiver's range. */
  private power(block: Buffer): number {
    let sum = 0;
    let count = 0;
    const stride = 2 * this.step;
    if (this.format.signed) {
      for (let i = 0; i + 1 < block.length; i += stride) {
        const a = (block[i] << 24) >> 24;
        const b = (block[i + 1] << 24) >> 24;
        sum += a * a + b * b;
        count++;
      }
    } else {
      for (let i = 0; i + 1 < block.length; i += stride) {
        const a = block[i] - 127.5;
        const b = block[i + 1] - 127.5;
        sum += a * a + b * b;
        count++;
      }
    }
    return count > 0 ? sum / count : 0;
  }
}

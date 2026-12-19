import type { IqFormat } from './ook-decoder.js';

/** Width of the slice kept around the remote's frequency, and its sample rate. */
const CHANNEL_HZ = 125_000;
const TABLE_BITS = 12;
const TABLE_SIZE = 1 << TABLE_BITS;

const COS = new Float32Array(TABLE_SIZE);
const SIN = new Float32Array(TABLE_SIZE);
for (let k = 0; k < TABLE_SIZE; k++) {
  COS[k] = Math.cos((2 * Math.PI * k) / TABLE_SIZE);
  SIN[k] = Math.sin((2 * Math.PI * k) / TABLE_SIZE);
}

/**
 * Cuts a narrow slice out of what the receiver hears, centred on one remote's
 * frequency.
 *
 * A receiver takes in a megahertz or two at once, and the background noise of
 * all of it competes with the remote. A remote only uses a few kilohertz, so
 * keeping an eighth (RTL-SDR) or a sixteenth (HackRF) of the band leaves that
 * much less noise against the same signal: a press that was lost in the
 * background stands out again.
 *
 * Samples come out as signed 8-bit pairs at 125 kHz, so they can be searched
 * and decoded exactly like the receiver's own.
 */
export class Channelizer {
  readonly format: IqFormat;
  private readonly every: number;
  private readonly middle: number;
  /** Position of the oscillator, as a fraction of a turn scaled to 32 bits. */
  private phase = 0;
  private readonly turn: number;
  private sumI = 0;
  private sumQ = 0;
  private count = 0;
  /** A sample cut in half by the end of a chunk. */
  private half: number | null = null;

  /** `offsetHz` is the remote's frequency relative to where the receiver is tuned. */
  constructor(input: IqFormat, offsetHz: number) {
    this.every = Math.max(1, Math.round(input.sampleRate / CHANNEL_HZ));
    this.format = { sampleRate: input.sampleRate / this.every, signed: true };
    this.middle = input.signed ? 0 : 127.5;
    // Turning the other way brings the remote's frequency to the middle.
    this.turn = Math.round((-offsetHz / input.sampleRate) * 2 ** 32) | 0;
    this.signed = input.signed;
  }

  private readonly signed: boolean;

  /** Takes the next samples and returns the slice of them, a fraction as many. */
  push(chunk: Buffer): Buffer {
    let data = chunk;
    if (this.half !== null) {
      data = Buffer.concat([Buffer.from([this.half]), chunk]);
      this.half = null;
    }
    const pairs = data.length >> 1;
    if (data.length & 1) this.half = data[data.length - 1];

    const out = Buffer.allocUnsafe(2 * Math.floor((this.count + pairs) / this.every));
    // Read as what they are, so the loop below has nothing to decide per sample.
    const samples: ArrayLike<number> = this.signed
      ? new Int8Array(data.buffer, data.byteOffset, 2 * pairs)
      : data;
    const { every, middle, turn } = this;
    let { phase, sumI, sumQ, count } = this;
    let o = 0;
    for (let i = 0; i < 2 * pairs; i += 2) {
      const a = samples[i] - middle;
      const b = samples[i + 1] - middle;
      const at = phase >>> (32 - TABLE_BITS);
      const c = COS[at];
      const s = SIN[at];
      // Adding up is the filter: what is not near the middle cancels itself out.
      sumI += a * c - b * s;
      sumQ += a * s + b * c;
      phase = (phase + turn) | 0;
      if (++count === every) {
        // Loud signals are clipped. On-off keying does not mind, and it keeps
        // the faint ones, which are the point, well clear of rounding.
        out[o++] = sumI > 127 ? 127 : sumI < -127 ? -127 : Math.round(sumI);
        out[o++] = sumQ > 127 ? 127 : sumQ < -127 ? -127 : Math.round(sumQ);
        sumI = 0;
        sumQ = 0;
        count = 0;
      }
    }
    this.phase = phase;
    this.sumI = sumI;
    this.sumQ = sumQ;
    this.count = count;
    return out;
  }
}

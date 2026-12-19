import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BurstFinder, type Burst } from './burst-finder.js';
import { Channelizer } from './channelizer.js';
import { decodeOok, type IqFormat } from './ook-decoder.js';

const recordings = join(import.meta.dirname, '..', '..', '..');
const wide: IqFormat = { sampleRate: 1_000_000, signed: true };
const LOW = '1011001001001001011001001011001001001';
/** Where the remote sits in the recording, relative to its centre. */
const REMOTE_HZ = -171_000;

/** A sine wave at `hz`, `amplitude` strong, as a receiver would deliver it. */
function tone(hz: number, amplitude: number, samples: number, format: IqFormat): Buffer {
  const out = Buffer.alloc(2 * samples);
  for (let n = 0; n < samples; n++) {
    const angle = (2 * Math.PI * hz * n) / format.sampleRate;
    const i = Math.round(amplitude * Math.cos(angle));
    const q = Math.round(amplitude * Math.sin(angle));
    out[2 * n] = format.signed ? i & 0xff : i + 128;
    out[2 * n + 1] = format.signed ? q & 0xff : q + 128;
  }
  return out;
}

/** Mean power of signed 8-bit pairs, ignoring the first few while it settles. */
function power(iq: Buffer): number {
  const samples = new Int8Array(iq.buffer, iq.byteOffset, iq.length);
  let sum = 0;
  for (let i = 16; i < samples.length; i++) sum += samples[i] * samples[i];
  return sum / ((samples.length - 16) / 2);
}

/**
 * The recording as it would sound from much further away: the remote `fainter`
 * times weaker, under background noise of `noise` per sample.
 */
function fromAfar(iq: Buffer, fainter: number, noise: number): Buffer {
  let seed = 987654321;
  const uniform = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 8) / 2 ** 24;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(uniform() + 1e-9)) * Math.cos(2 * Math.PI * uniform());
  const samples = new Int8Array(iq.buffer, iq.byteOffset, iq.length);
  const out = Buffer.alloc(iq.length);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.round(samples[i] / fainter + noise * gauss());
    out[i] = Math.max(-127, Math.min(127, value)) & 0xff;
  }
  return out;
}

function hear(samples: Buffer, format: IqFormat, mixer?: Channelizer): Burst[] {
  const finder = new BurstFinder(mixer?.format ?? format);
  const bursts: Burst[] = [];
  for (let at = 0; at < samples.length; at += 65_536) {
    const piece = samples.subarray(at, at + 65_536);
    bursts.push(...finder.push(mixer ? mixer.push(piece) : piece));
  }
  return bursts;
}

describe('Channelizer', () => {
  it('keeps what is on the remote’s frequency and drops what is far from it', () => {
    const on = new Channelizer(wide, 125_000).push(tone(125_000, 6, 80_000, wide));
    const near = new Channelizer(wide, 125_000).push(tone(145_000, 6, 80_000, wide));
    const far = new Channelizer(wide, 125_000).push(tone(-300_000, 6, 80_000, wide));

    expect(on.length).toBe(20_000);
    // Eight samples added up: eight times the amplitude.
    expect(power(on)).toBeGreaterThan(0.9 * (6 * 8) ** 2);
    // A remote 20 kHz off its nominal frequency is barely touched.
    expect(power(near)).toBeGreaterThan(0.8 * power(on));
    expect(power(far)).toBeLessThan(0.02 * power(on));
  });

  it('works the same on the unsigned samples of an RTL-SDR, and on a HackRF’s 2 MHz', () => {
    const rtl = { sampleRate: 1_000_000, signed: false };
    const hackrf = { sampleRate: 2_000_000, signed: true };

    const fromRtl = new Channelizer(rtl, 125_000);
    const fromHackrf = new Channelizer(hackrf, 250_000);

    expect(fromRtl.format).toEqual({ sampleRate: 125_000, signed: true });
    expect(fromHackrf.format).toEqual({ sampleRate: 125_000, signed: true });
    expect(power(fromRtl.push(tone(125_000, 6, 80_000, rtl)))).toBeGreaterThan(2000);
    expect(power(fromHackrf.push(tone(250_000, 3, 160_000, hackrf)))).toBeGreaterThan(2000);
    // Silence from an RTL-SDR is the middle of its range, not a signal.
    expect(power(new Channelizer(rtl, 125_000).push(Buffer.alloc(160_000, 128)))).toBeLessThan(40);
  });

  it('gives the same result however the samples are cut into pieces', () => {
    const samples = tone(100_000, 5, 50_001, wide).subarray(0, 100_001);
    const whole = new Channelizer(wide, 90_000).push(samples);

    const mixer = new Channelizer(wide, 90_000);
    const pieces: Buffer[] = [];
    for (let at = 0; at < samples.length; at += 777) {
      pieces.push(mixer.push(samples.subarray(at, at + 777)));
    }

    expect(Buffer.concat(pieces).equals(whole)).toBe(true);
  });

  it('hears a press that is lost in the background of the whole band', () => {
    const press = readFileSync(join(recordings, 'fan low button.complex16s'));
    // The remote an eighth as strong, well under the background of the whole band.
    const faint = fromAfar(press, 8, 3);
    const codes = (bursts: Burst[], format: IqFormat) =>
      bursts.flatMap((burst) =>
        decodeOok(burst.iq, format)
          .candidates.filter((candidate) => candidate.seen >= 2)
          .map((candidate) => candidate.code),
      );

    const mixer = new Channelizer(wide, REMOTE_HZ);
    const narrow = hear(faint, wide, mixer);

    expect(codes(hear(faint, wide), wide)).toEqual([]);
    expect(codes(narrow, mixer.format)).toContain(LOW);
    // And it says when, on the same clock as the receiver's own samples.
    const [clear] = hear(press, wide);
    expect(Math.abs(narrow[0].startMs - clear.startMs)).toBeLessThan(30);
  });
});

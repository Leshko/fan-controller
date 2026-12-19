import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BurstFinder, type Burst } from './burst-finder.js';
import { decodeOok } from './ook-decoder.js';

/** The recordings of the original remote: one press each, with quiet either side. */
const recordings = join(import.meta.dirname, '..', '..', '..');
const format = { sampleRate: 1_000_000, signed: true };
const load = (name: string) => readFileSync(join(recordings, `${name}.complex16s`));
const LOW = '1011001001001001011001001011001001001';
const LIGHT = '1011001001001001011001001001001001011';

/** Feeds samples the way a pipe delivers them: in pieces of no particular size. */
function feed(finder: BurstFinder, samples: Buffer, pieceBytes = 37_123): Burst[] {
  const bursts: Burst[] = [];
  for (let at = 0; at < samples.length; at += pieceBytes) {
    bursts.push(...finder.push(samples.subarray(at, at + pieceBytes)));
  }
  return bursts;
}

const codes = (burst: Burst) =>
  decodeOok(burst.iq, format)
    .candidates.filter((candidate) => candidate.seen >= 2)
    .map((candidate) => candidate.code);

describe('BurstFinder', () => {
  it('hands back a press of the remote, ready to decode', () => {
    const finder = new BurstFinder(format);

    const bursts = feed(finder, load('fan low button'));

    expect(bursts).toHaveLength(1);
    expect(codes(bursts[0])).toContain(LOW);
    // The press, not the whole recording around it.
    expect(bursts[0].endMs - bursts[0].startMs).toBeLessThan(700);
    expect(bursts[0].iq.length).toBe((bursts[0].endMs - bursts[0].startMs) * 2000);
  });

  it('tells two presses apart and says when each happened', () => {
    const finder = new BurstFinder(format);
    const low = load('fan low button');
    const light = load('Fan Light Button');

    const bursts = [...feed(finder, low), ...feed(finder, light)];

    expect(bursts).toHaveLength(2);
    expect(codes(bursts[0])).toContain(LOW);
    expect(codes(bursts[1])).toContain(LIGHT);
    expect(bursts[1].startMs).toBeGreaterThan(bursts[0].endMs + 500);
    expect(bursts[1].startMs).toBeGreaterThan(low.length / 2000);
    expect(finder.positionMs).toBe(Math.floor((low.length + light.length) / 2000));
  });

  it('finds the same press whatever size the pieces arrive in', () => {
    const samples = load('fan low button');

    const sizes = [2001, 65_536, samples.length].map((pieceBytes) => {
      const [burst] = feed(new BurstFinder(format), samples, pieceBytes);
      return [burst.startMs, burst.endMs];
    });

    expect(sizes[1]).toEqual(sizes[0]);
    expect(sizes[2]).toEqual(sizes[0]);
  });

  it('hands over a held button in pieces that follow straight on', () => {
    const samples = load('fan low button');
    const [press] = feed(new BurstFinder(format), samples);
    // The loud part of the press, repeated: the button kept down for seconds.
    const from = (press.startMs + 80) * 2000;
    const to = (press.endMs - 140) * 2000;
    const held = Buffer.concat([
      samples.subarray(0, from),
      ...Array.from({ length: 12 }, () => samples.subarray(from, to)),
      samples.subarray(to),
    ]);

    const bursts = feed(new BurstFinder(format), held);

    expect(bursts.length).toBeGreaterThan(2);
    for (let i = 1; i < bursts.length; i++) {
      expect(bursts[i].startMs - bursts[i - 1].endMs).toBeLessThan(100);
    }
    for (const burst of bursts) {
      expect(burst.endMs - burst.startMs).toBeLessThanOrEqual(700);
    }
  });

  it('finds nothing in noise, and stops looking at a carrier that never lets up', () => {
    let seed = 12345;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 16) % 16;
    };
    const unsigned = { sampleRate: 1_000_000, signed: false };
    const noise = Buffer.from(Uint8Array.from({ length: 2_000_000 }, () => 120 + random()));
    const carrier = Buffer.from(
      Uint8Array.from({ length: 8_000_000 }, (_, i) => (i % 2 === 0 ? 200 : 60) + random()),
    );

    const finder = new BurstFinder(unsigned);
    expect(feed(finder, noise)).toEqual([]);
    expect(feed(finder, carrier)).toEqual([]);
    expect(feed(finder, noise)).toEqual([]);
  });
});

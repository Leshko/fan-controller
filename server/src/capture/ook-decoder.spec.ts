import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeOok } from './ook-decoder.js';

/**
 * The recordings of the original remote, made with a HackRF. Each must decode
 * to the code that has been driving the real fan.
 */
const recordings = join(import.meta.dirname, '..', '..', '..');
const format = { sampleRate: 1_000_000, signed: true };
const load = (name: string) => readFileSync(join(recordings, `${name}.complex16s`));

/** sendook codes may end in silence; a recording cannot tell that from the gap. */
const trimmed = (code: string) => code.replace(/0+$/, '');

describe('decodeOok', () => {
  it.each([
    ['Fan Light Button', '101100100100100101100100100100100101100'],
    ['fan off button', '101100100100100101100100100100101100100'],
    ['fan low button', '101100100100100101100100101100100100100'],
    ['fan med button', '101100100100100101100101100100100100100'],
    // The code in cmds.yml starts one symbol late; this is what the remote sends.
    ['fan high button', '101100100100100101101100100100100100100'],
  ])('reads the code out of "%s"', (name, code) => {
    const decoded = decodeOok(load(name), format);

    expect(decoded.candidates[0].code).toBe(trimmed(code));
    expect(decoded.candidates[0].seen).toBeGreaterThanOrEqual(4);
  });

  it('measures the symbol length and the gap between repeats', () => {
    const decoded = decodeOok(load('fan low button'), format);

    expect(decoded.symbolUs).toBeGreaterThan(330);
    expect(decoded.symbolUs).toBeLessThan(365);
    expect(decoded.pauseUs).toBeGreaterThan(10_000);
    expect(decoded.pauseUs).toBeLessThan(14_000);
    expect(decoded.strengthDb).toBeGreaterThan(10);
  });

  it('finds the same carrier in every recording of one remote', () => {
    const offsets = ['fan low button', 'fan med button', 'fan off button'].map(
      (name) => decodeOok(load(name), format).offsetHz ?? Number.NaN,
    );

    expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(5_000);
  });

  it('reads an unsigned recording the same way', () => {
    const signed = load('fan med button');
    const unsigned = Uint8Array.from(signed, (byte) => byte ^ 0x80);

    expect(decodeOok(unsigned, { sampleRate: 1_000_000, signed: false }).candidates).toEqual(
      decodeOok(signed, format).candidates,
    );
  });

  it('hears nothing in noise', () => {
    // A fixed pseudo-random sequence, so the test is the same on every run.
    let seed = 12345;
    const noise = Uint8Array.from({ length: 2_000_000 }, () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return 120 + ((seed >> 16) % 16);
    });

    const decoded = decodeOok(noise, { sampleRate: 1_000_000, signed: false });

    expect(decoded.candidates).toEqual([]);
    expect(decoded.symbolUs).toBeNull();
  });

  it('hears nothing in an empty recording', () => {
    expect(decodeOok(new Uint8Array(0), format).candidates).toEqual([]);
  });
});

/**
 * Turns a recording of a remote into what sendook needs to replay it: the
 * string of on/off symbols, how long one symbol lasts, and the gap between
 * repeats.
 *
 * Works on on-off keying only, which is what these remotes use: the carrier is
 * either there or not, so the loudness of the recording over time is the code.
 */

/** Raw 8-bit IQ pairs, as rtl_sdr (unsigned) and hackrf_transfer (signed) write them. */
export interface IqFormat {
  sampleRate: number;
  signed: boolean;
}

export interface CodeCandidate {
  code: string;
  /** How many times this exact code was heard in the recording. */
  seen: number;
}

export interface DecodedSignal {
  /** How far the loudest part stands above the background, in dB. */
  strengthDb: number;
  /** Length of one symbol in microseconds; null when nothing was heard. */
  symbolUs: number | null;
  /** Silence between repeats of the code; null when it was heard only once. */
  pauseUs: number | null;
  /** Where the carrier sits relative to the frequency the receiver was tuned to. */
  offsetHz: number | null;
  /** Most heard first; ties go to the one heard earlier. */
  candidates: CodeCandidate[];
}

/** Loudness is tracked in 10 microsecond steps: fine enough for any remote. */
const ENVELOPE_RATE = 100_000;
/** Below this the "signal" is the background noise itself. */
const MIN_STRENGTH_DB = 6;
/** Blips shorter than this are noise, not symbols. */
const GLITCH_US = 40;
const MAX_CODE_LENGTH = 1024;
const FFT_SIZE = 4096;

interface Run {
  high: boolean;
  us: number;
  /** Envelope index where the run starts. */
  at: number;
}

interface Frame {
  runs: Run[];
  at: number;
}

export function decodeOok(
  iq: Uint8Array,
  format: IqFormat,
  /** Leading part to ignore while the receiver settles. */
  skipMs = 0,
): DecodedSignal {
  const nothing = (strengthDb: number): DecodedSignal => ({
    strengthDb,
    symbolUs: null,
    pauseUs: null,
    offsetHz: null,
    candidates: [],
  });

  const samples: ArrayLike<number> = format.signed
    ? new Int8Array(iq.buffer, iq.byteOffset, iq.length)
    : iq;
  const total = iq.length >> 1;
  const first = Math.min(total, Math.round((skipMs / 1000) * format.sampleRate));
  const block = Math.max(1, Math.round(format.sampleRate / ENVELOPE_RATE));
  const points = Math.floor((total - first) / block);
  if (points < 1000) return nothing(0);
  const pointUs = (block / format.sampleRate) * 1e6;

  // Receivers add a constant offset; left in, it would look like a carrier.
  let meanI = 0;
  let meanQ = 0;
  {
    let count = 0;
    for (let i = first; i < total; i += 8) {
      meanI += samples[2 * i];
      meanQ += samples[2 * i + 1];
      count++;
    }
    meanI /= count;
    meanQ /= count;
  }

  const power = new Float32Array(points);
  for (let p = 0, i = 2 * first; p < points; p++) {
    let sum = 0;
    for (let k = 0; k < block; k++) {
      const a = samples[i++] - meanI;
      const b = samples[i++] - meanQ;
      sum += a * a + b * b;
    }
    power[p] = sum / block;
  }
  // Smoothed over the neighbours either side. Where a point is a single sample
  // (a narrow slice of the band has few of them) one neighbour is too little
  // to tell a faint signal from noise, so more are taken: about 70 µs worth,
  // still well inside one symbol.
  const reach = Math.max(1, Math.ceil(4 / block));
  const envelope = new Float32Array(points);
  if (reach === 1) {
    for (let p = 0; p < points; p++) {
      const before = power[p > 0 ? p - 1 : p];
      const after = power[p < points - 1 ? p + 1 : p];
      envelope[p] = (before + power[p] + after) / 3;
    }
  } else {
    let sum = 0;
    let from = 0;
    let to = 0;
    for (let p = 0; p < points; p++) {
      while (to < points && to <= p + reach) sum += power[to++];
      while (from < p - reach) sum -= power[from++];
      envelope[p] = sum / (to - from);
    }
  }

  const sorted = new Float32Array(Math.min(points, 50_000));
  for (let k = 0; k < sorted.length; k++) {
    sorted[k] = envelope[Math.floor((k / sorted.length) * points)];
  }
  sorted.sort();
  const floor = Math.max(sorted[Math.floor(sorted.length * 0.5)], 1e-3);
  const peak = sorted[Math.floor(sorted.length * 0.999)];
  const strengthDb = Math.round(10 * Math.log10(Math.max(peak, 1e-3) / floor) * 10) / 10;
  if (strengthDb < MIN_STRENGTH_DB) return nothing(strengthDb);
  const threshold = ((Math.sqrt(floor) + Math.sqrt(peak)) / 2) ** 2;

  const runs = cleanRuns(envelope, threshold, pointUs);
  if (runs.filter((run) => run.high).length < 4) return nothing(strengthDb);

  const durations = runs.map((run) => run.us).sort((a, b) => a - b);
  const roughUnit = durations[Math.floor(durations.length * 0.15)];

  // The code repeats while the button is held. The silence between repeats is
  // the longest gap that keeps coming back; anything that long ends a frame.
  // (The quiet before and after a press is longer still, but does not recur
  // the way the gap inside a press does.)
  const longLows = runs
    .filter((run) => !run.high && run.us > roughUnit * 6)
    .map((run) => run.us)
    .sort((a, b) => b - a);
  const alike = longLows.map(
    (gap) => longLows.filter((other) => Math.abs(other - gap) <= gap * 0.15).length,
  );
  const often = Math.max(2, Math.ceil(Math.max(0, ...alike) / 2));
  const repeatGap = longLows.find((_, i) => alike[i] >= often);
  const splitUs = repeatGap === undefined ? roughUnit * 6 : repeatGap * 0.85;

  const frames: Frame[] = [];
  const gaps: number[] = [];
  let current: Run[] = [];
  const close = () => {
    while (current.length > 0 && !current[current.length - 1].high) current.pop();
    if (current.filter((run) => run.high).length >= 4) {
      frames.push({ runs: current, at: current[0].at });
    }
    current = [];
  };
  for (const run of runs) {
    if (!run.high && run.us >= splitUs) {
      if (current.length > 0 && repeatGap !== undefined && run.us <= repeatGap * 3) {
        gaps.push(run.us);
      }
      close();
    } else if (current.length > 0 || run.high) {
      current.push(run);
    }
  }
  close();
  if (frames.length === 0) return nothing(strengthDb);

  // Every run is a whole number of symbols. Start from the shortest run that
  // keeps showing up, then let all the runs vote on the exact length.
  const inFrame = frames.flatMap((frame) => frame.runs.map((run) => run.us));
  let unit = roughUnit;
  for (let pass = 0; pass < 3; pass++) {
    let length = 0;
    let symbols = 0;
    for (const us of inFrame) {
      const k = Math.max(1, Math.round(us / unit));
      if (k <= 8) {
        length += us;
        symbols += k;
      }
    }
    if (symbols > 0) unit = length / symbols;
  }

  const seen = new Map<string, number>();
  for (const frame of frames) {
    let code = '';
    for (const run of frame.runs) {
      code += (run.high ? '1' : '0').repeat(Math.max(1, Math.round(run.us / unit)));
      if (code.length > MAX_CODE_LENGTH) break;
    }
    if (code.length <= MAX_CODE_LENGTH) seen.set(code, (seen.get(code) ?? 0) + 1);
  }
  // Map keeps insertion order and sort is stable, so ties stay "earliest first".
  const candidates = [...seen.entries()]
    .map(([code, count]) => ({ code, seen: count }))
    .sort((a, b) => b.seen - a.seen)
    .slice(0, 4);
  if (candidates.length === 0) return nothing(strengthDb);

  gaps.sort((a, b) => a - b);
  return {
    strengthDb,
    symbolUs: Math.round(unit),
    pauseUs: gaps.length > 0 ? Math.round(gaps[Math.floor(gaps.length / 2)]) : null,
    offsetHz: carrierOffset(samples, total, format.sampleRate, meanI, meanQ, frames, first, block),
    candidates,
  };
}

/** Splits the loudness into on and off stretches, with noise blips folded in. */
function cleanRuns(envelope: Float32Array, threshold: number, pointUs: number): Run[] {
  const runs: Run[] = [];
  const add = (high: boolean, start: number, end: number) => {
    const us = (end - start) * pointUs;
    const last = runs[runs.length - 1];
    if (last && (us < GLITCH_US || last.high === high)) {
      last.us += us;
    } else {
      runs.push({ high, us, at: start });
    }
  };
  let high = envelope[0] > threshold;
  let start = 0;
  for (let p = 1; p < envelope.length; p++) {
    const now = envelope[p] > threshold;
    if (now !== high) {
      add(high, start, p);
      high = now;
      start = p;
    }
  }
  add(high, start, envelope.length);
  return runs;
}

/** Finds the carrier in the spectrum of the frames, relative to the tuned frequency. */
function carrierOffset(
  samples: ArrayLike<number>,
  total: number,
  sampleRate: number,
  meanI: number,
  meanQ: number,
  frames: Frame[],
  first: number,
  block: number,
): number | null {
  const spectrum = new Float64Array(FFT_SIZE);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  let used = 0;
  const step = Math.max(1, Math.floor(frames.length / 32));
  for (let f = 0; f < frames.length; f += step) {
    const start = first + frames[f].at * block;
    if (start + FFT_SIZE > total) continue;
    for (let k = 0; k < FFT_SIZE; k++) {
      re[k] = samples[2 * (start + k)] - meanI;
      im[k] = samples[2 * (start + k) + 1] - meanQ;
    }
    fft(re, im);
    for (let k = 0; k < FFT_SIZE; k++) spectrum[k] += re[k] * re[k] + im[k] * im[k];
    used++;
  }
  if (used === 0) return null;

  let best = 0;
  for (let k = 1; k < FFT_SIZE; k++) if (spectrum[k] > spectrum[best]) best = k;
  const left = spectrum[(best + FFT_SIZE - 1) % FFT_SIZE];
  const right = spectrum[(best + 1) % FFT_SIZE];
  const curve = left - 2 * spectrum[best] + right;
  const fine = curve === 0 ? 0 : (0.5 * (left - right)) / curve;
  let bin = best + fine;
  if (bin > FFT_SIZE / 2) bin -= FFT_SIZE;
  return Math.round((bin * sampleRate) / FFT_SIZE);
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let i = 0; i < n; i += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = i + k;
        const b = a + size / 2;
        const xRe = re[b] * wRe - im[b] * wIm;
        const xIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - xRe;
        im[b] = im[a] - xIm;
        re[a] += xRe;
        im[a] += xIm;
        const next = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = next;
      }
    }
  }
}

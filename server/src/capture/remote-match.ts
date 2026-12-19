import type { Fan, RemoteControl } from '../fans/fans.schemas.js';

export interface HeardControl {
  control: RemoteControl;
  /** What to call it when telling a person, e.g. "Light" or "Medium". */
  label: string;
}

/**
 * Silence at either end of a code cannot be heard: it runs into the gap
 * between repeats. So codes are compared without it.
 */
const audible = (code: string) => code.replace(/^0+|0+$/g, '');

/**
 * How well a code that was heard fits one that is stored. "near" allows for a
 * stored code that was typed in a symbol or two out of step with what the
 * remote sends (the fan does not mind, so such codes are in use).
 */
export function compareCodes(heard: string, stored: string): 'exact' | 'near' | null {
  const a = audible(heard);
  const b = audible(stored);
  if (a === '' || b === '') return null;
  if (a === b) return 'exact';
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 8 && long.length - short.length <= 2 && long.includes(short)
    ? 'near'
    : null;
}

/** Every button of the fan's remote the app has a code for. */
function controlsOf(fan: Fan): (HeardControl & { code: string })[] {
  const controls: (HeardControl & { code: string })[] = [];
  if (fan.light.mode === 'toggle') {
    controls.push({
      control: { kind: 'lightToggle' },
      label: 'Light',
      code: fan.light.toggleCode,
    });
  } else if (fan.light.mode === 'discrete') {
    controls.push(
      { control: { kind: 'light', on: true }, label: 'Light on', code: fan.light.onCode },
      { control: { kind: 'light', on: false }, label: 'Light off', code: fan.light.offCode },
    );
  }
  controls.push({
    control: { kind: 'off' },
    label: fan.fanOffToggles ? 'Power' : 'Fan off',
    code: fan.fanOffCode,
  });
  fan.speeds.forEach((speed, index) =>
    controls.push({
      control: { kind: 'speed', speed: index + 1 },
      label: speed.name,
      code: speed.code,
    }),
  );
  for (const button of fan.buttons) {
    controls.push({
      control: { kind: 'button', id: button.id },
      label: button.name,
      code: button.code,
    });
  }
  return controls;
}

/**
 * Which of the fan's buttons was pressed, given the codes heard (most heard
 * first). Null when none of them is this fan's, or when it cannot be told
 * which of two buttons it was.
 */
export function controlFor(fan: Fan, heard: string[]): HeardControl | null {
  const controls = controlsOf(fan);
  for (const closeness of ['exact', 'near'] as const) {
    for (const code of heard) {
      const fits = controls.filter(
        (control) => compareCodes(code, control.code) === closeness,
      );
      if (fits.length === 1) return { control: fits[0].control, label: fits[0].label };
      if (fits.length > 1) return null;
    }
  }
  return null;
}

/**
 * One receiver hears one stretch of the band at a time. Picks the stretch,
 * `spanHz` wide, that takes in the most of these fans; a tie goes to the fan
 * listed first. Returns the fans inside it and the lowest of their frequencies.
 */
export interface Band<T> {
  frequencyHz: number;
  inside: T[];
  outside: T[];
}

/**
 * Every stretch it takes to hear all of these fans, the one `chooseBand`
 * picks first.
 */
export function allBands<T extends { rf: { frequencyHz: number } }>(
  fans: T[],
  spanHz: number,
): Band<T>[] {
  const bands: Band<T>[] = [];
  let left = fans;
  for (;;) {
    const band = chooseBand(left, spanHz);
    if (!band) return bands;
    bands.push({ ...band, outside: fans.filter((fan) => !band.inside.includes(fan)) });
    left = band.outside;
  }
}

export function chooseBand<T extends { rf: { frequencyHz: number } }>(
  fans: T[],
  spanHz: number,
): Band<T> | null {
  let best: T[] = [];
  for (const anchor of fans) {
    const low = anchor.rf.frequencyHz;
    const inside = fans.filter(
      (fan) => fan.rf.frequencyHz >= low && fan.rf.frequencyHz <= low + spanHz,
    );
    if (inside.length > best.length) best = inside;
  }
  if (best.length === 0) return null;
  return {
    frequencyHz: Math.min(...best.map((fan) => fan.rf.frequencyHz)),
    inside: best,
    outside: fans.filter((fan) => !best.includes(fan)),
  };
}

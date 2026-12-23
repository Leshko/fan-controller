import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

interface Pulse {
  /** Where the carrier comes on, in symbols from the start. */
  at: number;
  /** How many symbols it stays on. */
  length: number;
}

/** How many symbols one pulse lasts in a code: run lengths of the 1s. */
export function pulsesOf(code: string): Pulse[] {
  const pulses: Pulse[] = [];
  const runs = /1+/g;
  for (let match = runs.exec(code); match; match = runs.exec(code)) {
    pulses.push({ at: match.index, length: match[0].length });
  }
  return pulses;
}

let nextId = 0;

/**
 * A code drawn as what goes on the air: the carrier on for each 1 and off for
 * each 0, so long and short pulses (and a code that differs from another) can
 * be seen at a glance.
 */
@Component({
  selector: 'app-code-wave',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.compact]': 'compact()',
    '[attr.title]': 'summary()',
  },
  template: `
    @if (shape(); as s) {
      <svg
        [attr.viewBox]="'0 0 ' + s.width + ' 100'"
        preserveAspectRatio="none"
        role="img"
        [attr.aria-label]="'Code waveform: ' + summary()"
      >
        <defs>
          <linearGradient [attr.id]="gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="var(--wave-top)" />
            <stop offset="1" stop-color="var(--wave-bottom)" />
          </linearGradient>
        </defs>
        @if (!compact()) {
          @for (tick of s.ticks; track tick) {
            <line class="tick" [attr.x1]="tick" [attr.x2]="tick" y1="0" y2="100" />
          }
        }
        <line class="base" x1="0" [attr.x2]="s.width" y1="92" y2="92" />
        @for (pulse of s.pulses; track pulse.at) {
          <rect
            class="pulse"
            [class.long]="pulse.length > s.shortest"
            [attr.x]="pulse.at"
            y="14"
            [attr.width]="pulse.length"
            height="78"
            [attr.fill]="'url(#' + gradient + ')'"
          />
        }
        <path class="edge" [attr.d]="s.path" />
      </svg>
      @if (!compact()) {
        <div class="legend">
          <span>{{ s.symbols }} symbols</span>
          <span>{{ s.pulses.length }} pulses</span>
          @if (durationText(); as d) {
            <span>{{ d }}</span>
          }
        </div>
      }
    }
  `,
  styles: `
    :host {
      --wave-top: color-mix(in srgb, var(--accent) 85%, white);
      --wave-bottom: color-mix(in srgb, var(--accent) 35%, transparent);
      display: grid;
      gap: 4px;
      min-width: 0;
      padding: 8px 10px 6px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background:
        radial-gradient(
          120% 140% at 50% 0%,
          color-mix(in srgb, var(--accent) 10%, transparent),
          transparent 70%
        ),
        var(--surface-2);
    }

    :host(.compact) {
      padding: 4px 6px;
      border-radius: 7px;
    }

    svg {
      display: block;
      width: 100%;
      height: 46px;
      overflow: hidden;
      /* In screen space, so the glow is not stretched with the drawing. */
      filter: drop-shadow(0 0 2px color-mix(in srgb, var(--accent) 55%, transparent));
    }

    :host(.compact) svg {
      height: 26px;
    }

    .tick {
      stroke: var(--border);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
      opacity: 0.6;
    }

    .base {
      stroke: var(--border-strong);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
    }

    .pulse {
      opacity: 0.75;
    }

    .pulse.long {
      opacity: 1;
    }

    .edge {
      fill: none;
      stroke: var(--accent);
      stroke-width: 1.5;
      stroke-linejoin: round;
      vector-effect: non-scaling-stroke;
    }

    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 14px;
      font-size: 0.75rem;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class CodeWave {
  /** A string of 0s and 1s. */
  readonly code = input.required<string>();
  /** Length of one symbol, to say how long the code lasts. */
  readonly symbolUs = input<number | null>(null);
  /** Small, with no grid and no figures under it: for lists. */
  readonly compact = input(false);

  protected readonly gradient = `wave-${nextId++}`;

  protected readonly shape = computed(() => {
    const code = this.code();
    if (!/^[01]+$/.test(code)) return null;
    const width = code.length;
    const pulses = pulsesOf(code);
    // The outline of the square wave, high at 14 and low at 92.
    let path = `M0 ${code[0] === '1' ? 14 : 92}`;
    let level = code[0];
    for (let i = 1; i < code.length; i++) {
      if (code[i] === level) continue;
      level = code[i];
      path += ` H${i} V${level === '1' ? 14 : 92}`;
    }
    path += ` H${width}`;
    // A faint line every 8 symbols, to count by.
    const ticks: number[] = [];
    for (let at = 8; at < width; at += 8) ticks.push(at);
    return {
      width,
      symbols: width,
      pulses,
      path,
      ticks,
      shortest: Math.min(...pulses.map((pulse) => pulse.length), Infinity),
    };
  });

  protected readonly durationText = computed(() => {
    const us = this.symbolUs();
    const s = this.shape();
    if (!us || !s) return null;
    const ms = (us * s.symbols) / 1000;
    return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms on the air`;
  });

  protected readonly summary = computed(() => {
    const s = this.shape();
    return s ? `${s.symbols} symbols, ${s.pulses.length} pulses` : '';
  });
}

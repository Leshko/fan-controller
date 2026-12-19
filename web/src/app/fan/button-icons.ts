import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * The icons a fan's extra buttons can carry. The keys are shared with the
 * server (BUTTON_ICONS in server/src/fans/fans.schemas.ts), which also knows
 * the Home Assistant icon for each.
 *
 * Every icon is drawn on a 24 x 24 grid with round 1.8 strokes; `fill` is the
 * part that is filled in instead.
 */
export const BUTTON_ICONS = [
  {
    key: 'light',
    label: 'Light',
    d: 'M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.2 1.1 2V16h5v-.2c0-.8.4-1.5 1.1-2A6 6 0 0 0 12 3zM9.5 18.5h5M10.5 21h3',
  },
  {
    key: 'dim-down',
    label: 'Dimmer',
    d: 'M10 5a5 5 0 0 0-3 9c.6.4.9 1 .9 1.7V16h4.2v-.3c0-.7.3-1.3.9-1.7a5 5 0 0 0-3-9zM8 18.5h4M9 21h2M17 6h5',
  },
  {
    key: 'dim-up',
    label: 'Brighter',
    d: 'M10 5a5 5 0 0 0-3 9c.6.4.9 1 .9 1.7V16h4.2v-.3c0-.7.3-1.3.9-1.7a5 5 0 0 0-3-9zM8 18.5h4M9 21h2M17 6h5M19.5 3.5v5',
  },
  {
    key: 'color-temp',
    label: 'Colour temperature',
    d: 'M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16z',
    fill: 'M12 4a8 8 0 0 0 0 16z',
  },
  {
    key: 'timer',
    label: 'Timer',
    d: 'M12 6a7.5 7.5 0 1 1 0 15a7.5 7.5 0 1 1 0-15zM12 9.5v4l2.5 2M9.5 2.5h5',
  },
  {
    key: 'breeze',
    label: 'Breeze',
    d: 'M3 8q3-3 6 0t6 0t6 0M3 12.5q3-3 6 0t6 0t6 0M3 17q3-3 6 0t6 0t6 0',
  },
  {
    key: 'reverse',
    label: 'Reverse',
    d: 'M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4',
  },
  {
    key: 'power',
    label: 'Power',
    d: 'M12 3v8M7 6.5a8 8 0 1 0 10 0',
  },
  {
    key: 'fan',
    label: 'Fan',
    d: 'M12 12V4M12 12l6.9 4M12 12l-6.9 4M12 10.2a1.8 1.8 0 1 1 0 3.6a1.8 1.8 0 1 1 0-3.6z',
  },
  {
    key: 'sleep',
    label: 'Night',
    d: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  },
  {
    key: 'sun',
    label: 'Summer',
    d: 'M12 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  },
  {
    key: 'snow',
    label: 'Winter',
    d: 'M12 2v20M3.3 7l17.4 10M3.3 17l17.4-10',
  },
  { key: 'up', label: 'Up', d: 'M12 19V5M6 11l6-6 6 6' },
  { key: 'down', label: 'Down', d: 'M12 5v14M6 13l6 6 6-6' },
  { key: 'plus', label: 'Plus', d: 'M12 5v14M5 12h14' },
  { key: 'minus', label: 'Minus', d: 'M5 12h14' },
  {
    key: 'star',
    label: 'Star',
    d: 'M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9l-5.4 2.9 1.1-6.1L3.2 9.4l6.1-.8z',
  },
] as const satisfies readonly { key: string; label: string; d: string; fill?: string }[];

export type ButtonIconKey = (typeof BUTTON_ICONS)[number]['key'];

/** One of the button icons, sized by the font size of where it sits. */
@Component({
  selector: 'app-button-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (icon(); as i) {
      <svg viewBox="0 0 24 24" aria-hidden="true">
        @if (i.fill) {
          <path class="fill" [attr.d]="i.fill" />
        }
        <path [attr.d]="i.d" />
      </svg>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
    }

    svg {
      width: 1.5em;
      height: 1.5em;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .fill {
      fill: currentColor;
      stroke: none;
    }
  `,
})
export class ButtonIcon {
  /** An icon key; anything else draws nothing. */
  readonly name = input<string>();

  protected readonly icon = computed(() => {
    const name = this.name();
    const found: { d: string; fill?: string } | undefined = BUTTON_ICONS.find(
      (icon) => icon.key === name,
    );
    return found;
  });
}

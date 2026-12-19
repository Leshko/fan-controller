import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import type { Fan } from '../core/models';
import { FanControls } from './fan-controls';

/** A fan's name, what it is doing, and its controls. */
@Component({
  selector: 'app-fan-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FanControls],
  template: `
    @let f = fan();
    <article class="card">
      <header>
        <svg
          class="blades"
          [class.spinning]="f.state.speed > 0"
          [style.animation-duration]="spinSeconds() + 's'"
          viewBox="0 0 48 48"
          aria-hidden="true"
        >
          <g>
            <path [attr.d]="blade" />
            <path
              [attr.d]="blade"
              transform="rotate(120 24 24)"
            />
            <path
              [attr.d]="blade"
              transform="rotate(240 24 24)"
            />
          </g>
          <circle cx="24" cy="24" r="4" />
        </svg>
        <div class="title">
          <h2>{{ f.name }}</h2>
          <p>{{ summary() }}</p>
        </div>
        <div class="actions"><ng-content select="[card-actions]" /></div>
      </header>
      <app-fan-controls [fan]="f" />
    </article>
  `,
  styles: `
    .card {
      display: grid;
      gap: 16px;
      padding: 18px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface);
    }

    header {
      display: grid;
      grid-template-columns: auto 1fr auto;
      align-items: center;
      gap: 12px;
    }

    .blades {
      width: 44px;
      height: 44px;
      fill: var(--border-strong);
      transform-origin: center;
    }

    .blades circle {
      fill: var(--muted);
    }

    .blades.spinning {
      fill: var(--fan);
    }

    .blades.spinning g {
      transform-origin: 24px 24px;
      animation: spin linear infinite;
      animation-duration: inherit;
    }

    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .blades.spinning g {
        animation: none;
      }
    }

    .title {
      min-width: 0;
    }

    h2 {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 650;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }

    p {
      margin: 2px 0 0;
      font-size: 0.875rem;
      color: var(--muted);
    }

    .actions {
      display: flex;
      gap: 4px;
    }
  `,
})
export class FanCard {
  readonly fan = input.required<Fan>();

  protected readonly blade =
    'M24 21c-1.8-7 .2-15 6.2-15 4.8 0 6.3 5.5 2.3 9.5-2 2-4.8 3.9-8.5 5.5z';

  /** "Medium · Light on" */
  protected readonly summary = computed(() => {
    const fan = this.fan();
    const speed =
      fan.state.speed === 0
        ? 'Fan off'
        : (fan.speeds[fan.state.speed - 1]?.name ?? 'On');
    return fan.light.mode === 'none'
      ? speed
      : `${speed} · Light ${fan.state.light ? 'on' : 'off'}`;
  });

  /** One turn takes less time the faster the fan is set. */
  protected readonly spinSeconds = computed(() => {
    const { state, speeds } = this.fan();
    if (state.speed === 0) return 0;
    const fraction = state.speed / speeds.length;
    return +(3 - 2.2 * fraction).toFixed(2);
  });
}

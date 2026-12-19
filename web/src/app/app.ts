import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Store } from './core/store';
import { Toasts } from './core/toasts';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: `
    @if (!store.connected()) {
      <p class="offline" role="status">
        Cannot reach the fan controller. Reconnecting…
      </p>
    }
    <router-outlet />
    <div class="toasts" role="status" aria-live="polite">
      @for (toast of toasts.items(); track toast.id) {
        <button
          type="button"
          class="toast"
          [class.error]="toast.kind === 'error'"
          (click)="toasts.dismiss(toast.id)"
        >
          {{ toast.text }}
        </button>
      }
    </div>
  `,
  styles: `
    .offline {
      margin: 0;
      padding: 8px 16px;
      background: var(--danger-soft);
      color: var(--danger);
      font-size: 0.9375rem;
      text-align: center;
    }

    .toasts {
      position: fixed;
      inset: auto 0 0 0;
      display: grid;
      justify-items: center;
      gap: 8px;
      padding: 16px 16px calc(16px + env(safe-area-inset-bottom));
      pointer-events: none;
    }

    .toast {
      max-width: min(480px, 100%);
      padding: 10px 16px;
      border: 0;
      border-radius: 12px;
      background: var(--text);
      color: var(--bg);
      font: inherit;
      font-size: 0.9375rem;
      text-align: left;
      box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
      pointer-events: auto;
      cursor: pointer;
    }

    .toast.error {
      background: var(--danger);
      color: var(--surface);
    }
  `,
})
export class App {
  protected readonly store = inject(Store);
  protected readonly toasts = inject(Toasts);
}

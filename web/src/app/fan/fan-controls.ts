import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { Api, errorText } from '../core/api';
import type { Fan, FanCommand } from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { ButtonIcon } from './button-icons';

/**
 * The controls for one fan: light, speed, and - under Advanced - correcting
 * what the app believes the fan is doing without sending anything.
 */
@Component({
  selector: 'app-fan-controls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonIcon],
  template: `
    @let f = fan();
    <div class="controls" [class.busy]="busy()">
      @if (f.light.mode !== 'none') {
        <button
          type="button"
          class="light"
          [class.on]="f.state.light"
          [attr.aria-pressed]="f.state.light"
          [disabled]="busy()"
          (click)="send({ type: 'light', on: !f.state.light })"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.2 1.1 2V16h5v-.2c0-.8.4-1.5 1.1-2A6 6 0 0 0 12 3z"
            />
            <path d="M9.5 18.5h5M10.5 21h3" />
          </svg>
          <span class="name">Light</span>
          <span class="value">{{ f.state.light ? 'On' : 'Off' }}</span>
        </button>
      }

      <div class="group">
        <span class="group-label" [id]="f.id + '-speed'">Fan</span>
        <div class="seg" role="group" [attr.aria-labelledby]="f.id + '-speed'">
          <button
            type="button"
            [class.active]="f.state.speed === 0"
            [attr.aria-pressed]="f.state.speed === 0"
            [disabled]="busy()"
            (click)="send({ type: 'speed', speed: 0 })"
          >
            Off
          </button>
          @for (speed of f.speeds; track $index) {
            <button
              type="button"
              [class.active]="f.state.speed === $index + 1"
              [attr.aria-pressed]="f.state.speed === $index + 1"
              [disabled]="busy()"
              (click)="send({ type: 'speed', speed: $index + 1 })"
            >
              {{ speed.name }}
            </button>
          }
        </div>
      </div>

      @if (f.buttons.length > 0) {
        <div class="group">
          <span class="group-label" [id]="f.id + '-more'">More</span>
          <div class="extras" role="group" [attr.aria-labelledby]="f.id + '-more'">
            @for (button of f.buttons; track button.id) {
              <button
                type="button"
                class="btn"
                [disabled]="busy()"
                (click)="press(button.id, button.name)"
              >
                @if (button.icon) {
                  <app-button-icon [name]="button.icon" />
                }
                <span>{{ button.name }}</span>
              </button>
            }
          </div>
        </div>
      }

      <button
        type="button"
        class="advanced-toggle"
        [attr.aria-expanded]="advanced()"
        [attr.aria-controls]="f.id + '-sync'"
        (click)="advanced.set(!advanced())"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" [class.open]="advanced()">
          <path d="M5 3l5 5-5 5" />
        </svg>
        Advanced
      </button>

      @if (advanced()) {
        <div class="sync" [id]="f.id + '-sync'">
          <p class="sync-title">Sync state</p>
          <p class="sync-help">
            Out of step with the real fan? Set what it is actually doing.
            <strong>Nothing is transmitted.</strong>
          </p>
          @if (f.light.mode !== 'none') {
            <div class="sync-row">
              <span [id]="f.id + '-sync-light'">Light is really</span>
              <div class="seg small" role="group" [attr.aria-labelledby]="f.id + '-sync-light'">
                <button
                  type="button"
                  [class.active]="f.state.light"
                  [attr.aria-pressed]="f.state.light"
                  [disabled]="busy()"
                  (click)="sync({ light: true })"
                >
                  On
                </button>
                <button
                  type="button"
                  [class.active]="!f.state.light"
                  [attr.aria-pressed]="!f.state.light"
                  [disabled]="busy()"
                  (click)="sync({ light: false })"
                >
                  Off
                </button>
              </div>
            </div>
          }
          <div class="sync-row">
            <span [id]="f.id + '-sync-speed'">Fan is really</span>
            <div class="seg small" role="group" [attr.aria-labelledby]="f.id + '-sync-speed'">
              <button
                type="button"
                [class.active]="f.state.speed === 0"
                [attr.aria-pressed]="f.state.speed === 0"
                [disabled]="busy()"
                (click)="sync({ speed: 0 })"
              >
                Off
              </button>
              @for (speed of f.speeds; track $index) {
                <button
                  type="button"
                  [class.active]="f.state.speed === $index + 1"
                  [attr.aria-pressed]="f.state.speed === $index + 1"
                  [disabled]="busy()"
                  (click)="sync({ speed: $index + 1 })"
                >
                  {{ speed.name }}
                </button>
              }
            </div>
          </div>
          @if (isToggleLight()) {
            <p class="sync-note">
              This light has a single toggle button, so the app keeps track of
              whether it is on. Using the original remote puts it out of step.
            </p>
          }
          @if (f.fanOffToggles) {
            <p class="sync-note">
              This fan's off button is a power button that also turns it on, so
              the app only presses it while it believes the fan is running.
            </p>
          }
        </div>
      }
    </div>
  `,
  styleUrl: './fan-controls.css',
})
export class FanControls {
  readonly fan = input.required<Fan>();

  private readonly api = inject(Api);
  private readonly store = inject(Store);
  private readonly toasts = inject(Toasts);

  protected readonly busy = signal(false);
  protected readonly advanced = signal(false);
  protected readonly isToggleLight = computed(
    () => this.fan().light.mode === 'toggle',
  );

  protected async send(command: FanCommand): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const result = await this.api.command(this.fan().id, command);
      this.store.upsert(result.fan);
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }

  /** One of the fan's other buttons. Nothing on screen changes, so say it went. */
  protected async press(id: string, name: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const result = await this.api.command(this.fan().id, { type: 'button', id });
      this.store.upsert(result.fan);
      this.toasts.info(
        result.transmitted
          ? `${name} sent.`
          : 'Dry run is on (Settings), so nothing was transmitted.',
      );
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async sync(state: { light?: boolean; speed?: number }): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      this.store.upsert(await this.api.syncState(this.fan().id, state));
      this.toasts.info('State synced. Nothing was sent to the fan.');
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.busy.set(false);
    }
  }
}

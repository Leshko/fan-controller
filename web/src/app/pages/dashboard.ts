import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Fan } from '../core/models';
import { copyText, fanUrl } from '../core/share';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { FanCard } from '../fan/fan-card';
import { ReceiverStatus } from '../shell/receiver-status';

/** Every fan, each with its controls. */
@Component({
  selector: 'app-dashboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, FanCard, ReceiverStatus],
  template: `
    <div class="head">
      <h1>Fans</h1>
      <a class="btn primary" routerLink="/fans/new">Add fan</a>
    </div>

    <div class="statuses">
      @if (store.mqtt(); as mqtt) {
        <p class="status">
          @if (!mqtt.enabled) {
            <span class="pip"></span>
            Home Assistant is not connected.
            <a routerLink="/settings">Set up MQTT</a>
          } @else if (mqtt.connected) {
            <span class="pip ok"></span>
            Connected to Home Assistant over MQTT
          } @else {
            <span class="pip bad"></span>
            MQTT broker not reachable{{ mqtt.error ? ': ' + mqtt.error : '' }}.
            <a routerLink="/settings">Settings</a>
          }
        </p>
      }
      @if (store.receiver(); as receiver) {
        <p class="status">
          <app-receiver-status />
          @if (receiver.receiver && !receiver.ready) {
            <a routerLink="/settings">What to do</a>
          }
        </p>
      }
    </div>

    @let fans = store.fans();
    @if (fans === null) {
      <p class="muted">Loading…</p>
    } @else if (fans.length === 0) {
      <div class="panel empty">
        <h2>No fans yet</h2>
        <p>Add a fan by entering the codes its remote sends.</p>
        <a class="btn primary" routerLink="/fans/new">Add fan</a>
      </div>
    } @else {
      <div class="grid">
        @for (fan of fans; track fan.id) {
          <app-fan-card [fan]="fan">
            <ng-container card-actions>
              <button
                type="button"
                class="btn quiet small"
                [attr.aria-label]="'Copy link to ' + fan.name"
                (click)="share(fan)"
              >
                Share
              </button>
              <a
                class="btn quiet small"
                [routerLink]="['/fans', fan.id, 'edit']"
                [attr.aria-label]="'Edit ' + fan.name"
                >Edit</a
              >
            </ng-container>
          </app-fan-card>
        }
      </div>
    }
  `,
  styles: `
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
    }

    .statuses {
      display: grid;
      gap: 6px;
      margin-bottom: 20px;
    }

    .status {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin: 0;
      color: var(--muted);
      font-size: 0.9375rem;
    }

    .pip {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--border-strong);
    }

    .pip.ok {
      background: var(--ok);
    }

    .pip.bad {
      background: var(--danger);
    }

    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 330px), 1fr));
      gap: 16px;
      align-items: start;
    }

    .empty {
      justify-items: start;
    }
  `,
})
export class Dashboard {
  protected readonly store = inject(Store);
  private readonly toasts = inject(Toasts);

  protected async share(fan: Fan): Promise<void> {
    const url = fanUrl(fan.id);
    if (await copyText(url)) {
      this.toasts.info(`Link to ${fan.name} copied: ${url}`);
    } else {
      // Last resort: show it so it can be copied by hand.
      window.prompt(`Link to ${fan.name}`, url);
    }
  }
}

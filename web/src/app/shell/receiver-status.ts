import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import type { CaptureStatus } from '../core/models';
import { Store } from '../core/store';

const NAMES = { 'rtl-sdr': 'RTL-SDR', hackrf: 'HackRF' } as const;

/** The receiver's state in a few words, and whether that is good news. */
export function receiverSummary(status: CaptureStatus): {
  text: string;
  tone: 'ok' | 'bad' | 'off';
} {
  if (status.receiver === 'file') {
    return status.ready
      ? { text: 'Sample recording in place of a USB receiver', tone: 'ok' }
      : { text: 'Sample recording not found', tone: 'bad' };
  }
  if (status.receiver === null) {
    return { text: 'No USB receiver plugged in', tone: 'off' };
  }
  const name = NAMES[status.receiver];
  return status.ready
    ? { text: `${name} receiver connected`, tone: 'ok' }
    : { text: `${name} receiver plugged in, but not ready`, tone: 'bad' };
}

/** How clearly a press of a remote came through, in words and as a figure. */
export function signalText(strengthDb: number): string {
  const words = strengthDb >= 25 ? 'strong' : strengthDb >= 12 ? 'fair' : 'weak';
  return `${words} signal, ${Math.round(strengthDb)} dB`;
}

/** "303.941 MHz", or "303.941 MHz and 433.92 MHz" when the receiver takes turns. */
export function frequencyText(frequenciesHz: number[]): string {
  return frequenciesHz.map((hz) => `${hz / 1e6} MHz`).join(' and ');
}

/**
 * Whether a USB radio receiver is plugged into the controller. It follows the
 * server's event stream, so it changes by itself when one goes in or out.
 */
@Component({
  selector: 'app-receiver-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status' },
  template: `
    @if (summary(); as s) {
      <span class="pip" [class.ok]="s.tone === 'ok'" [class.bad]="s.tone === 'bad'"></span>
      <span>{{ s.text }}</span>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .pip {
      flex: none;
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
  `,
})
export class ReceiverStatus {
  private readonly store = inject(Store);

  protected readonly summary = computed(() => {
    const status = this.store.receiver();
    return status ? receiverSummary(status) : null;
  });
}

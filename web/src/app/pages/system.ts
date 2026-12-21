import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorText } from '../core/api';
import type { ModuleState, PowerAction, SystemStats } from '../core/models';
import { Toasts } from '../core/toasts';

/** How often the numbers refresh while the page is open. */
const POLL_MS = 5000;

/**
 * idle       nothing asked
 * confirm    the button was pressed once; waiting for Confirm
 * sending    the request is on its way
 * down       the Pi is shutting down (it stays off)
 * rebooting  the Pi is restarting; the page waits for it to answer
 * back       it answered again after a reboot
 */
type PowerStep = 'idle' | 'confirm' | 'sending' | 'down' | 'rebooting' | 'back';

const MODULE_TEXT: Record<ModuleState, string> = {
  unsupported: 'Not on a Raspberry Pi',
  'needs-installer': 'SPI is off; run the installer once more to turn it on from here',
  off: 'SPI is off',
  ready: 'SPI is on',
};

/** How the Pi is doing, and shutting it down or rebooting it. */
@Component({
  selector: 'app-system',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  templateUrl: './system.html',
  styleUrl: './system.css',
})
export class SystemPage {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);

  protected readonly stats = signal<SystemStats | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly action = signal<PowerAction | null>(null);
  protected readonly step = signal<PowerStep>('idle');
  protected readonly moduleText = MODULE_TEXT;

  protected readonly temp = computed(() => {
    const c = this.stats()?.cpuTempC;
    if (c == null) return null;
    return { text: `${c.toFixed(1)} °C`, level: c >= 80 ? 'bad' : c >= 70 ? 'warn' : 'ok' };
  });

  protected readonly memory = computed(() => {
    const m = this.stats()?.memory;
    if (!m) return null;
    const used = m.totalBytes - m.availableBytes;
    return {
      percent: percent(used, m.totalBytes),
      text: `${bytes(used)} of ${bytes(m.totalBytes)}`,
      app: bytes(m.appBytes),
    };
  });

  protected readonly disk = computed(() => {
    const d = this.stats()?.disk;
    if (!d) return null;
    const used = d.totalBytes - d.freeBytes;
    return {
      percent: percent(used, d.totalBytes),
      text: `${bytes(used)} of ${bytes(d.totalBytes)}`,
      free: bytes(d.freeBytes),
    };
  });

  /** What the firmware says about the power supply and heat. */
  protected readonly supply = computed(() => {
    const t = this.stats()?.throttle;
    if (t === undefined) return null;
    if (t === null)
      return { level: 'none', title: 'Not reported', detail: 'This system does not say.' };
    if (t.underVoltageNow) {
      return {
        level: 'bad',
        title: 'Under-voltage now',
        detail: 'The power supply is too weak right now. Use a better supply or a shorter cable.',
      };
    }
    if (t.throttledNow || t.freqCappedNow || t.softTempLimitNow) {
      return {
        level: 'bad',
        title: 'Slowed down now',
        detail: 'The Pi is running slower to protect itself, from heat or a weak supply.',
      };
    }
    if (t.underVoltageSinceBoot) {
      return {
        level: 'warn',
        title: 'Under-voltage since boot',
        detail: 'The supply dipped at some point since the Pi started. Radio timing can suffer.',
      };
    }
    if (t.throttledSinceBoot || t.freqCappedSinceBoot || t.softTempLimitSinceBoot) {
      return {
        level: 'warn',
        title: 'Slowed down since boot',
        detail: 'The Pi ran slower at some point since it started, from heat or a weak supply.',
      };
    }
    return {
      level: 'ok',
      title: 'OK',
      detail: 'No under-voltage or slowdown since the Pi started.',
    };
  });

  private timer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor() {
    const onVisible = () => {
      if (!document.hidden) this.poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      document.removeEventListener('visibilitychange', onVisible);
      this.stop();
    });
    this.poll();
  }

  protected duration = duration;
  protected bytes = bytes;

  protected ask(action: PowerAction): void {
    this.action.set(action);
    this.step.set('confirm');
  }

  protected cancel(): void {
    this.action.set(null);
    this.step.set('idle');
  }

  protected async confirm(): Promise<void> {
    const action = this.action();
    if (!action) return;
    this.step.set('sending');
    try {
      await this.api.power(action);
      this.step.set(action === 'shutdown' ? 'down' : 'rebooting');
      this.stats.set(null);
      // Give the Pi time to go down before looking for it again.
      this.stop();
      if (action === 'reboot') this.timer = setTimeout(() => this.poll(), 20_000);
    } catch (error) {
      this.step.set('idle');
      this.action.set(null);
      this.toasts.error(errorText(error));
    }
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async poll(): Promise<void> {
    this.stop();
    if (this.destroyed || this.step() === 'down') return;
    try {
      const stats = await this.api.systemStats();
      if (this.step() === 'down') return;
      this.stats.set(stats);
      this.loadError.set(null);
      if (this.step() === 'rebooting') {
        this.step.set('back');
        this.action.set(null);
      }
    } catch (error) {
      // While rebooting, not answering is expected.
      if (this.step() !== 'rebooting') this.loadError.set(errorText(error));
    }
    if (!this.destroyed && !document.hidden && this.step() !== 'down') {
      this.timer = setTimeout(() => this.poll(), POLL_MS);
    }
  }
}

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function bytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

function duration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

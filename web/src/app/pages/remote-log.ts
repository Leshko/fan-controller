import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, errorText } from '../core/api';
import type { RemoteLogEntry } from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { CodeWave } from '../fan/code-wave';
import { frequencyText, signalText } from '../shell/receiver-status';

const HOUR = 60 * 60 * 1000;
const RANGES = [
  { hours: 1, label: '1 h' },
  { hours: 6, label: '6 h' },
  { hours: 24, label: '24 h' },
  { hours: 48, label: '48 h' },
] as const;
type Kind = 'all' | 'matched' | 'unknown' | 'own';
/** Bars in the activity chart. */
const BUCKETS = 48;
/** The list grows by this many as it is scrolled through. */
const PAGE = 100;

const keyOf = (entry: RemoteLogEntry) => `${entry.at} ${entry.code}`;
const kindOf = (entry: RemoteLogEntry): Exclude<Kind, 'all'> =>
  entry.own ? 'own' : entry.match ? 'matched' : 'unknown';

/**
 * Everything the receiver heard while listening for remotes over the last 48
 * hours, matched to a fan or not, so a press that did not move a fan (or one
 * nobody made) can be looked into afterwards.
 */
@Component({
  selector: 'app-remote-log',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, FormsModule, RouterLink, CodeWave],
  templateUrl: './remote-log.html',
  styleUrl: './remote-log.css',
})
export class RemoteLogPage {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);
  protected readonly store = inject(Store);

  protected readonly ranges = RANGES;
  protected readonly hours = signal<number>(24);
  protected readonly kind = signal<Kind>('all');
  protected readonly fanId = signal<string>('');
  protected readonly search = signal('');
  protected readonly shown = signal(PAGE);
  protected readonly open = signal<string | null>(null);
  protected readonly confirmClear = signal(false);

  protected readonly entries = signal<RemoteLogEntry[] | null>(null);
  protected readonly loadError = signal<string | null>(null);
  /** Moves on every minute, so the chart's window slides along. */
  private readonly now = signal(Date.now());

  protected readonly listening = computed(() => this.store.receiver()?.listening ?? null);

  /** Entries in the chosen time range, before the other filters. */
  private readonly inRange = computed(() => {
    const from = this.now() - this.hours() * HOUR;
    return (this.entries() ?? []).filter((entry) => Date.parse(entry.at) >= from);
  });

  protected readonly counts = computed(() => {
    const counts = { all: 0, matched: 0, unknown: 0, own: 0 };
    for (const entry of this.inRange()) {
      counts.all++;
      counts[kindOf(entry)]++;
    }
    return counts;
  });

  /** Fans that turn up in the log, for the filter. */
  protected readonly fans = computed(() => {
    const names = new Map<string, string>();
    for (const entry of this.entries() ?? []) {
      if (entry.match)
        names.set(
          entry.match.fanId,
          this.store.fan(entry.match.fanId)?.name ?? entry.match.fanName,
        );
    }
    return [...names]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly filtered = computed(() => {
    const kind = this.kind();
    const fanId = this.fanId();
    const search = this.search().replace(/\s+/g, '').toLowerCase();
    return this.inRange().filter(
      (entry) =>
        (kind === 'all' || kindOf(entry) === kind) &&
        (!fanId || entry.match?.fanId === fanId) &&
        (!search ||
          entry.code.includes(search) ||
          (entry.match?.what ?? 'unknown').toLowerCase().includes(search) ||
          (entry.match?.fanName ?? '').toLowerCase().includes(search)),
    );
  });

  /** The list, by day, as far as it has been scrolled. */
  protected readonly days = computed(() => {
    const days: { day: string; entries: RemoteLogEntry[] }[] = [];
    for (const entry of this.filtered().slice(0, this.shown())) {
      const day = new Date(entry.at).toDateString();
      if (days.at(-1)?.day !== day) days.push({ day, entries: [] });
      days.at(-1)!.entries.push(entry);
    }
    return days;
  });

  /** How much was heard over time, as stacked bars. */
  protected readonly chart = computed(() => {
    const span = this.hours() * HOUR;
    const end = this.now();
    const start = end - span;
    const size = span / BUCKETS;
    const buckets = Array.from({ length: BUCKETS }, (_, i) => ({
      from: start + i * size,
      matched: 0,
      unknown: 0,
      own: 0,
    }));
    for (const entry of this.filtered()) {
      const i = Math.floor((Date.parse(entry.at) - start) / size);
      if (i >= 0 && i < BUCKETS) buckets[i][kindOf(entry)]++;
    }
    const most = Math.max(1, ...buckets.map((b) => b.matched + b.unknown + b.own));
    const scale = (n: number) => (n / most) * 100;
    return {
      most,
      bars: buckets.map((b, i) => {
        const total = b.matched + b.unknown + b.own;
        return {
          x: i,
          total,
          from: b.from,
          matched: scale(b.matched),
          unknown: scale(b.unknown),
          own: scale(b.own),
        };
      }),
      labels: [0, 0.25, 0.5, 0.75, 1].map((f) => ({ at: start + f * span, left: f * 100 })),
    };
  });

  constructor() {
    void this.load();
    const tick = setInterval(() => this.now.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(tick));

    // Live: new presses come in at the top; one still going on is updated in place.
    effect(() => {
      const heard = this.store.heard();
      if (!heard) return;
      untracked(() => {
        this.now.set(Date.now());
        this.entries.update((entries) => {
          if (!entries) return entries;
          const key = keyOf(heard);
          const at = entries.findIndex((entry) => keyOf(entry) === key);
          if (at >= 0) return entries.map((entry, i) => (i === at ? heard : entry));
          return [heard, ...entries];
        });
      });
    });
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.entries.set(await this.api.remoteLog());
      this.now.set(Date.now());
    } catch (error) {
      this.loadError.set(errorText(error));
    }
  }

  protected setRange(hours: number): void {
    this.hours.set(hours);
    this.shown.set(PAGE);
  }

  protected setKind(kind: Kind): void {
    this.kind.set(kind);
    this.shown.set(PAGE);
  }

  protected more(): void {
    this.shown.update((n) => n + PAGE);
  }

  protected toggle(entry: RemoteLogEntry): void {
    const key = keyOf(entry);
    this.open.update((open) => (open === key ? null : key));
  }

  protected isOpen(entry: RemoteLogEntry): boolean {
    return this.open() === keyOf(entry);
  }

  protected key = keyOf;
  protected kindOf = kindOf;

  protected title(entry: RemoteLogEntry): string {
    if (!entry.match) return entry.own ? 'The app itself' : 'Unknown code';
    const name = this.store.fan(entry.match.fanId)?.name ?? entry.match.fanName;
    return `${name} · ${entry.match.what}`;
  }

  protected heldFor(entry: RemoteLogEntry): string | null {
    const ms = Date.parse(entry.until) - Date.parse(entry.at);
    return ms >= 1000 ? `held ${(ms / 1000).toFixed(1)} s` : null;
  }

  /** 0 to 100, for the signal meter: 6 dB is the faintest heard at all, 40 dB is very loud. */
  protected strength(entry: RemoteLogEntry): number {
    return Math.max(4, Math.min(100, ((entry.strengthDb - 6) / 34) * 100));
  }

  protected signal = (entry: RemoteLogEntry) => signalText(entry.strengthDb);
  protected mhz = (hz: number) => frequencyText([hz]);

  protected barTitle(bar: { from: number; total: number }): string {
    const time = new Date(bar.from).toLocaleString([], {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
    return `${time}: ${bar.total} heard`;
  }

  protected async copy(code: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      this.toasts.info('Code copied.');
    } catch {
      this.toasts.error('Could not copy: the browser does not allow it here.');
    }
  }

  protected async clear(): Promise<void> {
    if (!this.confirmClear()) {
      this.confirmClear.set(true);
      return;
    }
    this.confirmClear.set(false);
    try {
      await this.api.clearRemoteLog();
      this.entries.set([]);
      this.toasts.info('Log cleared.');
    } catch (error) {
      this.toasts.error(errorText(error));
    }
  }
}

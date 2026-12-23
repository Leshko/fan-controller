import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, rename, writeFile } from 'node:fs/promises';
import { AppPaths } from '../core/app-paths.js';
import { EventsService } from '../core/events.service.js';

/** Whatever the receiver heard while listening for remotes, one press per entry. */
export interface RemoteLogEntry {
  /** When the press started (ISO time). */
  at: string;
  /** When it was last heard: later than `at` while a button is held. */
  until: string;
  /** The code heard most often in it. */
  code: string;
  /** How many times that code was heard, across every burst of the press. */
  seen: number;
  /** The clearest it came through, in dB above the background. */
  strengthDb: number;
  /** Length of one symbol in microseconds, when it could be measured. */
  symbolUs: number | null;
  /** The frequency the receiver was on when it heard this. */
  frequencyHz: number;
  /** The fan and button the code belongs to; null for a code no fan knows. */
  match: { fanId: string; fanName: string; what: string } | null;
  /** True when it was the app's own transmission, heard back. */
  own: boolean;
}

/** Entries older than this are dropped. */
export const KEEP_MS = 48 * 60 * 60 * 1000;
/** The same code again this soon is the same press: held, or still repeating. */
const SAME_PRESS_MS = 1000;
/** How often old entries are cleared out of the file. */
const PRUNE_MS = 60 * 60 * 1000;
/** A noisy band must not fill the SD card: past this, the oldest go first. */
const MAX_ENTRIES = 20_000;

/**
 * Keeps the last 48 hours of what the receiver heard, matched to a fan or not,
 * so a press that did not move a fan's state can be looked into afterwards.
 * Entries go to a file, one JSON line each, and survive a restart.
 */
@Injectable()
export class RemoteLogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemoteLogService.name);
  private readonly file: string;
  private entries: RemoteLogEntry[] = [];
  /** The press still going on: written once it is over. */
  private open: {
    entry: RemoteLogEntry;
    lastMs: number;
    timer: NodeJS.Timeout;
  } | null = null;
  private writing: Promise<void> = Promise.resolve();
  private pruner?: NodeJS.Timeout;

  /** Replaced in tests. */
  now: () => number = Date.now;

  constructor(
    paths: AppPaths,
    private readonly events: EventsService,
  ) {
    this.file = paths.dataFile('remote-log.jsonl');
  }

  onModuleInit(): void {
    this.entries = this.load();
    void this.prune();
    this.pruner = setInterval(() => void this.prune(), PRUNE_MS);
    this.pruner.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.pruner);
    this.close();
    await this.writing;
  }

  /** Newest first, between two times (ms since 1970), at most `limit` of them. */
  list({
    since,
    until,
    limit,
  }: {
    since?: number;
    until?: number;
    limit?: number;
  } = {}): RemoteLogEntry[] {
    const from = Math.max(since ?? 0, this.now() - KEEP_MS);
    const to = until ?? Infinity;
    const all = this.open ? [...this.entries, this.open.entry] : this.entries;
    const found: RemoteLogEntry[] = [];
    for (
      let i = all.length - 1;
      i >= 0 && found.length < (limit ?? Infinity);
      i--
    ) {
      const at = Date.parse(all[i].at);
      if (at < from) break;
      if (at <= to) found.push(all[i]);
    }
    return found;
  }

  /** Records one burst. A burst of the same code just after the last one joins its press. */
  heard(burst: Omit<RemoteLogEntry, 'until'> & { atMs: number }): void {
    const { atMs, ...rest } = burst;
    const open = this.open;
    if (
      open &&
      open.entry.code === burst.code &&
      atMs - open.lastMs < SAME_PRESS_MS
    ) {
      const entry = open.entry;
      entry.until = new Date(Math.max(atMs, open.lastMs)).toISOString();
      entry.seen += burst.seen;
      entry.strengthDb = Math.max(entry.strengthDb, burst.strengthDb);
      entry.symbolUs ??= burst.symbolUs;
      // Heard first across the whole band, then matched on the fan's own channel.
      entry.match ??= burst.match;
      entry.own ||= burst.own;
      open.lastMs = Math.max(open.lastMs, atMs);
      this.restartTimer();
      this.events.emit('remoteLog', entry);
      return;
    }
    this.close();
    const entry: RemoteLogEntry = { ...rest, until: rest.at };
    this.open = {
      entry,
      lastMs: atMs,
      timer: setTimeout(() => this.close(), SAME_PRESS_MS),
    };
    this.open.timer.unref();
    this.events.emit('remoteLog', entry);
  }

  /** Forgets everything heard so far. */
  async clear(): Promise<void> {
    if (this.open) clearTimeout(this.open.timer);
    this.open = null;
    this.entries = [];
    await this.rewrite();
  }

  private restartTimer(): void {
    if (!this.open) return;
    clearTimeout(this.open.timer);
    this.open.timer = setTimeout(() => this.close(), SAME_PRESS_MS);
    this.open.timer.unref();
  }

  /** The press is over: keep it, in memory and on disk. */
  private close(): void {
    const open = this.open;
    if (!open) return;
    clearTimeout(open.timer);
    this.open = null;
    this.entries.push(open.entry);
    if (this.entries.length > MAX_ENTRIES)
      this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    const line = `${JSON.stringify(open.entry)}\n`;
    this.queue(() => appendFile(this.file, line, { mode: 0o600 }));
  }

  private load(): RemoteLogEntry[] {
    if (!existsSync(this.file)) return [];
    const entries: RemoteLogEntry[] = [];
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as RemoteLogEntry);
      } catch {
        // A line cut short by a power cut: the rest are still good.
      }
    }
    return entries;
  }

  /** Drops what is older than 48 hours from memory and from the file. */
  private async prune(): Promise<void> {
    const oldest = this.now() - KEEP_MS;
    const keep = this.entries.filter(
      (entry) => Date.parse(entry.until) >= oldest,
    );
    if (keep.length === this.entries.length) return;
    this.entries = keep;
    await this.rewrite();
  }

  private rewrite(): Promise<void> {
    return this.queue(async () => {
      const tmp = `${this.file}.tmp`;
      await writeFile(
        tmp,
        this.entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''),
        {
          mode: 0o600,
        },
      );
      await rename(tmp, this.file);
    });
  }

  /** One write at a time, so an append never lands in a file being replaced. */
  private queue(work: () => Promise<void>): Promise<void> {
    const next = this.writing.then(work);
    this.writing = next.catch((error: unknown) => {
      this.logger.error(`Could not write ${this.file}: ${String(error)}`);
    });
    return this.writing;
  }
}

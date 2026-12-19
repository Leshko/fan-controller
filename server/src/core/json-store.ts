import { Logger } from '@nestjs/common';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';

/**
 * A small JSON file on disk. Reads happen once at startup; writes go to a
 * temporary file that is renamed into place, so a power cut in the middle of
 * a write (it is a Pi on a wall socket) leaves the previous file intact.
 */
export class JsonStore<T> {
  private readonly logger = new Logger(JsonStore.name);
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  /** The stored value, or null when the file is missing or unreadable. */
  load(): T | null {
    if (!existsSync(this.file)) return null;
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as T;
    } catch (error) {
      const backup = `${this.file}.corrupt-${Date.now()}`;
      this.logger.error(
        `Could not read ${this.file}; keeping it as ${backup} and starting fresh`,
        error,
      );
      try {
        renameSync(this.file, backup);
      } catch {
        // Nothing more to do: the next save replaces the file.
      }
      return null;
    }
  }

  /** Writes are queued so that two saves never interleave. */
  save(value: T): Promise<void> {
    const json = JSON.stringify(value, null, 2);
    const write = this.pending.then(async () => {
      const tmp = `${this.file}.tmp`;
      // 0600: the settings file can hold the MQTT password and a GitHub token.
      await writeFile(tmp, json, { mode: 0o600 });
      await rename(tmp, this.file);
    });
    this.pending = write.catch((error: unknown) => {
      this.logger.error(`Could not write ${this.file}`, error);
    });
    return write;
  }

  /** Resolves once every queued write has finished. */
  flush(): Promise<void> {
    return this.pending;
  }
}

import { Injectable } from '@nestjs/common';

interface Span {
  from: number;
  /** Null while the transmission is still going. */
  to: number | null;
}

/** How long a transmission is remembered: far longer than a listener lags behind. */
const REMEMBER_MS = 60_000;

/**
 * When this app itself was on the air. A receiver beside the transmitter hears
 * the app's own codes exactly as it hears the remote's, so whoever listens for
 * the remote asks here before believing what it heard.
 */
@Injectable()
export class RadioActivity {
  /** Replaced in tests. */
  now: () => number = Date.now;
  private spans: Span[] = [];

  /** Marks the app as transmitting for as long as `work` runs. */
  async during<T>(work: () => Promise<T>): Promise<T> {
    const span: Span = { from: this.now(), to: null };
    this.spans.push(span);
    try {
      return await work();
    } finally {
      span.to = this.now();
      const oldest = span.to - REMEMBER_MS;
      this.spans = this.spans.filter((s) => s.to === null || s.to >= oldest);
    }
  }

  /** True when the app transmitted at any moment between the two times. */
  overlaps(from: number, to: number): boolean {
    return this.spans.some((span) => span.from <= to && (span.to ?? Infinity) >= from);
  }
}

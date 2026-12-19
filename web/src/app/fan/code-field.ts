import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
  output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

/** What the last recording into a field came to. */
export interface CodeNote {
  text: string;
  /** True when the recording should not be trusted as it is. */
  warn: boolean;
  /** Name of the kept recording, offered for download when something is off. */
  recording?: string | null;
}

/**
 * A remote code (a string of 0s and 1s), with a button to try it on the air
 * and, when a receiver is plugged in, one to record it from the remote.
 */
@Component({
  selector: 'app-code-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <label class="field">
      <span>{{ label() }}</span>
      <div class="row" [class.with-record]="canRecord()">
        <textarea
          class="code"
          rows="1"
          inputmode="numeric"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="1011001001…"
          [ngModel]="value()"
          (ngModelChange)="value.set(clean($event))"
          (keydown.enter)="$event.preventDefault()"
          [attr.aria-invalid]="value() !== '' && !valid() ? true : null"
        ></textarea>
        @if (canRecord()) {
          <button
            type="button"
            class="btn small record"
            [class.active]="listening()"
            [disabled]="busy()"
            [attr.aria-label]="'Record ' + label() + ' from the remote'"
            (click)="record.emit()"
          >
            <span class="dot" aria-hidden="true"></span>
            {{ listening() ? 'Listening' : 'Record' }}
          </button>
        }
        <button
          type="button"
          class="btn small"
          [disabled]="!valid() || testing() || busy()"
          [attr.aria-label]="'Send ' + label() + ' now'"
          (click)="test.emit(value())"
        >
          Test
        </button>
      </div>
    </label>
    @if (listening()) {
      <div class="status" role="status">
        <div class="bar" aria-hidden="true"><div></div></div>
        Hold this button down on the remote now, until this finishes.
      </div>
    } @else if (note(); as n) {
      <div class="status" [class.warn]="n.warn" role="status">
        {{ n.text }}
        @if (n.warn && n.recording) {
          <a [href]="'/api/capture/recordings/' + n.recording" download>Download the recording</a>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 6px;
    }

    .row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: start;
      gap: 8px;
    }

    .row.with-record {
      grid-template-columns: minmax(0, 1fr) auto auto;
    }

    .btn {
      min-height: 42px;
    }

    textarea {
      min-width: 0;
      width: 100%;
    }

    textarea[aria-invalid] {
      border-color: var(--danger);
    }

    .record {
      gap: 6px;
    }

    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--danger);
    }

    .record.active .dot {
      animation: pulse 1s ease-in-out infinite;
    }

    .status {
      font-size: 0.875rem;
      color: var(--muted);
      overflow-wrap: anywhere;
    }

    .status.warn {
      color: var(--text);
      padding: 8px 10px;
      border-left: 3px solid var(--danger);
      background: var(--surface-2);
      border-radius: 0 8px 8px 0;
    }

    .status a {
      white-space: nowrap;
    }

    .bar {
      height: 4px;
      margin-bottom: 6px;
      border-radius: 2px;
      background: var(--border);
      overflow: hidden;
    }

    .bar div {
      height: 100%;
      background: var(--danger);
      transform-origin: left;
      animation: fill 5s linear forwards;
    }

    @keyframes fill {
      from {
        transform: scaleX(0);
      }
      to {
        transform: scaleX(1);
      }
    }

    @keyframes pulse {
      50% {
        opacity: 0.25;
      }
    }

    /* On a phone the code gets the full width and the buttons sit under it. */
    @media (max-width: 520px) {
      .row.with-record {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }

      .row.with-record textarea {
        grid-column: 1 / -1;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .record.active .dot {
        animation: none;
      }
    }
  `,
})
export class CodeField {
  readonly label = input.required<string>();
  readonly value = model('');
  /** True while any test transmission is in flight. */
  readonly testing = input(false);
  /** A receiver is plugged in, so this code can be recorded. */
  readonly canRecord = input(false);
  /** This field is the one being recorded right now. */
  readonly listening = input(false);
  /** Some field is being recorded: there is one receiver, so the rest wait. */
  readonly busy = input(false);
  readonly note = input<CodeNote>();
  /** Asks the page to transmit this code with the radio settings on screen. */
  readonly test = output<string>();
  /** Asks the page to listen for this button on the remote. */
  readonly record = output<void>();

  protected valid(): boolean {
    return /^[01]+$/.test(this.value());
  }

  /** Pasted codes often come with spaces or line breaks. */
  protected clean(text: string): string {
    return text.replace(/\s+/g, '');
  }
}

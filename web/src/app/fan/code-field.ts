import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  Injector,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CodeWave } from './code-wave';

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
  imports: [FormsModule, CodeWave],
  template: `
    <label class="field">
      <span>{{ label() }}</span>
      <div class="row" [class.with-record]="canRecord()">
        @if (valid() && !editing()) {
          <button
            type="button"
            class="wave"
            [attr.aria-label]="'Edit the bits of ' + label()"
            (click)="edit()"
          >
            <app-code-wave [code]="value()" [symbolUs]="symbolUs()" />
            <span class="edit-hint" aria-hidden="true">Edit bits</span>
          </button>
        } @else {
          <textarea
            #bits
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
            (blur)="editing.set(false)"
          ></textarea>
        }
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
          <a [href]="'api/capture/recordings/' + n.recording" download>Download the recording</a>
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

    .wave {
      position: relative;
      display: block;
      min-width: 0;
      width: 100%;
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: text;
      border-radius: 10px;
    }

    .wave:focus-visible {
      outline: none;
      box-shadow: var(--focus);
    }

    .edit-hint {
      position: absolute;
      top: 6px;
      right: 8px;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 0.7rem;
      color: var(--muted);
      background: var(--surface);
      border: 1px solid var(--border);
      opacity: 0;
      transition: opacity 0.15s;
    }

    .wave:hover .edit-hint,
    .wave:focus-visible .edit-hint {
      opacity: 1;
    }

    @media (hover: none) {
      .edit-hint {
        opacity: 0.85;
      }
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

      .row.with-record textarea,
      .row.with-record .wave {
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
  /** Length of one symbol, to say how long the code lasts on the air. */
  readonly symbolUs = input<number | null>(null);
  /** Asks the page to transmit this code with the radio settings on screen. */
  readonly test = output<string>();
  /** Asks the page to listen for this button on the remote. */
  readonly record = output<void>();

  /** Showing the raw 0s and 1s instead of the waveform. */
  protected readonly editing = signal(false);
  private readonly bits = viewChild<ElementRef<HTMLTextAreaElement>>('bits');
  private readonly injector = inject(Injector);

  protected edit(): void {
    this.editing.set(true);
    afterNextRender(() => this.bits()?.nativeElement.focus(), { injector: this.injector });
  }

  protected valid(): boolean {
    return /^[01]+$/.test(this.value());
  }

  /** Pasted codes often come with spaces or line breaks. */
  protected clean(text: string): string {
    return text.replace(/\s+/g, '');
  }
}

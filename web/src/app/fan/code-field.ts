import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
  output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

/** A remote code (a string of 0s and 1s) with a button to try it on the air. */
@Component({
  selector: 'app-code-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    <label class="field">
      <span>{{ label() }}</span>
      <div class="row">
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
        <button
          type="button"
          class="btn small"
          [disabled]="!valid() || testing()"
          [attr.aria-label]="'Send ' + label() + ' now'"
          (click)="test.emit(value())"
        >
          Test
        </button>
      </div>
    </label>
  `,
  styles: `
    .row {
      display: grid;
      grid-template-columns: 1fr auto;
      align-items: start;
      gap: 8px;
    }

    .btn {
      min-height: 42px;
    }

    textarea[aria-invalid] {
      border-color: var(--danger);
    }
  `,
})
export class CodeField {
  readonly label = input.required<string>();
  readonly value = model('');
  /** True while any test transmission is in flight. */
  readonly testing = input(false);
  /** Asks the page to transmit this code with the radio settings on screen. */
  readonly test = output<string>();

  protected valid(): boolean {
    return /^[01]+$/.test(this.value());
  }

  /** Pasted codes often come with spaces or line breaks. */
  protected clean(text: string): string {
    return text.replace(/\s+/g, '');
  }
}

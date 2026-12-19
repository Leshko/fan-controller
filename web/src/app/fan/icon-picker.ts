import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
  signal,
} from '@angular/core';
import { BUTTON_ICONS, ButtonIcon } from './button-icons';

/** Chooses the icon for a button: a button showing the current one opens the set. */
@Component({
  selector: 'app-icon-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonIcon],
  template: `
    <div class="field">
      <span>Icon</span>
      <button
        type="button"
        class="btn current"
        [attr.aria-expanded]="open()"
        [attr.aria-label]="'Icon for ' + label() + ': ' + currentLabel()"
        (click)="open.set(!open())"
      >
        @if (value()) {
          <app-button-icon [name]="value()" />
        } @else {
          <span class="none">None</span>
        }
      </button>
    </div>
    @if (open()) {
      <div class="choices" role="group" [attr.aria-label]="'Icon for ' + label()">
        <button
          type="button"
          class="btn choice"
          [class.active]="!value()"
          [attr.aria-pressed]="!value()"
          (click)="choose(undefined)"
        >
          <span class="none">None</span>
        </button>
        @for (icon of icons; track icon.key) {
          <button
            type="button"
            class="btn choice"
            [class.active]="value() === icon.key"
            [attr.aria-pressed]="value() === icon.key"
            [attr.aria-label]="icon.label"
            [title]="icon.label"
            (click)="choose(icon.key)"
          >
            <app-button-icon [name]="icon.key" />
          </button>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: contents;
    }

    .current {
      width: 64px;
      min-height: 42px;
      padding: 4px;
    }

    .none {
      font-size: 0.8125rem;
      color: var(--muted);
    }

    .choices {
      grid-column: 1 / -1;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(48px, 1fr));
      gap: 6px;
    }

    .choice {
      min-height: 46px;
      padding: 4px;
    }

    .choice.active {
      border-color: var(--accent);
      box-shadow: inset 0 0 0 1px var(--accent);
    }
  `,
})
export class IconPicker {
  /** What the icon is for, to name the controls. */
  readonly label = input.required<string>();
  readonly value = model<string>();

  protected readonly icons = BUTTON_ICONS;
  protected readonly open = signal(false);

  protected currentLabel(): string {
    return BUTTON_ICONS.find((icon) => icon.key === this.value())?.label ?? 'none';
  }

  protected choose(key: string | undefined): void {
    this.value.set(key);
    this.open.set(false);
  }
}

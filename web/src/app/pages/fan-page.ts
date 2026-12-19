import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
} from '@angular/core';
import { Title } from '@angular/platform-browser';
import { Store } from '../core/store';
import { FanCard } from '../fan/fan-card';

/**
 * One fan on a page of its own, at /fan/<id>. This is the address to share:
 * it controls that fan and shows nothing else.
 */
@Component({
  selector: 'app-fan-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FanCard],
  template: `
    <main>
      @if (store.fans() === null) {
        <p class="muted">Loading…</p>
      } @else if (fan(); as f) {
        <app-fan-card [fan]="f" />
      } @else {
        <div class="panel">
          <h2>This fan is not here any more</h2>
          <p>It may have been removed. Ask for a new link.</p>
        </div>
      }
    </main>
  `,
  styles: `
    main {
      max-width: 460px;
      margin: 0 auto;
      padding: 24px 16px 96px;
    }
  `,
})
export class FanPage {
  /** From the route: /fan/:id */
  readonly id = input.required<string>();

  protected readonly store = inject(Store);
  protected readonly fan = computed(() => this.store.fan(this.id()));

  constructor() {
    const title = inject(Title);
    effect(() => {
      const name = this.fan()?.name;
      if (name) title.setTitle(name);
    });
  }
}

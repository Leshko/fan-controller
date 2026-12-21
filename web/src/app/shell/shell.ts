import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Store } from '../core/store';

/** Header and navigation around the management pages. */
@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <header>
      <div class="bar">
        <a class="brand" routerLink="/">Fan Controller</a>
        <nav aria-label="Main">
          <a
            routerLink="/"
            routerLinkActive="active"
            [routerLinkActiveOptions]="{ exact: true }"
            ariaCurrentWhenActive="page"
            >Fans</a
          >
          <a routerLink="/settings" routerLinkActive="active" ariaCurrentWhenActive="page">
            Settings
            @if (store.update()?.updateAvailable) {
              <span class="dot" title="Update available"></span>
              <span class="sr">(update available)</span>
            }
          </a>
          <a routerLink="/system" routerLinkActive="active" ariaCurrentWhenActive="page">System</a>
        </nav>
      </div>
    </header>
    <main>
      <router-outlet />
    </main>
  `,
  styles: `
    header {
      border-bottom: 1px solid var(--border);
      background: var(--surface);
    }

    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      max-width: 1080px;
      margin: 0 auto;
      padding: 10px 16px;
    }

    .brand {
      color: var(--text);
      font-weight: 700;
      text-decoration: none;
    }

    nav {
      display: flex;
      gap: 4px;
    }

    nav a {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 38px;
      padding: 6px 12px;
      border-radius: 9px;
      color: var(--muted);
      font-weight: 550;
      text-decoration: none;
    }

    nav a:hover {
      color: var(--text);
      background: var(--surface-2);
    }

    nav a.active {
      color: var(--accent);
      background: var(--accent-soft);
    }

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--light);
    }

    .sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    main {
      max-width: 1080px;
      margin: 0 auto;
      padding: 24px 16px 96px;
    }
  `,
})
export class Shell {
  protected readonly store = inject(Store);
}

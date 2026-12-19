import { Injectable, signal } from '@angular/core';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

/** Short messages that confirm an action or report a failure. */
@Injectable({ providedIn: 'root' })
export class Toasts {
  readonly items = signal<Toast[]>([]);
  private nextId = 1;

  info(text: string): void {
    this.show(text, 'info', 3500);
  }

  error(text: string): void {
    this.show(text, 'error', 7000);
  }

  dismiss(id: number): void {
    this.items.update((items) => items.filter((t) => t.id !== id));
  }

  private show(text: string, kind: Toast['kind'], ms: number): void {
    const id = this.nextId++;
    this.items.update((items) => [...items.slice(-2), { id, text, kind }]);
    setTimeout(() => this.dismiss(id), ms);
  }
}

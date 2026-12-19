import { Controller, MessageEvent, Sse } from '@nestjs/common';
import {
  Observable,
  endWith,
  ignoreElements,
  interval,
  map,
  merge,
  startWith,
  takeUntil,
} from 'rxjs';
import { EventsService } from './events.service.js';

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  /** Live updates for the UI: every open page stays in step with HA and other pages. */
  @Sse()
  stream(): Observable<MessageEvent> {
    const events = this.events.stream.pipe(
      map(
        (event): MessageEvent => ({
          type: event.type,
          data: event.data as object,
        }),
      ),
    );
    // Emits once, when the app is shutting down and the event stream ends.
    const closed = this.events.stream.pipe(ignoreElements(), endWith(true));
    // A periodic event keeps idle connections from being dropped and lets the
    // browser notice a dead one.
    const ping = interval(25_000).pipe(
      map((): MessageEvent => ({ type: 'ping', data: {} })),
      takeUntil(closed),
    );
    return merge(events, ping).pipe(
      startWith<MessageEvent>({ type: 'ready', data: {} }),
    );
  }
}

import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';

/** Something the UI (over Server-Sent Events) and the MQTT bridge react to. */
export interface AppEvent {
  /**
   * fan          a fan was added, edited, or its tracked state changed (data: Fan)
   * fanRemoved   a fan was deleted (data: { id })
   * mqtt         the broker connection changed (data: MqttStatus)
   * update       the updater moved to another step (data: UpdateStatus)
   * capture      a USB receiver was plugged in or pulled out (data: CaptureStatus)
   * system       the Pi is about to shut down or reboot, or that failed
   *              (data: { power: 'shutdown' | 'reboot' | null; error?: string })
   * remoteLog    the receiver heard something while listening for remotes, or
   *              heard more of a press still going on (data: RemoteLogEntry)
   */
  type: 'fan' | 'fanRemoved' | 'mqtt' | 'update' | 'capture' | 'system' | 'remoteLog';
  data: unknown;
}

@Injectable()
export class EventsService implements BeforeApplicationShutdown {
  private readonly subject = new Subject<AppEvent>();

  get stream(): Observable<AppEvent> {
    return this.subject.asObservable();
  }

  emit(type: AppEvent['type'], data: unknown): void {
    this.subject.next({ type, data });
  }

  /**
   * Open event streams keep the HTTP server alive, so end them before it
   * closes; otherwise a restart for an update would hang on a browser tab.
   */
  beforeApplicationShutdown(): void {
    this.subject.complete();
  }
}

import { Injectable, inject, signal } from '@angular/core';
import { Api } from './api';
import type { CaptureStatus, Fan, MqttStatus, RemoteLogEntry, UpdateStatus } from './models';

/**
 * The live picture of the controller. It is loaded once and then kept current
 * by the server's event stream, so a change made in Home Assistant or on
 * someone else's phone shows up here without a refresh.
 */
@Injectable({ providedIn: 'root' })
export class Store {
  private readonly api = inject(Api);

  /** null until the first load finishes. */
  readonly fans = signal<Fan[] | null>(null);
  readonly mqtt = signal<MqttStatus | null>(null);
  readonly update = signal<UpdateStatus | null>(null);
  /** The USB radio receiver for recording remotes; changes as it is plugged in and out. */
  readonly receiver = signal<CaptureStatus | null>(null);
  /** The latest thing the receiver heard, or more of a press still going on. */
  readonly heard = signal<RemoteLogEntry | null>(null);
  /** False while the connection to the controller is down. */
  readonly connected = signal(true);

  /** The version this page was loaded from, to notice an update underneath it. */
  private loadedVersion: string | null = null;

  constructor() {
    const events = new EventSource('api/events');
    // "ready" arrives on every (re)connection: reload everything, since
    // changes made while disconnected were missed.
    events.addEventListener('ready', () => {
      this.connected.set(true);
      void this.refresh();
    });
    events.addEventListener('fan', (e) => this.upsert(parse<Fan>(e)));
    events.addEventListener('fanRemoved', (e) => {
      const { id } = parse<{ id: string }>(e);
      this.fans.update((fans) => fans?.filter((f) => f.id !== id) ?? null);
    });
    events.addEventListener('mqtt', (e) => this.mqtt.set(parse<MqttStatus>(e)));
    events.addEventListener('update', (e) => this.update.set(parse<UpdateStatus>(e)));
    events.addEventListener('capture', (e) => this.receiver.set(parse<CaptureStatus>(e)));
    events.addEventListener('remoteLog', (e) => this.heard.set(parse<RemoteLogEntry>(e)));
    // EventSource reconnects by itself; this only drives the "offline" banner.
    events.onerror = () => this.connected.set(false);
  }

  fan(id: string): Fan | undefined {
    return this.fans()?.find((f) => f.id === id);
  }

  upsert(fan: Fan): void {
    this.fans.update((fans) => {
      if (!fans) return fans;
      return fans.some((f) => f.id === fan.id)
        ? fans.map((f) => (f.id === fan.id ? fan : f))
        : [...fans, fan];
    });
  }

  remove(id: string): void {
    this.fans.update((fans) => fans?.filter((f) => f.id !== id) ?? null);
  }

  private async refresh(): Promise<void> {
    try {
      const [fans, mqtt, update, receiver] = await Promise.all([
        this.api.listFans(),
        this.api.mqttStatus(),
        this.api.updateStatus(),
        this.api.captureStatus(),
      ]);
      // After an over-the-air update the server is newer than this page:
      // reload to get the matching UI.
      if (this.loadedVersion && this.loadedVersion !== update.currentVersion) {
        location.reload();
        return;
      }
      this.loadedVersion = update.currentVersion;
      this.fans.set(fans);
      this.mqtt.set(mqtt);
      this.update.set(update);
      this.receiver.set(receiver);
    } catch {
      this.connected.set(false);
    }
  }
}

function parse<T>(event: Event): T {
  return JSON.parse((event as MessageEvent<string>).data) as T;
}

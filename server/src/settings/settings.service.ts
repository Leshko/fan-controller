import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { AppPaths } from '../core/app-paths.js';
import { JsonStore } from '../core/json-store.js';
import type {
  Settings,
  SettingsView,
  UpdateSettings,
} from './settings.schemas.js';

@Injectable()
export class SettingsService {
  private readonly store: JsonStore<Partial<Settings>>;
  private settings: Settings;
  private readonly changes = new Subject<Settings>();

  constructor(paths: AppPaths) {
    this.store = new JsonStore(paths.dataFile('settings.json'));
    this.settings = this.withDefaults(this.store.load() ?? {});
  }

  /** Emits the new settings after every change. */
  get changed(): Observable<Settings> {
    return this.changes.asObservable();
  }

  get(): Settings {
    return this.settings;
  }

  view(): SettingsView {
    const { mqtt, rf, update, receiver, publicUrl } = this.settings;
    const { password, ...mqttRest } = mqtt;
    return {
      mqtt: { ...mqttRest, hasPassword: password !== '' },
      rf,
      update,
      receiver,
      publicUrl,
    };
  }

  async update(patch: UpdateSettings): Promise<SettingsView> {
    this.settings = {
      mqtt: { ...this.settings.mqtt, ...patch.mqtt },
      rf: { ...this.settings.rf, ...patch.rf },
      update: { ...this.settings.update, ...patch.update },
      receiver: { ...this.settings.receiver, ...patch.receiver },
      publicUrl: (patch.publicUrl ?? this.settings.publicUrl).replace(/\/+$/, ''),
    };
    await this.store.save(this.settings);
    this.changes.next(this.settings);
    return this.view();
  }

  /**
   * First-run values. Environment variables only seed the defaults (the
   * installer sets SENDOOK_PATH); after that the stored settings win.
   */
  private withDefaults(stored: Partial<Settings>): Settings {
    const env = process.env;
    return {
      mqtt: {
        enabled: Boolean(env.MQTT_URL),
        url: env.MQTT_URL ?? '',
        username: env.MQTT_USERNAME ?? '',
        password: env.MQTT_PASSWORD ?? '',
        baseTopic: 'fancontroller',
        discoveryPrefix: 'homeassistant',
        ...stored.mqtt,
      },
      rf: {
        transmitter: 'rpitx',
        // Low on purpose: raise it only if a fan does not respond.
        cc1101PowerDbm: -15,
        sendookPath: env.SENDOOK_PATH ?? '/home/pi/rpitx/sendook',
        useSudo: env.SENDOOK_SUDO === '1',
        // Anything that is not a Pi has no radio: default to logging only.
        dryRun: process.platform !== 'linux',
        ...stored.rf,
      },
      // Only this is taken from what was stored: files written before the
      // repository went public also hold a repository name and a token here.
      update: { autoUpdate: stored.update?.autoUpdate ?? true },
      receiver: { listenGain: 'normal', hopBands: false, priorityFanId: null, ...stored.receiver },
      publicUrl: stored.publicUrl ?? env.PUBLIC_URL ?? '',
    };
  }
}

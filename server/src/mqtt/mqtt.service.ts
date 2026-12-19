import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { connect, type MqttClient } from 'mqtt';
import { Subscription } from 'rxjs';
import { AppPaths } from '../core/app-paths.js';
import { EventsService } from '../core/events.service.js';
import {
  BUTTON_ICONS,
  type Fan,
  type FanButton,
  type FanCommand,
} from '../fans/fans.schemas.js';
import { FansService, type FanChange } from '../fans/fans.service.js';
import type { Settings } from '../settings/settings.schemas.js';
import { SettingsService } from '../settings/settings.service.js';

export interface MqttStatus {
  enabled: boolean;
  connected: boolean;
  /** The last connection problem, cleared once connected. */
  error: string | null;
}

/** The parts of the settings a connection is built from. */
type Target = Pick<Settings, 'mqtt' | 'publicUrl'>;

/**
 * How long a bare "ON" waits for a speed to follow. Home Assistant turns a
 * fan on at a speed by sending ON and then the percentage; waiting lets that
 * become one transmission instead of two.
 */
const ON_SETTLE_MS = 300;

/**
 * Publishes every fan to Home Assistant through MQTT discovery and carries
 * out the commands it sends back.
 *
 * Per fan, with <base> = settings.mqtt.baseTopic:
 *
 *   <base>/status                          online | offline (last will)
 *   <base>/<id>/fan/set                    <- ON | OFF
 *   <base>/<id>/fan/state                  -> ON | OFF
 *   <base>/<id>/fan/percentage/set         <- 1..n (speed index, 0 = off)
 *   <base>/<id>/fan/percentage/state       -> 1..n
 *   <base>/<id>/light/set                  <- ON | OFF
 *   <base>/<id>/light/state                -> ON | OFF
 *   <base>/<id>/button/<button>/press      <- PRESS (one per extra button)
 *
 * State topics are retained, so Home Assistant has the state after a restart.
 */
@Injectable()
export class MqttService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MqttService.name);
  private readonly subscriptions = new Subscription();
  private client: MqttClient | null = null;
  /** The settings the current client was created with. */
  private target: Target | null = null;
  private state: MqttStatus = { enabled: false, connected: false, error: null };
  private readonly pendingOn = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly settings: SettingsService,
    private readonly fans: FansService,
    private readonly events: EventsService,
    private readonly paths: AppPaths,
  ) {}

  get status(): MqttStatus {
    return this.state;
  }

  onApplicationBootstrap(): void {
    this.subscriptions.add(
      this.settings.changed.subscribe((settings) => {
        const next = pick(settings);
        if (JSON.stringify(next) !== JSON.stringify(this.target)) {
          void this.reconnect(next);
        }
      }),
    );
    this.subscriptions.add(
      this.fans.changes.subscribe((change) => this.onFanChange(change)),
    );
    void this.reconnect(pick(this.settings.get()));
  }

  async onModuleDestroy(): Promise<void> {
    this.subscriptions.unsubscribe();
    await this.disconnect();
  }

  private async reconnect(next: Target): Promise<void> {
    const previous = this.target;
    // Entities announced under the old topics would linger in Home Assistant
    // as duplicates; withdraw them while the old connection is still up.
    // (Merely switching MQTT off leaves them in place, shown as unavailable.)
    if (
      previous &&
      this.client?.connected &&
      (previous.mqtt.baseTopic !== next.mqtt.baseTopic ||
        previous.mqtt.discoveryPrefix !== next.mqtt.discoveryPrefix)
    ) {
      for (const fan of this.fans.list()) this.withdraw(fan, previous);
    }
    await this.disconnect();
    this.target = next;

    const { enabled, url, username, password, baseTopic } = next.mqtt;
    if (!enabled || !url) {
      this.setStatus({ enabled, connected: false, error: null });
      return;
    }
    this.setStatus({ enabled, connected: false, error: null });

    let client: MqttClient;
    try {
      client = connect(url, {
        clientId: `fancontroller_${Math.random().toString(16).slice(2, 10)}`,
        username: username || undefined,
        password: password || undefined,
        reconnectPeriod: 5_000,
        connectTimeout: 10_000,
        will: {
          topic: `${baseTopic}/status`,
          payload: 'offline',
          retain: true,
          qos: 1,
        },
      });
    } catch (error) {
      this.setStatus({ enabled, connected: false, error: message(error) });
      return;
    }
    this.client = client;

    client.on('connect', () => {
      this.logger.log(`Connected to ${redact(url)}`);
      this.setStatus({ enabled, connected: true, error: null });
      client.subscribe([
        `${baseTopic}/+/fan/set`,
        `${baseTopic}/+/fan/percentage/set`,
        `${baseTopic}/+/light/set`,
        `${baseTopic}/+/button/+/press`,
        // Home Assistant announces itself here when it (re)starts.
        `${next.mqtt.discoveryPrefix}/status`,
      ]);
      this.publish(`${baseTopic}/status`, 'online');
      this.announceAll();
    });
    client.on('message', (topic, payload) => {
      this.onMessage(topic, payload.toString().trim());
    });
    client.on('close', () => {
      if (this.client === client && this.state.connected) {
        this.setStatus({ ...this.state, connected: false });
      }
    });
    client.on('error', (error) => {
      this.logger.warn(`MQTT: ${error.message}`);
      if (this.client === client) {
        this.setStatus({ enabled, connected: false, error: error.message });
      }
    });
  }

  private async disconnect(): Promise<void> {
    for (const timer of this.pendingOn.values()) clearTimeout(timer);
    this.pendingOn.clear();
    const client = this.client;
    this.client = null;
    if (!client) return;
    try {
      if (client.connected && this.target) {
        await client.publishAsync(
          `${this.target.mqtt.baseTopic}/status`,
          'offline',
          { retain: true, qos: 1 },
        );
      }
      await client.endAsync();
    } catch {
      client.end(true);
    }
  }

  // ---- Incoming commands -------------------------------------------------

  private onMessage(topic: string, payload: string): void {
    const target = this.target;
    if (!target) return;
    if (topic === `${target.mqtt.discoveryPrefix}/status`) {
      if (payload === 'online') this.announceAll();
      return;
    }
    const prefix = `${target.mqtt.baseTopic}/`;
    if (!topic.startsWith(prefix)) return;
    const [id, ...rest] = topic.slice(prefix.length).split('/');
    const value = payload.toUpperCase();

    if (rest.length === 3 && rest[0] === 'button' && rest[2] === 'press') {
      this.run(id, { type: 'button', id: rest[1] });
      return;
    }

    switch (rest.join('/')) {
      case 'light/set':
        if (value === 'ON' || value === 'OFF') {
          this.run(id, { type: 'light', on: value === 'ON' });
        }
        break;
      case 'fan/set':
        if (value === 'OFF') {
          this.cancelPendingOn(id);
          this.run(id, { type: 'power', on: false });
        } else if (value === 'ON') {
          this.cancelPendingOn(id);
          this.pendingOn.set(
            id,
            setTimeout(() => {
              this.pendingOn.delete(id);
              this.run(id, { type: 'power', on: true });
            }, ON_SETTLE_MS),
          );
        }
        break;
      case 'fan/percentage/set': {
        const speed = Number(payload);
        if (Number.isInteger(speed) && speed >= 0) {
          this.cancelPendingOn(id);
          this.run(id, { type: 'speed', speed });
        }
        break;
      }
    }
  }

  private cancelPendingOn(id: string): void {
    clearTimeout(this.pendingOn.get(id));
    this.pendingOn.delete(id);
  }

  private run(id: string, command: FanCommand): void {
    this.fans.command(id, command).catch((error: unknown) => {
      this.logger.warn(
        `Command ${JSON.stringify(command)} for "${id}" failed: ${message(error)}`,
      );
      // Put Home Assistant back in step with what is actually tracked.
      const fan = this.fans.list().find((f) => f.id === id);
      if (fan) this.publishState(fan);
    });
  }

  // ---- Outgoing state and discovery --------------------------------------

  private onFanChange(change: FanChange): void {
    if (!this.client?.connected || !this.target) return;
    switch (change.kind) {
      case 'saved':
        // Buttons that were edited away would otherwise stay in Home Assistant.
        for (const button of change.previous?.buttons ?? []) {
          if (!change.fan.buttons.some((b) => b.id === button.id)) {
            this.publish(buttonTopics(change.fan, button, this.target).config, '');
          }
        }
        this.announce(change.fan);
        break;
      case 'state':
        this.publishState(change.fan);
        break;
      case 'removed':
        this.withdraw(change.fan, this.target);
        break;
    }
  }

  private announceAll(): void {
    for (const fan of this.fans.list()) this.announce(fan);
  }

  /** Tells Home Assistant the fan exists (or changed), then its state. */
  private announce(fan: Fan): void {
    const target = this.target;
    if (!target) return;
    const topics = topicsFor(fan, target);
    const device = {
      identifiers: [topics.uniqueId],
      name: fan.name,
      manufacturer: 'FanController',
      model: `RF fan, ${(fan.rf.frequencyHz / 1e6).toFixed(3)} MHz`,
      sw_version: this.paths.version,
      ...(target.publicUrl
        ? { configuration_url: `${target.publicUrl}/fan/${fan.id}` }
        : {}),
    };
    const availability = { availability_topic: topics.availability };

    this.publish(
      topics.fanConfig,
      JSON.stringify({
        // null: the entity takes the device's name.
        name: null,
        unique_id: `${topics.uniqueId}_fan`,
        ...availability,
        command_topic: topics.fanSet,
        state_topic: topics.fanState,
        // Home Assistant insists on max > min, so a single-speed fan is on/off only.
        ...(fan.speeds.length > 1
          ? {
              percentage_command_topic: topics.percentageSet,
              percentage_state_topic: topics.percentageState,
              speed_range_min: 1,
              speed_range_max: fan.speeds.length,
            }
          : {}),
        device,
      }),
    );
    this.publish(
      topics.lightConfig,
      fan.light.mode === 'none'
        ? ''
        : JSON.stringify({
            name: 'Light',
            unique_id: `${topics.uniqueId}_light`,
            ...availability,
            command_topic: topics.lightSet,
            state_topic: topics.lightState,
            device,
          }),
    );
    for (const button of fan.buttons) {
      const buttonTopic = buttonTopics(fan, button, target);
      this.publish(
        buttonTopic.config,
        JSON.stringify({
          name: button.name,
          ...(button.icon ? { icon: BUTTON_ICONS[button.icon] } : {}),
          unique_id: buttonTopic.uniqueId,
          ...availability,
          command_topic: buttonTopic.press,
          payload_press: 'PRESS',
          device,
        }),
      );
    }
    this.publishState(fan);
  }

  private publishState(fan: Fan): void {
    const target = this.target;
    if (!target) return;
    const topics = topicsFor(fan, target);
    this.publish(topics.fanState, fan.state.speed > 0 ? 'ON' : 'OFF');
    // While off, the slider keeps showing the speed it will come back at.
    const speed = fan.state.speed || fan.state.lastSpeed;
    if (speed > 0) this.publish(topics.percentageState, String(speed));
    if (fan.light.mode !== 'none') {
      this.publish(topics.lightState, fan.state.light ? 'ON' : 'OFF');
    }
  }

  /** Removes the fan's entities from Home Assistant and its retained state. */
  private withdraw(fan: Fan, target: Target): void {
    const topics = topicsFor(fan, target);
    for (const topic of [
      topics.fanConfig,
      topics.lightConfig,
      topics.fanState,
      topics.percentageState,
      topics.lightState,
      ...fan.buttons.map((button) => buttonTopics(fan, button, target).config),
    ]) {
      this.publish(topic, '');
    }
  }

  private publish(topic: string, payload: string): void {
    this.client?.publish(topic, payload, { retain: true, qos: 1 });
  }

  private setStatus(status: MqttStatus): void {
    this.state = status;
    this.events.emit('mqtt', status);
  }
}

function pick(settings: Settings): Target {
  return { mqtt: settings.mqtt, publicUrl: settings.publicUrl };
}

function topicsFor(fan: Fan, target: Target) {
  const { baseTopic, discoveryPrefix } = target.mqtt;
  const uniqueId = `${baseTopic}_${fan.id}`.replace(/[^a-zA-Z0-9_]/g, '_');
  const root = `${baseTopic}/${fan.id}`;
  return {
    uniqueId,
    availability: `${baseTopic}/status`,
    fanConfig: `${discoveryPrefix}/fan/${uniqueId}/config`,
    lightConfig: `${discoveryPrefix}/light/${uniqueId}/config`,
    fanSet: `${root}/fan/set`,
    fanState: `${root}/fan/state`,
    percentageSet: `${root}/fan/percentage/set`,
    percentageState: `${root}/fan/percentage/state`,
    lightSet: `${root}/light/set`,
    lightState: `${root}/light/state`,
  };
}

function buttonTopics(fan: Fan, button: FanButton, target: Target) {
  const uniqueId = `${topicsFor(fan, target).uniqueId}_button_${button.id.replace(/-/g, '_')}`;
  return {
    uniqueId,
    config: `${target.mqtt.discoveryPrefix}/button/${uniqueId}/config`,
    press: `${target.mqtt.baseTopic}/${fan.id}/button/${button.id}/press`,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Broker URLs may carry credentials; keep them out of the log. */
function redact(url: string): string {
  return url.replace(/\/\/[^@/]*@/, '//');
}

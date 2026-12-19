import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { AppPaths } from '../core/app-paths.js';
import { EventsService } from '../core/events.service.js';
import { JsonStore } from '../core/json-store.js';
import { TransmitterService } from '../rf/transmitter.service.js';
import type {
  CommandResult,
  Fan,
  FanButton,
  FanCommand,
  FanInput,
  FanState,
  RemoteControl,
  SyncState,
} from './fans.schemas.js';

export interface FanChange {
  /** saved: added or edited. state: only the tracked state moved. */
  kind: 'saved' | 'state' | 'removed';
  fan: Fan;
  /** The fan as it was before an edit. */
  previous?: Fan;
}

/** Ids the UI's routes use for something else. */
const RESERVED_IDS = new Set(['new']);

/**
 * The fan this project started with: a 303.9 MHz remote, each button captured
 * and replayed with rpitx (the .complex16s recordings and cmds.yml at the top
 * of the repository). It is created on first run so
 * the existing setup keeps working without retyping the codes.
 */
const ORIGINAL_FAN: FanInput = {
  name: 'Ceiling Fan',
  rf: {
    frequencyHz: 303_941_000,
    bit0Us: 333,
    bit1Us: 333,
    repeat: 4,
    pauseUs: 10_000,
  },
  light: {
    mode: 'toggle',
    toggleCode: '101100100100100101100100100100100101100',
  },
  fanOffCode: '101100100100100101100100100100101100100',
  fanOffToggles: false,
  speeds: [
    { name: 'Low', code: '101100100100100101100100101100100100100' },
    { name: 'Medium', code: '101100100100100101100101100100100100100' },
    { name: 'High', code: '110110010010010010110110010010010010010' },
  ],
  buttons: [],
  followRemote: false,
};

@Injectable()
export class FansService {
  private readonly store: JsonStore<{ fans: Fan[] }>;
  private fans: Fan[];
  private readonly changeSubject = new Subject<FanChange>();
  /**
   * Commands run one at a time. Deciding whether to press a toggle button and
   * recording the result must not interleave with another command, or two
   * "light on" requests arriving together would press it twice.
   */
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    paths: AppPaths,
    private readonly transmitter: TransmitterService,
    private readonly events: EventsService,
  ) {
    this.store = new JsonStore(paths.dataFile('fans.json'));
    const stored = this.store.load();
    if (stored) {
      // Fans saved before these fields existed.
      this.fans = stored.fans.map((fan) => ({
        ...fan,
        fanOffToggles: fan.fanOffToggles ?? false,
        buttons: fan.buttons ?? [],
        followRemote: fan.followRemote ?? false,
      }));
    } else {
      this.fans = [];
      this.fans.push(this.build(ORIGINAL_FAN));
      void this.store.save({ fans: this.fans });
    }
  }

  /** For the MQTT bridge. */
  get changes(): Observable<FanChange> {
    return this.changeSubject.asObservable();
  }

  list(): Fan[] {
    return this.fans;
  }

  get(id: string): Fan {
    const fan = this.fans.find((f) => f.id === id);
    if (!fan) throw new NotFoundException(`There is no fan "${id}"`);
    return fan;
  }

  async create(input: FanInput): Promise<Fan> {
    const fan = this.build(input);
    this.fans.push(fan);
    await this.persist({ kind: 'saved', fan });
    return fan;
  }

  async update(id: string, input: FanInput): Promise<Fan> {
    const existing = this.get(id);
    const fan: Fan = {
      ...input,
      buttons: withIds(input.buttons),
      id,
      state: this.fitState(existing.state, input),
    };
    this.replace(fan);
    await this.persist({ kind: 'saved', fan, previous: existing });
    return fan;
  }

  async remove(id: string): Promise<void> {
    const fan = this.get(id);
    this.fans = this.fans.filter((f) => f.id !== id);
    await this.persist({ kind: 'removed', fan });
  }

  /** Acts on the fan: transmits what is needed and records the new state. */
  command(id: string, command: FanCommand): Promise<CommandResult> {
    return this.exclusive(async () => {
      const fan = this.get(id);
      const step = this.plan(fan, command);
      let transmitted = false;
      if (step.code) {
        // If this throws, the state is left as it was: nothing went out.
        transmitted = (await this.transmitter.send(fan.rf, step.code)).sent;
      }
      return {
        fan: await this.setState(id, step.state),
        skipped: step.code === null,
        transmitted,
      };
    });
  }

  /**
   * Records what the fan is really doing without sending anything. This is
   * the fix for a toggle light that has drifted: someone used the remote or
   * the wall switch, and the app's idea of on/off is now upside down.
   */
  syncState(id: string, sync: SyncState): Promise<Fan> {
    return this.exclusive(async () => {
      const fan = this.get(id);
      const state: Partial<FanState> = {};
      if (sync.light !== undefined) {
        if (fan.light.mode === 'none') {
          throw new BadRequestException(`${fan.name} has no light`);
        }
        state.light = sync.light;
      }
      if (sync.speed !== undefined) {
        this.assertSpeed(fan, sync.speed);
        state.speed = sync.speed;
        if (sync.speed > 0) state.lastSpeed = sync.speed;
      }
      return this.setState(id, state);
    });
  }

  /**
   * Someone pressed a button on the real remote: the fan has already acted, so
   * nothing is sent and the tracked state follows it.
   */
  pressedOnRemote(id: string, control: RemoteControl): Promise<Fan> {
    return this.exclusive(async () => {
      const fan = this.get(id);
      switch (control.kind) {
        case 'lightToggle':
          return this.setState(id, { light: !fan.state.light });
        case 'light':
          return this.setState(id, { light: control.on });
        case 'speed':
          this.assertSpeed(fan, control.speed);
          return this.setState(id, { speed: control.speed, lastSpeed: control.speed });
        case 'off':
          // A power button that toggles starts a fan that was off.
          return this.setState(id, {
            speed:
              fan.fanOffToggles && fan.state.speed === 0
                ? fan.state.lastSpeed || defaultSpeed(fan)
                : 0,
          });
        case 'button':
          return fan;
      }
    });
  }

  /** Which code to send, if any, and the state that follows from it. */
  private plan(
    fan: Fan,
    command: FanCommand,
  ): { code: string | null; state: Partial<FanState> } {
    switch (command.type) {
      case 'light':
        return this.planLight(fan, command.on);
      case 'lightToggle':
        return this.planLight(fan, !fan.state.light, true);
      case 'speed':
        return this.planSpeed(fan, command.speed);
      case 'power':
        return this.planSpeed(
          fan,
          command.on ? fan.state.lastSpeed || defaultSpeed(fan) : 0,
        );
      case 'button': {
        const button = fan.buttons.find((b) => b.id === command.id);
        if (!button) {
          throw new NotFoundException(`${fan.name} has no button "${command.id}"`);
        }
        // Nothing is known about what these do, so nothing is tracked.
        return { code: button.code, state: {} };
      }
    }
  }

  private planLight(
    fan: Fan,
    on: boolean,
    force = false,
  ): { code: string | null; state: Partial<FanState> } {
    const light = fan.light;
    switch (light.mode) {
      case 'none':
        throw new BadRequestException(`${fan.name} has no light`);
      case 'toggle':
        // The whole point: asking for "off" twice must not turn it back on.
        return {
          code: force || fan.state.light !== on ? light.toggleCode : null,
          state: { light: on },
        };
      case 'discrete':
        return {
          code: on ? light.onCode : light.offCode,
          state: { light: on },
        };
    }
  }

  private planSpeed(
    fan: Fan,
    speed: number,
  ): { code: string | null; state: Partial<FanState> } {
    this.assertSpeed(fan, speed);
    if (speed === 0) {
      // A power button that toggles would start a fan that is already off.
      const press = !fan.fanOffToggles || fan.state.speed > 0;
      return { code: press ? fan.fanOffCode : null, state: { speed: 0 } };
    }
    // Speed buttons are absolute, so they are always sent: pressing the
    // current speed again is harmless and repairs a missed transmission.
    return { code: fan.speeds[speed - 1].code, state: { speed, lastSpeed: speed } };
  }

  private assertSpeed(fan: Fan, speed: number): void {
    if (speed > fan.speeds.length) {
      throw new BadRequestException(
        `${fan.name} has ${fan.speeds.length} speeds; ${speed} is out of range`,
      );
    }
  }

  private async setState(id: string, state: Partial<FanState>): Promise<Fan> {
    const current = this.get(id);
    const fan: Fan = { ...current, state: { ...current.state, ...state } };
    this.replace(fan);
    await this.persist({ kind: 'state', fan });
    return fan;
  }

  private build(input: FanInput): Fan {
    return {
      ...input,
      buttons: withIds(input.buttons),
      id: this.newId(input.name),
      state: { light: false, speed: 0, lastSpeed: 0 },
    };
  }

  /** Keeps the tracked state valid when speeds or the light are edited away. */
  private fitState(state: FanState, input: FanInput): FanState {
    const max = input.speeds.length;
    return {
      light: input.light.mode === 'none' ? false : state.light,
      speed: Math.min(state.speed, max),
      lastSpeed: Math.min(state.lastSpeed, max),
    };
  }

  private newId(name: string): string {
    const base = slug(name) || 'fan';
    let id = base;
    for (let n = 2; this.isTaken(id); n++) id = `${base}-${n}`;
    return id;
  }

  private isTaken(id: string): boolean {
    return RESERVED_IDS.has(id) || this.fans.some((f) => f.id === id);
  }

  private replace(fan: Fan): void {
    this.fans = this.fans.map((f) => (f.id === fan.id ? fan : f));
  }

  private async persist(change: FanChange): Promise<void> {
    await this.store.save({ fans: this.fans });
    this.changeSubject.next(change);
    if (change.kind === 'removed') {
      this.events.emit('fanRemoved', { id: change.fan.id });
    } else {
      this.events.emit('fan', change.fan);
    }
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.lock.then(task);
    this.lock = result.catch(() => undefined);
    return result;
  }
}

/** The speed a fan that has never run turns on at: the middle one. */
function defaultSpeed(fan: Fan): number {
  return Math.ceil(fan.speeds.length / 2);
}

function slug(name: string): string {
  return name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

/**
 * Gives every button an id. Ids that came back from the client are kept, so
 * renaming a button does not orphan its Home Assistant entity; new buttons get
 * one from their name.
 */
function withIds(buttons: FanInput['buttons']): FanButton[] {
  const taken = new Set<string>();
  const result = buttons.map(({ id, name, code, icon }) => {
    const keep = id !== undefined && !taken.has(id);
    if (keep) taken.add(id);
    return { id: keep ? id : '', name, code, ...(icon ? { icon } : {}) };
  });
  for (const button of result) {
    if (button.id) continue;
    const base = slug(button.name) || 'button';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    button.id = id;
  }
  return result;
}
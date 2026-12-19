import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText } from '../core/api';
import type { Fan, FanInput, LightConfig, RfConfig } from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { CodeField } from '../fan/code-field';

/** The form's working copy: plain fields, numbers may be blank while typing. */
interface Draft {
  name: string;
  frequencyMhz: number | null;
  bit0Us: number | null;
  bit1Us: number | null;
  repeat: number | null;
  pauseUs: number | null;
  lightMode: LightConfig['mode'];
  toggleCode: string;
  onCode: string;
  offCode: string;
  fanOffCode: string;
  speeds: { name: string; code: string }[];
}

const MAX_SPEEDS = 10;

function blankDraft(): Draft {
  return {
    name: '',
    frequencyMhz: null,
    bit0Us: 333,
    bit1Us: 333,
    repeat: 4,
    pauseUs: 10000,
    lightMode: 'toggle',
    toggleCode: '',
    onCode: '',
    offCode: '',
    fanOffCode: '',
    speeds: [
      { name: 'Low', code: '' },
      { name: 'Medium', code: '' },
      { name: 'High', code: '' },
    ],
  };
}

function draftFrom(fan: FanInput): Draft {
  return {
    name: fan.name,
    frequencyMhz: fan.rf.frequencyHz / 1e6,
    bit0Us: fan.rf.bit0Us,
    bit1Us: fan.rf.bit1Us,
    repeat: fan.rf.repeat,
    pauseUs: fan.rf.pauseUs,
    lightMode: fan.light.mode,
    toggleCode: fan.light.mode === 'toggle' ? fan.light.toggleCode : '',
    onCode: fan.light.mode === 'discrete' ? fan.light.onCode : '',
    offCode: fan.light.mode === 'discrete' ? fan.light.offCode : '',
    fanOffCode: fan.fanOffCode,
    speeds: fan.speeds.map((s) => ({ ...s })),
  };
}

/** Add a fan, or edit one: its name, how its remote transmits, and its codes. */
@Component({
  selector: 'app-fan-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, CodeField],
  templateUrl: './fan-editor.html',
  styleUrl: './fan-editor.css',
})
export class FanEditor {
  /** From the route when editing: /fans/:id/edit */
  readonly id = input<string>();

  protected readonly store = inject(Store);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);

  protected draft: Draft = blankDraft();
  /** Editing: false until the fan has been loaded into the form. */
  protected readonly ready = signal(false);
  protected readonly missing = signal(false);
  protected readonly saving = signal(false);
  protected readonly testing = signal(false);
  protected readonly confirmingDelete = signal(false);
  protected readonly problems = signal<string[]>([]);
  protected readonly maxSpeeds = MAX_SPEEDS;

  constructor() {
    // Fill the form once the fan list has arrived. Later live updates (state
    // changes from Home Assistant) must not overwrite what is being typed.
    effect(() => {
      const fans = this.store.fans();
      const id = this.id();
      if (fans === null || untracked(this.ready)) return;
      if (id === undefined) {
        this.ready.set(true);
        return;
      }
      const fan = fans.find((f) => f.id === id);
      if (fan) {
        this.draft = draftFrom(fan);
        this.ready.set(true);
      } else {
        this.missing.set(true);
      }
    });
  }

  /** New fans can start from an existing one: same brand, same radio settings. */
  protected copyFrom(id: string): void {
    const fan = this.store.fan(id);
    if (!fan) return;
    const name = this.draft.name;
    this.draft = { ...draftFrom(fan), name };
    this.toasts.info(`Copied settings and codes from ${fan.name}. Change the codes that differ.`);
  }

  protected addSpeed(): void {
    this.draft.speeds.push({ name: '', code: '' });
  }

  protected removeSpeed(index: number): void {
    this.draft.speeds.splice(index, 1);
  }

  protected moveSpeed(index: number, by: -1 | 1): void {
    const speeds = this.draft.speeds;
    const to = index + by;
    if (to < 0 || to >= speeds.length) return;
    [speeds[index], speeds[to]] = [speeds[to], speeds[index]];
  }

  /** Sends one code over the air with the radio settings currently on screen. */
  protected async test(code: string): Promise<void> {
    const rf = this.rf();
    if (!rf) {
      this.toasts.error('Fill in the radio settings before testing a code.');
      return;
    }
    this.testing.set(true);
    try {
      const { sent } = await this.api.testTransmit(rf, code);
      this.toasts.info(
        sent ? 'Sent.' : 'Dry run is on (Settings), so nothing was transmitted.',
      );
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.testing.set(false);
    }
  }

  protected async save(): Promise<void> {
    const input = this.toInput();
    if (!input) return;
    this.saving.set(true);
    try {
      const id = this.id();
      const fan: Fan = id
        ? await this.api.updateFan(id, input)
        : await this.api.createFan(input);
      this.store.upsert(fan);
      this.toasts.info(id ? `${fan.name} saved.` : `${fan.name} added.`);
      await this.router.navigateByUrl('/');
    } catch (error) {
      this.problems.set([errorText(error)]);
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove(): Promise<void> {
    const id = this.id();
    if (!id) return;
    this.saving.set(true);
    try {
      await this.api.deleteFan(id);
      this.store.remove(id);
      this.toasts.info(`${this.draft.name} removed.`);
      await this.router.navigateByUrl('/');
    } catch (error) {
      this.problems.set([errorText(error)]);
    } finally {
      this.saving.set(false);
    }
  }

  private rf(): RfConfig | null {
    const d = this.draft;
    if (
      d.frequencyMhz === null ||
      d.bit0Us === null ||
      d.bit1Us === null ||
      d.repeat === null ||
      d.pauseUs === null
    ) {
      return null;
    }
    return {
      frequencyHz: Math.round(d.frequencyMhz * 1e6),
      bit0Us: d.bit0Us,
      bit1Us: d.bit1Us,
      repeat: d.repeat,
      pauseUs: d.pauseUs,
    };
  }

  /** The draft as the API wants it, or null after listing what is missing. */
  private toInput(): FanInput | null {
    const d = this.draft;
    const problems: string[] = [];
    const isCode = (code: string) => /^[01]+$/.test(code);
    const rf = this.rf();

    if (!d.name.trim()) problems.push('Give the fan a name.');
    if (!rf) problems.push('Fill in every radio setting.');
    if (!isCode(d.fanOffCode)) problems.push('Enter the "fan off" code (0s and 1s).');

    let light: LightConfig = { mode: 'none' };
    if (d.lightMode === 'toggle') {
      if (!isCode(d.toggleCode)) problems.push('Enter the light toggle code.');
      light = { mode: 'toggle', toggleCode: d.toggleCode };
    } else if (d.lightMode === 'discrete') {
      if (!isCode(d.onCode) || !isCode(d.offCode)) {
        problems.push('Enter both the light on and light off codes.');
      }
      light = { mode: 'discrete', onCode: d.onCode, offCode: d.offCode };
    }

    if (d.speeds.length === 0) problems.push('Add at least one speed.');
    d.speeds.forEach((speed, i) => {
      if (!speed.name.trim()) problems.push(`Name speed ${i + 1}.`);
      if (!isCode(speed.code)) {
        problems.push(`Enter the code for ${speed.name.trim() || `speed ${i + 1}`}.`);
      }
    });

    this.problems.set(problems);
    if (problems.length > 0 || !rf) return null;
    return {
      name: d.name.trim(),
      rf,
      light,
      fanOffCode: d.fanOffCode,
      speeds: d.speeds.map((s) => ({ name: s.name.trim(), code: s.code })),
    };
  }
}

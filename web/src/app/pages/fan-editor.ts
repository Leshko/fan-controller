import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, errorText } from '../core/api';
import type {
  CodeCandidate,
  Fan,
  FanInput,
  LightConfig,
  RecordResult,
  RfConfig,
} from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { CodeField, type CodeNote } from '../fan/code-field';
import { IconPicker } from '../fan/icon-picker';
import { pickCodes } from '../fan/pick-codes';
import { ReceiverStatus, frequencyText, signalText } from '../shell/receiver-status';

interface CodeRow {
  name: string;
  code: string;
}

/** The form's working copy: plain fields, numbers may be blank while typing. */
interface Draft {
  name: string;
  frequencyMhz: number | null;
  bit0Us: number | null;
  bit1Us: number | null;
  repeat: number | null;
  pauseUs: number | null;
  /** '' for the one chosen in Settings. */
  transmitter: '' | 'rpitx' | 'cc1101';
  lightMode: LightConfig['mode'];
  toggleCode: string;
  onCode: string;
  offCode: string;
  fanOffCode: string;
  fanOffToggles: boolean;
  speeds: CodeRow[];
  buttons: (CodeRow & { id?: string; icon?: string })[];
  followRemote: boolean;
}

/** The codes that have a fixed place in the form. */
type FixedCode = 'toggleCode' | 'onCode' | 'offCode' | 'fanOffCode';
/** What a recording goes into: a fixed code, or one speed or button row. */
type CodeSlot = FixedCode | CodeRow;

/** Radio settings measured from a recording that differ from the ones in the form. */
interface Measured {
  frequencyMhz?: number;
  symbolUs?: number;
  pauseUs?: number;
}

const MAX_SPEEDS = 10;
const MAX_BUTTONS = 24;

function blankDraft(): Draft {
  return {
    name: '',
    frequencyMhz: null,
    bit0Us: 333,
    bit1Us: 333,
    repeat: 4,
    pauseUs: 10000,
    transmitter: '',
    lightMode: 'toggle',
    toggleCode: '',
    onCode: '',
    offCode: '',
    fanOffCode: '',
    fanOffToggles: false,
    speeds: [
      { name: 'Low', code: '' },
      { name: 'Medium', code: '' },
      { name: 'High', code: '' },
    ],
    buttons: [],
    followRemote: false,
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
    transmitter: fan.rf.transmitter ?? '',
    lightMode: fan.light.mode,
    toggleCode: fan.light.mode === 'toggle' ? fan.light.toggleCode : '',
    onCode: fan.light.mode === 'discrete' ? fan.light.onCode : '',
    offCode: fan.light.mode === 'discrete' ? fan.light.offCode : '',
    fanOffCode: fan.fanOffCode,
    fanOffToggles: fan.fanOffToggles,
    speeds: fan.speeds.map((s) => ({ ...s })),
    buttons: fan.buttons.map((b) => ({ ...b })),
    followRemote: fan.followRemote,
  };
}

/** A code sendook is given may end in silence that a recording cannot show. */
const sameOnAir = (a: string, b: string) =>
  a.replace(/0+$/, '') === b.replace(/0+$/, '');

const apart = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b);

/** Add a fan, or edit one: its name, how its remote transmits, and its codes. */
@Component({
  selector: 'app-fan-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, CodeField, IconPicker, ReceiverStatus],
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
  protected readonly maxButtons = MAX_BUTTONS;

  /** The USB receiver, kept current by the store; null until the server has answered. */
  protected readonly receiver = this.store.receiver;
  protected readonly checkingReceiver = signal(false);
  /** The code being recorded right now. */
  protected readonly listeningTo = signal<CodeSlot | null>(null);
  protected readonly finding = signal(false);
  /** One receiver: while it listens, every other Record and Test waits. */
  protected readonly receiverBusy = computed(
    () => this.listeningTo() !== null || this.finding(),
  );
  /**
   * What the receiver is doing about this fan's remote, as last saved: null
   * when the fan does not ask to be followed (or is not saved yet).
   */
  protected readonly following = computed<{ text: string; ok: boolean } | null>(() => {
    const id = this.id();
    const fan = id ? this.store.fan(id) : undefined;
    const listening = this.store.receiver()?.listening;
    if (!fan?.followRemote || !listening) return null;
    const mhz = frequencyText(listening.frequenciesHz);
    if (listening.fanIds.includes(fan.id)) {
      const heard = listening.lastHeard;
      const last =
        heard?.fanId === fan.id
          ? ` Last heard: ${heard.what}, ${new Date(heard.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (${signalText(heard.strengthDb)}).`
          : ' Nothing heard from the remote yet.';
      const where =
        listening.frequenciesHz.length < 2
          ? `Listening near ${mhz}.`
          : listening.priorityFanIds.includes(fan.id)
            ? `Taking turns between ${mhz}, mostly on this fan’s frequency.`
            : listening.priorityFanIds.length > 0
              ? `Taking turns between ${mhz}, mostly on another fan’s frequency, so a quick press here is usually missed.`
              : `Taking turns between ${mhz}, so a quick press can be missed.`;
      return { text: where + last, ok: true };
    }
    if (listening.outOfRangeFanIds.includes(fan.id)) {
      const others = listening.fanIds
        .map((other) => this.store.fan(other)?.name ?? other)
        .join(', ');
      return {
        text: `Not listening for this fan. The receiver is following ${others} near ${mhz}. To have it take turns between the frequencies, switch that on under Settings → USB receiver.`,
        ok: false,
      };
    }
    return {
      text: `Not listening: ${listening.problem ?? 'the receiver is busy at the moment.'}`,
      ok: false,
    };
  });
  protected readonly notes = signal(new Map<CodeSlot, CodeNote>());
  protected readonly measured = signal<Measured | null>(null);
  /** Everything heard so far, per code, so the buttons can be told apart. */
  private readonly heard = new Map<CodeSlot, CodeCandidate[]>();
  /** The code a recording put in each slot, to tell it from one typed since. */
  private readonly filled = new Map<CodeSlot, string>();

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
    // The buttons are new ones on a new fan, so they get ids of their own.
    this.draft = {
      ...draftFrom(fan),
      name,
      buttons: fan.buttons.map(({ name, code, icon }) => ({ name, code, icon })),
    };
    this.forgetRecordings();
    this.toasts.info(`Copied settings and codes from ${fan.name}. Change the codes that differ.`);
  }

  protected addSpeed(): void {
    this.draft.speeds.push({ name: '', code: '' });
  }

  protected removeSpeed(index: number): void {
    this.forget(this.draft.speeds.splice(index, 1)[0]);
  }

  protected moveSpeed(index: number, by: -1 | 1): void {
    const speeds = this.draft.speeds;
    const to = index + by;
    if (to < 0 || to >= speeds.length) return;
    [speeds[index], speeds[to]] = [speeds[to], speeds[index]];
  }

  protected addButton(): void {
    this.draft.buttons.push({ name: '', code: '' });
  }

  protected removeButton(index: number): void {
    this.forget(this.draft.buttons.splice(index, 1)[0]);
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

  // ---- Recording from the remote -----------------------------------------

  protected async checkReceiver(): Promise<void> {
    this.checkingReceiver.set(true);
    try {
      this.receiver.set(await this.api.captureStatus());
    } catch (error) {
      this.receiver.set({
        ready: false,
        receiver: null,
        device: null,
        message: errorText(error),
        listening: this.receiver()?.listening ?? null,
      });
    } finally {
      this.checkingReceiver.set(false);
    }
  }

  /** Listens while the button is held on the remote and fills in its code. */
  protected async record(slot: CodeSlot): Promise<void> {
    if (this.receiverBusy()) return;
    const frequencyMhz = this.draft.frequencyMhz;
    if (frequencyMhz === null) {
      this.toasts.error(
        'Enter the frequency the remote uses first, or use Find frequency.',
      );
      return;
    }
    const firstCode = this.allCodes().every((code) => code === '');
    this.listeningTo.set(slot);
    try {
      const result = await this.api.record(Math.round(frequencyMhz * 1e6));
      if (!result.heard) {
        this.note(slot, {
          text:
            'Nothing heard. Hold the button down the whole time, within a metre of the receiver. If no button is ever heard, the frequency is probably wrong.',
          warn: true,
          recording: result.recording,
        });
        return;
      }
      this.heard.set(slot, result.candidates);
      this.fillFromRecordings(slot, result.recording);
      this.compareRadio(result, firstCode);
    } catch (error) {
      this.toasts.error(errorText(error));
      // The receiver may have been unplugged.
      void this.checkReceiver();
    } finally {
      this.listeningTo.set(null);
    }
  }

  /** Works out where the remote transmits while one of its buttons is held. */
  protected async findFrequency(): Promise<void> {
    if (this.receiverBusy()) return;
    this.finding.set(true);
    try {
      const result = await this.api.findFrequency();
      if (result.found && result.frequencyHz !== null) {
        this.draft.frequencyMhz = result.frequencyHz / 1e6;
        this.toasts.info(`The remote transmits at ${this.draft.frequencyMhz} MHz.`);
      } else {
        const bands = result.tried
          .map((band) => Math.round(band.frequencyHz / 1e6))
          .join(', ');
        this.toasts.error(
          `No remote heard around ${bands} MHz. Keep a button held down for the whole search.`,
        );
      }
    } catch (error) {
      this.toasts.error(errorText(error));
      void this.checkReceiver();
    } finally {
      this.finding.set(false);
    }
  }

  protected useMeasured(): void {
    const measured = this.measured();
    if (!measured) return;
    this.applyMeasured(measured);
    this.measured.set(null);
  }

  protected describe(measured: Measured): string {
    const parts: string[] = [];
    if (measured.frequencyMhz !== undefined) parts.push(`${measured.frequencyMhz} MHz`);
    if (measured.symbolUs !== undefined) parts.push(`${measured.symbolUs} µs per symbol`);
    if (measured.pauseUs !== undefined) parts.push(`a ${measured.pauseUs} µs pause`);
    return parts.join(', ');
  }

  private fillFromRecordings(recorded: CodeSlot, recording: string | null): void {
    for (const [slot, candidate] of pickCodes(this.heard)) {
      const before = this.codeOf(slot);
      if (slot === recorded) {
        // A code that already matches is left exactly as it was written.
        const same = before !== '' && sameOnAir(before, candidate.code);
        if (!same) this.setCode(slot, candidate.code);
        this.filled.set(slot, this.codeOf(slot));
        this.note(slot, describeRecording(candidate.seen, before, same, recording));
      } else if (before === this.filled.get(slot) && before !== candidate.code) {
        // A later recording showed that what was put here is a frame every
        // button sends; this slot's own code is the next one that was heard.
        this.setCode(slot, candidate.code);
        this.filled.set(slot, candidate.code);
        this.note(slot, {
          text: 'Corrected: the first code turned out to be one that every button sends.',
          warn: false,
        });
      }
    }
  }

  /** Radio settings measured from the recording, against the ones in the form. */
  private compareRadio(result: RecordResult, firstCode: boolean): void {
    const d = this.draft;
    const measured: Measured = {};
    // With codes already in the form, small differences are left alone: the
    // fan's receiver tolerates them and the settings may have been tuned by
    // hand. For the first code the remote's own timing is simply taken.
    const slack = firstCode ? 0 : 1;
    // A receiver's tuning is only good to a few tens of kHz, so a frequency
    // that was typed in is trusted over one that was measured nearby.
    if (
      result.frequencyHz !== null &&
      (d.frequencyMhz === null || Math.abs(result.frequencyHz / 1e6 - d.frequencyMhz) > 0.03)
    ) {
      measured.frequencyMhz = result.frequencyHz / 1e6;
    }
    if (
      result.symbolUs !== null &&
      (d.bit0Us === null ||
        d.bit1Us === null ||
        apart(result.symbolUs, d.bit0Us) > 0.06 * slack ||
        apart(result.symbolUs, d.bit1Us) > 0.06 * slack)
    ) {
      measured.symbolUs = result.symbolUs;
    }
    if (
      result.pauseUs !== null &&
      (d.pauseUs === null || apart(result.pauseUs, d.pauseUs) > 0.3 * slack)
    ) {
      measured.pauseUs = result.pauseUs;
    }

    if (Object.keys(measured).length === 0) {
      this.measured.set(null);
    } else if (firstCode) {
      // Nothing else depends on the settings yet, so take them from the remote.
      this.applyMeasured(measured);
      this.measured.set(null);
      this.toasts.info(`Radio settings taken from the remote: ${this.describe(measured)}.`);
    } else {
      this.measured.set(measured);
    }
  }

  private applyMeasured(measured: Measured): void {
    const d = this.draft;
    if (measured.frequencyMhz !== undefined) d.frequencyMhz = measured.frequencyMhz;
    if (measured.symbolUs !== undefined) d.bit0Us = d.bit1Us = measured.symbolUs;
    if (measured.pauseUs !== undefined) d.pauseUs = measured.pauseUs;
  }

  private codeOf(slot: CodeSlot): string {
    return typeof slot === 'string' ? this.draft[slot] : slot.code;
  }

  private setCode(slot: CodeSlot, code: string): void {
    if (typeof slot === 'string') this.draft[slot] = code;
    else slot.code = code;
  }

  private allCodes(): string[] {
    const d = this.draft;
    return [
      d.toggleCode,
      d.onCode,
      d.offCode,
      d.fanOffCode,
      ...d.speeds.map((s) => s.code),
      ...d.buttons.map((b) => b.code),
    ];
  }

  private note(slot: CodeSlot, note: CodeNote): void {
    this.notes.update((notes) => new Map(notes).set(slot, note));
  }

  private forget(slot: CodeSlot | undefined): void {
    if (slot === undefined) return;
    this.heard.delete(slot);
    this.filled.delete(slot);
    this.notes.update((notes) => {
      const next = new Map(notes);
      next.delete(slot);
      return next;
    });
  }

  private forgetRecordings(): void {
    this.heard.clear();
    this.filled.clear();
    this.notes.set(new Map());
    this.measured.set(null);
  }

  // ---- Saving -------------------------------------------------------------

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
      ...(d.transmitter ? { transmitter: d.transmitter } : {}),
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

    d.buttons.forEach((button, i) => {
      if (!button.name.trim()) problems.push(`Name button ${i + 1}, or remove it.`);
      if (!isCode(button.code)) {
        problems.push(`Enter the code for ${button.name.trim() || `button ${i + 1}`}.`);
      }
    });

    this.problems.set(problems);
    if (problems.length > 0 || !rf) return null;
    return {
      name: d.name.trim(),
      rf,
      light,
      fanOffCode: d.fanOffCode,
      fanOffToggles: d.fanOffToggles,
      speeds: d.speeds.map((s) => ({ name: s.name.trim(), code: s.code })),
      buttons: d.buttons.map((b) => ({
        ...(b.id ? { id: b.id } : {}),
        name: b.name.trim(),
        code: b.code,
        ...(b.icon ? { icon: b.icon } : {}),
      })),
      followRemote: d.followRemote,
    };
  }
}

function describeRecording(
  seen: number,
  before: string,
  same: boolean,
  recording: string | null,
): CodeNote {
  const times = seen === 1 ? 'once' : seen === 2 ? 'twice' : `${seen} times`;
  if (same) {
    return { text: `Matches the code that was here. Heard ${times}.`, warn: false };
  }
  if (before !== '') {
    return {
      text: `Heard ${times}, and it differs from the code that was here. If the same button gives a new code on every press, the remote uses rolling codes and cannot be replayed.`,
      warn: true,
      recording,
    };
  }
  if (seen < 3) {
    return {
      text: `Recorded, but only heard ${times}. Record it again: a match means it is right.`,
      warn: true,
      recording,
    };
  }
  return { text: `Recorded. Heard ${times}.`, warn: false };
}

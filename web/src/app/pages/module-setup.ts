import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, errorText } from '../core/api';
import {
  MODULE_POWERS,
  moduleCovers,
  type Fan,
  type ModuleState,
  type Settings,
} from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';

interface Pin {
  number: number;
  /** The label on the module this pin goes to. */
  to?: string;
  /** 5 V: would destroy the module. */
  danger?: boolean;
}

/** `number` is the usual numbering of boards that print 1 to 8 instead of names. */
const WIRES = [
  { module: 'VCC', number: 2, pin: 17, what: '3.3 V power' },
  { module: 'GND', number: 1, pin: 20, what: 'Ground' },
  { module: 'MOSI', also: 'or SI', number: 6, pin: 19, what: 'GPIO10' },
  { module: 'MISO', also: 'or SO, GDO1', number: 7, pin: 21, what: 'GPIO9' },
  { module: 'SCK', also: 'or SCLK', number: 5, pin: 23, what: 'GPIO11' },
  { module: 'CSN', also: 'or CS', number: 4, pin: 24, what: 'GPIO8' },
];

/** The top 13 rows of the Pi's header, odd pins on the left. */
const HEADER: Pin[][] = Array.from({ length: 13 }, (_, row) =>
  [row * 2 + 1, row * 2 + 2].map((number) => ({
    number,
    to: WIRES.find((w) => w.pin === number)?.module,
    danger: number === 2 || number === 4,
  })),
);

/** Files of the `public/case` folder. */
const CASE_FILES = [
  {
    title: 'For either case',
    files: [
      { file: '1-fit-test.stl', name: 'Fit test', what: 'Small. Print it first, to try your module' },
      { file: '4-module-clamp.stl', name: 'Module clamp', what: 'Spare. The fit test includes one' },
      { file: 'fan-pi-case.scad', name: 'Design', what: 'For OpenSCAD, to change any size' },
    ],
  },
  {
    title: 'Desktop case',
    files: [
      { file: '2-base.stl', name: 'Base', what: 'Holds the Pi' },
      { file: '3-lid.stl', name: 'Lid', what: 'Holds the module' },
    ],
  },
  {
    title: '10 inch rack case, 1U',
    files: [
      { file: 'rack-1-base.stl', name: 'Rack base', what: 'Holds the Pi' },
      { file: 'rack-2-lid.stl', name: 'Rack lid', what: 'Holds the module' },
      { file: 'rack-3-faceplate.stl', name: 'Rack faceplate', what: 'Turned to fit a 220 mm bed' },
    ],
  },
];

/** How long the app may take to come back after restarting itself. */
const RESTART_TIMEOUT_MS = 90_000;

/** Walks through fitting a CC1101 module: wires, SPI, finding it, trying the fans. */
@Component({
  selector: 'app-module-setup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink],
  templateUrl: './module-setup.html',
  styleUrl: './module-setup.css',
})
export class ModuleSetupPage {
  protected readonly store = inject(Store);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);

  protected readonly wires = WIRES;
  protected readonly caseGroups = CASE_FILES;
  protected readonly header = HEADER;
  protected readonly powers = MODULE_POWERS;

  protected readonly state = signal<ModuleState | null>(null);
  protected readonly rf = signal<Settings['rf'] | null>(null);
  protected readonly loadError = signal<string | null>(null);
  /** What is being done right now; one thing at a time. */
  protected readonly busy = signal<'spi' | 'check' | 'save' | 'fan' | null>(null);
  protected readonly restarting = signal(false);
  protected readonly spiError = signal<string | null>(null);
  protected readonly check = signal<{ ok: boolean; text: string } | null>(null);

  /** The fan that was just sent something, as it was before. */
  protected readonly asking = signal<Fan | null>(null);
  protected readonly results = signal<Record<string, boolean>>({});

  protected readonly inUse = computed(() => this.rf()?.transmitter === 'cc1101');
  protected readonly strongest = computed(
    () => this.rf()?.cc1101PowerDbm === MODULE_POWERS[MODULE_POWERS.length - 1].dbm,
  );
  protected readonly fans = computed(() =>
    (this.store.fans() ?? []).map((fan) => ({
      fan,
      covered: moduleCovers(fan.rf.frequencyHz),
      // Set in its own settings to send through the Pi's pin, never the module
      onPin: fan.rf.transmitter === 'rpitx',
      mhz: fan.rf.frequencyHz / 1e6,
      button: fan.light.mode === 'none' ? `Try ${fan.speeds[0].name}` : 'Try the light',
    })),
  );
  protected readonly allRespond = computed(() => {
    const reachable = this.fans().filter((f) => f.covered && !f.onPin);
    return reachable.length > 0 && reachable.every((f) => this.results()[f.fan.id]);
  });

  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [module, settings] = await Promise.all([
        this.api.moduleStatus(),
        this.api.getSettings(),
      ]);
      this.state.set(module.state);
      this.rf.set(settings.rf);
    } catch (error) {
      this.loadError.set(errorText(error));
    }
  }

  protected async enableSpi(): Promise<void> {
    this.busy.set('spi');
    this.spiError.set(null);
    try {
      const result = await this.api.enableModule();
      this.state.set(result.state);
      if (result.restarting) await this.waitForRestart();
    } catch (error) {
      this.spiError.set(errorText(error));
    } finally {
      this.restarting.set(false);
      this.busy.set(null);
    }
  }

  /** The app restarts itself to get its new permission: ask until it has it. */
  private async waitForRestart(): Promise<void> {
    this.restarting.set(true);
    const deadline = Date.now() + RESTART_TIMEOUT_MS;
    while (!this.destroyed && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        const { state } = await this.api.moduleStatus();
        this.state.set(state);
        if (state === 'ready') return;
      } catch {
        // Not back yet.
      }
    }
    if (!this.destroyed) {
      this.spiError.set(
        'The controller did not come back as expected. Unplug the Pi, plug it back in, and reload this page.',
      );
    }
  }

  protected async checkModule(): Promise<void> {
    this.busy.set('check');
    this.check.set(null);
    try {
      this.check.set({ ok: true, text: (await this.api.checkModule()).message });
    } catch (error) {
      this.check.set({ ok: false, text: errorText(error) });
    } finally {
      this.busy.set(null);
    }
  }

  protected async save(change: Partial<Settings['rf']>): Promise<void> {
    this.busy.set('save');
    const before = this.rf()!;
    this.rf.set({ ...before, ...change });
    try {
      this.rf.set((await this.api.saveSettings({ rf: change })).rf);
      // What was tried before was tried with other settings.
      this.results.set({});
      this.asking.set(null);
    } catch (error) {
      this.rf.set(before);
      this.toasts.error(errorText(error));
    } finally {
      this.busy.set(null);
    }
  }

  protected async tryFan(fan: Fan): Promise<void> {
    this.busy.set('fan');
    this.asking.set(null);
    try {
      const result = await this.api.command(
        fan.id,
        fan.light.mode === 'none' ? { type: 'speed', speed: 1 } : { type: 'lightToggle' },
      );
      this.store.upsert(result.fan);
      this.asking.set(fan);
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.busy.set(null);
    }
  }

  protected async answer(responded: boolean): Promise<void> {
    const before = this.asking();
    if (!before) return;
    this.busy.set('fan');
    try {
      if (!responded) {
        // It never got there: put back what the app believes about the fan.
        const { light, speed } = before.state;
        this.store.upsert(
          await this.api.syncState(
            before.id,
            before.light.mode === 'none' ? { speed } : { light },
          ),
        );
      }
      this.results.update((all) => ({ ...all, [before.id]: responded }));
      this.asking.set(null);
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.busy.set(null);
    }
  }
}

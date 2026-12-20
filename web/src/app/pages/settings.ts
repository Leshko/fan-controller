import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, errorText } from '../core/api';
import { MODULE_POWERS, type Settings, type SettingsPatch } from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { ReceiverStatus, frequencyText, signalText } from '../shell/receiver-status';

const STEP_TEXT: Record<string, string> = {
  checking: 'Checking for a new version…',
  downloading: 'Downloading the update…',
  installing: 'Installing…',
  restarting: 'Restarting into the new version. This page reloads by itself.',
};

/** Home Assistant connection, the radio, and software updates. */
@Component({
  selector: 'app-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, DatePipe, ReceiverStatus],
  templateUrl: './settings.html',
  styleUrl: './settings.css',
})
export class SettingsPage {
  protected readonly store = inject(Store);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);

  /** The form's working copy; null until loaded. */
  protected settings: Settings | null = null;
  protected readonly loaded = signal(false);
  protected readonly loadError = signal<string | null>(null);
  /** The password is write-only: blank means "leave as it is". */
  protected mqttPassword = '';
  protected readonly modulePowers = MODULE_POWERS;
  protected readonly saving = signal<string | null>(null);

  protected readonly updateBusy = computed(
    () => (this.store.update()?.step ?? 'idle') !== 'idle',
  );
  protected readonly stepText = computed(
    () => STEP_TEXT[this.store.update()?.step ?? 'idle'] ?? null,
  );

  /** What the receiver is doing about the fans that follow their remotes. */
  protected readonly following = computed(() => {
    const listening = this.store.receiver()?.listening;
    if (!listening) return null;
    const names = (ids: string[]) =>
      ids.map((id) => this.store.fan(id)?.name ?? id).join(', ');
    const heard = listening.lastHeard;
    return {
      active: listening.active,
      frequency: frequencyText(listening.frequenciesHz),
      takingTurns: listening.frequenciesHz.length > 1,
      priority: names(listening.priorityFanIds),
      fans: names(listening.fanIds),
      outOfRange: names(listening.outOfRangeFanIds),
      problem: listening.problem,
      lastHeard: heard
        ? {
            what: `${names([heard.fanId])}: ${heard.what}`,
            at: heard.at,
            signal: signalText(heard.strengthDb),
          }
        : null,
    };
  });

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.settings = await this.api.getSettings();
      this.loaded.set(true);
    } catch (error) {
      this.loadError.set(errorText(error));
    }
  }

  protected saveMqtt(): Promise<void> {
    const { hasPassword: _, ...mqtt } = this.settings!.mqtt;
    return this.save('mqtt', {
      mqtt: {
        ...mqtt,
        ...(this.mqttPassword ? { password: this.mqttPassword } : {}),
      },
      publicUrl: this.settings!.publicUrl,
    });
  }

  protected clearMqttPassword(): Promise<void> {
    return this.save('mqtt', { mqtt: { password: '' } });
  }

  protected saveRadio(): Promise<void> {
    return this.save('rf', { rf: this.settings!.rf });
  }

  /** The one update setting is a tick box, so it is saved as it is ticked. */
  protected async setAutoUpdate(autoUpdate: boolean): Promise<void> {
    const settings = this.settings!;
    settings.update.autoUpdate = autoUpdate;
    this.saving.set('update');
    try {
      // Only this section is taken back, so what is being typed in the
      // other sections stays.
      settings.update = (await this.api.saveSettings({ update: { autoUpdate } })).update;
      this.toasts.info(
        autoUpdate
          ? 'Updates will install by themselves.'
          : 'Updates will wait for you to install them.',
      );
    } catch (error) {
      settings.update.autoUpdate = !autoUpdate;
      this.toasts.error(errorText(error));
    } finally {
      this.saving.set(null);
    }
  }

  /** The receiver's two settings are saved as they are changed, like the tick box above. */
  protected async setReceiver(change: Partial<Settings['receiver']>): Promise<void> {
    const settings = this.settings!;
    const before = settings.receiver;
    settings.receiver = { ...before, ...change };
    this.saving.set('receiver');
    try {
      settings.receiver = (await this.api.saveSettings({ receiver: change })).receiver;
      this.toasts.info('Saved. The receiver picks it up within a few seconds.');
    } catch (error) {
      settings.receiver = before;
      this.toasts.error(errorText(error));
    } finally {
      this.saving.set(null);
    }
  }

  protected async check(): Promise<void> {
    try {
      const status = await this.api.checkForUpdate();
      this.store.update.set(status);
      if (!status.error && !status.updateAvailable) {
        this.toasts.info('You are on the newest version.');
      }
    } catch (error) {
      this.toasts.error(errorText(error));
    }
  }

  protected async install(): Promise<void> {
    try {
      this.store.update.set(await this.api.installUpdate());
    } catch (error) {
      this.toasts.error(errorText(error));
    }
  }

  private async save(section: string, patch: SettingsPatch): Promise<void> {
    this.saving.set(section);
    try {
      this.settings = await this.api.saveSettings(patch);
      this.mqttPassword = '';
      this.toasts.info('Saved.');
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.saving.set(null);
    }
  }
}

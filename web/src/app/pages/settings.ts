import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, errorText } from '../core/api';
import type { Settings, SettingsPatch } from '../core/models';
import { Store } from '../core/store';
import { Toasts } from '../core/toasts';
import { ReceiverStatus } from '../shell/receiver-status';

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
  imports: [FormsModule, DatePipe, ReceiverStatus],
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
  /** Secrets are write-only: blank means "leave as it is". */
  protected mqttPassword = '';
  protected githubToken = '';
  protected readonly saving = signal<string | null>(null);

  protected readonly updateBusy = computed(
    () => (this.store.update()?.step ?? 'idle') !== 'idle',
  );
  protected readonly stepText = computed(
    () => STEP_TEXT[this.store.update()?.step ?? 'idle'] ?? null,
  );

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

  protected saveUpdates(): Promise<void> {
    const { hasToken: _, ...update } = this.settings!.update;
    return this.save('update', {
      update: {
        ...update,
        ...(this.githubToken ? { token: this.githubToken } : {}),
      },
    });
  }

  protected clearToken(): Promise<void> {
    return this.save('update', { update: { token: '' } });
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
      this.githubToken = '';
      this.toasts.info('Saved.');
    } catch (error) {
      this.toasts.error(errorText(error));
    } finally {
      this.saving.set(null);
    }
  }
}

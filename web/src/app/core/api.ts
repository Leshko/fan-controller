import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  CaptureStatus,
  CommandResult,
  Fan,
  FanCommand,
  FanInput,
  FanState,
  FrequencyResult,
  ModuleState,
  PowerAction,
  MqttStatus,
  RecordResult,
  RemoteLogEntry,
  RfConfig,
  Settings,
  SettingsPatch,
  SystemStats,
  UpdateStatus,
} from './models';

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  listFans(): Promise<Fan[]> {
    return firstValueFrom(this.http.get<Fan[]>('api/fans'));
  }

  createFan(input: FanInput): Promise<Fan> {
    return firstValueFrom(this.http.post<Fan>('api/fans', input));
  }

  updateFan(id: string, input: FanInput): Promise<Fan> {
    return firstValueFrom(this.http.put<Fan>(`api/fans/${id}`, input));
  }

  deleteFan(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`api/fans/${id}`));
  }

  command(id: string, command: FanCommand): Promise<CommandResult> {
    return firstValueFrom(this.http.post<CommandResult>(`api/fans/${id}/command`, command));
  }

  /** Corrects the tracked state; nothing is transmitted. */
  syncState(id: string, state: Partial<Pick<FanState, 'light' | 'speed'>>): Promise<Fan> {
    return firstValueFrom(this.http.put<Fan>(`api/fans/${id}/state`, state));
  }

  testTransmit(rf: RfConfig, code: string): Promise<{ sent: boolean }> {
    return firstValueFrom(this.http.post<{ sent: boolean }>('api/rf/test', { rf, code }));
  }

  moduleStatus(): Promise<{ state: ModuleState }> {
    return firstValueFrom(this.http.get<{ state: ModuleState }>('api/rf/module'));
  }

  /** Turns SPI on. The controller may restart itself right after. */
  enableModule(): Promise<{ state: ModuleState; restarting: boolean }> {
    return firstValueFrom(
      this.http.post<{ state: ModuleState; restarting: boolean }>('api/rf/module/enable', {}),
    );
  }

  /** Whether a CC1101 module answers; nothing is transmitted. */
  checkModule(): Promise<{ message: string }> {
    return firstValueFrom(this.http.post<{ message: string }>('api/rf/module/check', {}));
  }

  captureStatus(): Promise<CaptureStatus> {
    return firstValueFrom(this.http.get<CaptureStatus>('api/capture'));
  }

  /** Listens for a few seconds near `frequencyHz` and reads the code that was sent. */
  record(frequencyHz: number): Promise<RecordResult> {
    return firstValueFrom(this.http.post<RecordResult>('api/capture/record', { frequencyHz }));
  }

  /** Tries the common bands in turn while a remote button is held down. */
  findFrequency(): Promise<FrequencyResult> {
    return firstValueFrom(this.http.post<FrequencyResult>('api/capture/find-frequency', {}));
  }

  /** What the receiver heard while listening for remotes, newest first (48 hours at most). */
  remoteLog(since?: number): Promise<RemoteLogEntry[]> {
    const query = since === undefined ? '' : `?since=${Math.floor(since)}`;
    return firstValueFrom(this.http.get<RemoteLogEntry[]>(`api/capture/log${query}`));
  }

  clearRemoteLog(): Promise<void> {
    return firstValueFrom(this.http.delete<void>('api/capture/log'));
  }

  getSettings(): Promise<Settings> {
    return firstValueFrom(this.http.get<Settings>('api/settings'));
  }

  saveSettings(patch: SettingsPatch): Promise<Settings> {
    return firstValueFrom(this.http.patch<Settings>('api/settings', patch));
  }

  mqttStatus(): Promise<MqttStatus> {
    return firstValueFrom(this.http.get<MqttStatus>('api/mqtt/status'));
  }

  updateStatus(): Promise<UpdateStatus> {
    return firstValueFrom(this.http.get<UpdateStatus>('api/update'));
  }

  checkForUpdate(): Promise<UpdateStatus> {
    return firstValueFrom(this.http.post<UpdateStatus>('api/update/check', {}));
  }

  installUpdate(): Promise<UpdateStatus> {
    return firstValueFrom(this.http.post<UpdateStatus>('api/update/install', {}));
  }

  systemStats(): Promise<SystemStats> {
    return firstValueFrom(this.http.get<SystemStats>('api/system'));
  }

  /** Shuts the Pi down or reboots it a moment after answering. */
  power(action: PowerAction): Promise<{ action: PowerAction }> {
    return firstValueFrom(
      this.http.post<{ action: PowerAction }>(`api/system/${action}`, { confirm: true }),
    );
  }
}

/** The server's explanation of a failed request, in words fit to show. */
export function errorText(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return 'Cannot reach the fan controller.';
    const message = (error.error as { message?: string | string[] } | null)?.message;
    if (Array.isArray(message)) return message.join('. ');
    if (message) return message;
    return `The fan controller answered ${error.status}.`;
  }
  return error instanceof Error ? error.message : String(error);
}

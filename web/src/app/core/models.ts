/** These mirror the server's API types (server/src/**\/*.schemas.ts). */

export interface RfConfig {
  frequencyHz: number;
  bit0Us: number;
  bit1Us: number;
  repeat: number;
  pauseUs: number;
}

export type LightConfig =
  | { mode: 'none' }
  | { mode: 'toggle'; toggleCode: string }
  | { mode: 'discrete'; onCode: string; offCode: string };

export interface FanSpeed {
  name: string;
  code: string;
}

export interface FanInput {
  name: string;
  rf: RfConfig;
  light: LightConfig;
  fanOffCode: string;
  /** Slowest first. */
  speeds: FanSpeed[];
}

export interface FanState {
  light: boolean;
  /** 0 is off; 1..n indexes speeds. */
  speed: number;
  lastSpeed: number;
}

export interface Fan extends FanInput {
  id: string;
  state: FanState;
}

export type FanCommand =
  | { type: 'light'; on: boolean }
  | { type: 'lightToggle' }
  | { type: 'speed'; speed: number }
  | { type: 'power'; on: boolean };

export interface CommandResult {
  fan: Fan;
  skipped: boolean;
  transmitted: boolean;
}

export interface Settings {
  mqtt: {
    enabled: boolean;
    url: string;
    username: string;
    hasPassword: boolean;
    baseTopic: string;
    discoveryPrefix: string;
  };
  rf: { sendookPath: string; useSudo: boolean; dryRun: boolean };
  update: { repo: string; hasToken: boolean; autoUpdate: boolean };
  publicUrl: string;
}

/** Secrets are write-only: leave them out to keep the stored value. */
export interface SettingsPatch {
  mqtt?: Partial<Omit<Settings['mqtt'], 'hasPassword'>> & { password?: string };
  rf?: Partial<Settings['rf']>;
  update?: Partial<Omit<Settings['update'], 'hasToken'>> & { token?: string };
  publicUrl?: string;
}

export interface MqttStatus {
  enabled: boolean;
  connected: boolean;
  error: string | null;
}

export interface UpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseNotes: string | null;
  releaseUrl: string | null;
  canInstall: boolean;
  step: 'idle' | 'checking' | 'downloading' | 'installing' | 'restarting';
  lastChecked: string | null;
  error: string | null;
  rolledBackFrom: string | null;
}

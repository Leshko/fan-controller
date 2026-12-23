/** These mirror the server's API types (server/src/**\/*.schemas.ts). */

export interface RfConfig {
  frequencyHz: number;
  bit0Us: number;
  bit1Us: number;
  repeat: number;
  pauseUs: number;
  /** Absent: the transmitter chosen in Settings. */
  transmitter?: 'rpitx' | 'cc1101';
}

export type LightConfig =
  | { mode: 'none' }
  | { mode: 'toggle'; toggleCode: string }
  | { mode: 'discrete'; onCode: string; offCode: string };

export interface FanSpeed {
  name: string;
  code: string;
}

/** Any other button on the remote: pressing it sends its code, nothing is tracked. */
export interface FanButton {
  /** Assigned by the server; absent on a button that has not been saved yet. */
  id?: string;
  name: string;
  code: string;
  /** A key from BUTTON_ICONS (fan/button-icons.ts). */
  icon?: string;
}

export interface FanInput {
  name: string;
  rf: RfConfig;
  light: LightConfig;
  fanOffCode: string;
  /** The off button is a power button that also turns the fan back on. */
  fanOffToggles: boolean;
  /** Slowest first. */
  speeds: FanSpeed[];
  buttons: FanButton[];
  /** Listen for the real remote with the USB receiver and follow what it does. */
  followRemote: boolean;
}

export interface FanState {
  light: boolean;
  /** 0 is off; 1..n indexes speeds. */
  speed: number;
  lastSpeed: number;
}

export interface Fan extends FanInput {
  id: string;
  buttons: Required<FanButton>[];
  state: FanState;
}

export type FanCommand =
  | { type: 'light'; on: boolean }
  | { type: 'lightToggle' }
  | { type: 'speed'; speed: number }
  | { type: 'power'; on: boolean }
  | { type: 'button'; id: string };

/** Whether a USB radio receiver is plugged into the Pi and usable. */
export interface CaptureStatus {
  ready: boolean;
  receiver: 'rtl-sdr' | 'hackrf' | 'file' | null;
  /** What the receiver calls itself over USB, when it says. */
  device: string | null;
  message: string;
  /** Following the real remotes; null when no fan asks for it. */
  listening: ListeningStatus | null;
}

export interface ListeningStatus {
  active: boolean;
  /**
   * Where the receiver listens: one frequency, or several that it takes turns
   * on. Empty while it is not listening.
   */
  frequenciesHz: number[];
  /** The fans whose remotes it can hear there. */
  fanIds: string[];
  /** Fans that ask for it but transmit too far from where it listens. */
  outOfRangeFanIds: string[];
  /** When taking turns with a priority fan: the fans on its frequency. */
  priorityFanIds: string[];
  /** Why it is not listening although a fan asks for it. */
  problem: string | null;
  /** `strengthDb` is how far the press stood above the background noise. */
  lastHeard: { fanId: string; what: string; at: string; strengthDb: number } | null;
}

/** Something the receiver heard while listening for remotes: one press. */
export interface RemoteLogEntry {
  at: string;
  /** Later than `at` while a button was held. */
  until: string;
  code: string;
  seen: number;
  strengthDb: number;
  symbolUs: number | null;
  frequencyHz: number;
  /** null for a code no fan knows. */
  match: { fanId: string; fanName: string; what: string } | null;
  /** The app's own transmission, heard back. */
  own: boolean;
}

export interface CodeCandidate {
  code: string;
  /** How many times this exact code was heard in the recording. */
  seen: number;
}

export interface RecordResult {
  heard: boolean;
  strengthDb: number;
  frequencyHz: number | null;
  symbolUs: number | null;
  pauseUs: number | null;
  /** Most heard first. */
  candidates: CodeCandidate[];
  /** Name of the kept recording, for downloading it. */
  recording: string | null;
}

export interface FrequencyResult {
  found: boolean;
  frequencyHz: number | null;
  tried: { frequencyHz: number; strengthDb: number; heard: boolean }[];
}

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
  rf: {
    /** The Pi's own pin through rpitx, or a CC1101 radio module. */
    transmitter: 'rpitx' | 'cc1101';
    cc1101PowerDbm: number;
    sendookPath: string;
    useSudo: boolean;
    dryRun: boolean;
  };
  update: { autoUpdate: boolean };
  receiver: {
    /** How much the receiver amplifies while it listens for remotes. */
    listenGain: 'normal' | 'high' | 'max';
    /** Listen to each band in turn when the fans are on more than one. */
    hopBands: boolean;
    /** The fan whose frequency is listened to first and longest; null for none. */
    priorityFanId: string | null;
  };
  publicUrl: string;
}

/** Secrets are write-only: leave them out to keep the stored value. */
export interface SettingsPatch {
  mqtt?: Partial<Omit<Settings['mqtt'], 'hasPassword'>> & { password?: string };
  rf?: Partial<Settings['rf']>;
  update?: Partial<Settings['update']>;
  receiver?: Partial<Settings['receiver']>;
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

/** What a CC1101 can be set to, weakest first. */
export const MODULE_POWERS = [
  { dbm: -30, label: 'Lowest (-30 dBm)' },
  { dbm: -20, label: 'Very low (-20 dBm)' },
  { dbm: -15, label: 'Low (-15 dBm)' },
  { dbm: -10, label: 'Medium (-10 dBm)' },
  { dbm: 0, label: 'High (0 dBm)' },
  { dbm: 5, label: 'Higher (5 dBm)' },
  { dbm: 7, label: 'Very high (7 dBm)' },
  { dbm: 10, label: 'Highest (10 dBm)' },
];

/** Where a CC1101 can transmit, in MHz. */
const MODULE_BANDS = [
  [300, 348],
  [387, 464],
  [779, 928],
];

export function moduleCovers(frequencyHz: number): boolean {
  return MODULE_BANDS.some(([from, to]) => frequencyHz >= from * 1e6 && frequencyHz <= to * 1e6);
}

/** How far the Pi is set up for a module (server/src/rf/module-setup.service.ts). */
export type ModuleState = 'unsupported' | 'needs-installer' | 'off' | 'ready';

/** Decoded from the Pi firmware's get_throttled (server/src/system/system.service.ts). */
export interface ThrottleState {
  raw: number;
  underVoltageNow: boolean;
  freqCappedNow: boolean;
  throttledNow: boolean;
  softTempLimitNow: boolean;
  underVoltageSinceBoot: boolean;
  freqCappedSinceBoot: boolean;
  throttledSinceBoot: boolean;
  softTempLimitSinceBoot: boolean;
}

export interface PowerStatus {
  available: boolean;
  reason: string | null;
}

export type PowerAction = 'shutdown' | 'reboot';

export interface SystemStats {
  cpuTempC: number | null;
  cpuPercent: number | null;
  load: [number, number, number];
  cores: number;
  memory: { totalBytes: number; availableBytes: number; appBytes: number };
  disk: { totalBytes: number; freeBytes: number } | null;
  throttle: ThrottleState | null;
  uptimeSeconds: number;
  appUptimeSeconds: number;
  hostname: string;
  ip: string | null;
  model: string | null;
  os: string;
  appVersion: string;
  nodeVersion: string;
  radio: {
    transmitter: 'rpitx' | 'cc1101';
    dryRun: boolean;
    sendookFound: boolean | null;
    module: ModuleState;
    receiver: { ready: boolean; message: string };
  };
  power: PowerStatus;
}

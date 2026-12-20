import { z } from 'zod';

export const LISTEN_GAINS = ['normal', 'high', 'max'] as const;
export type ListenGain = (typeof LISTEN_GAINS)[number];

/**
 * What puts a code on the air: rpitx's sendook, which makes the signal on a
 * bare GPIO pin, or a CC1101 radio module on the Pi's SPI pins.
 */
export const TRANSMITTERS = ['rpitx', 'cc1101'] as const;
export type TransmitterKind = (typeof TRANSMITTERS)[number];

/** The output powers a CC1101 is specified for, in dBm. */
export const CC1101_POWERS = [-30, -20, -15, -10, 0, 5, 7, 10] as const;
export type Cc1101Power = (typeof CC1101_POWERS)[number];

export interface Settings {
  mqtt: {
    enabled: boolean;
    /** e.g. mqtt://192.168.1.10:1883 */
    url: string;
    username: string;
    password: string;
    /** Prefix of every topic this app owns. */
    baseTopic: string;
    /** Home Assistant's MQTT discovery prefix. */
    discoveryPrefix: string;
  };
  rf: {
    transmitter: TransmitterKind;
    /** How strongly the CC1101 transmits. Every 6 dB less about halves the reach. */
    cc1101PowerDbm: Cc1101Power;
    /** Path of rpitx's sendook binary. */
    sendookPath: string;
    /** Run sendook through `sudo -n` (rpitx needs root to drive the GPIO clock). */
    useSudo: boolean;
    /** Log transmissions instead of keying the radio. */
    dryRun: boolean;
  };
  update: {
    /** Install new releases without being asked. On unless turned off. */
    autoUpdate: boolean;
  };
  receiver: {
    /**
     * How much the USB receiver amplifies while it listens for remotes. More
     * reaches further, until the background noise is amplified just as much.
     */
    listenGain: ListenGain;
    /**
     * With fans on frequencies too far apart to hear at once, listen to each
     * in turn rather than to one of them only.
     */
    hopBands: boolean;
    /**
     * The fan whose remote matters most. Its frequency is the one listened
     * to, and gets most of the time when taking turns. Null for none.
     */
    priorityFanId: string | null;
  };
  /**
   * Address people on the network reach this app at, e.g. http://fanpi.local:3000.
   * Used for the "Visit" link on the Home Assistant device page.
   */
  publicUrl: string;
}

/** What the API returns: the secret is replaced by "is one set". */
export interface SettingsView {
  mqtt: Omit<Settings['mqtt'], 'password'> & { hasPassword: boolean };
  rf: Settings['rf'];
  update: Settings['update'];
  receiver: Settings['receiver'];
  publicUrl: string;
}

const topicSegment = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\w-]+(\/[\w-]+)*$/, 'Use letters, digits, - and _ (with / between levels)');

/**
 * Every field is optional: send only what changes. For the MQTT password,
 * leaving the field out keeps the stored value and "" clears it.
 */
export const updateSettingsSchema = z
  .object({
    mqtt: z
      .object({
        enabled: z.boolean(),
        url: z
          .string()
          .trim()
          .max(255)
          .regex(
            /^$|^(mqtts?|wss?|tcp|tls):\/\/[^\s/]+(\/\S*)?$/,
            'Expected something like mqtt://192.168.1.10:1883',
          ),
        username: z.string().max(255),
        password: z.string().max(255),
        baseTopic: topicSegment,
        discoveryPrefix: topicSegment,
      })
      .partial(),
    rf: z
      .object({
        transmitter: z.enum(TRANSMITTERS),
        cc1101PowerDbm: z.literal(CC1101_POWERS),
        sendookPath: z.string().trim().min(1).max(500),
        useSudo: z.boolean(),
        dryRun: z.boolean(),
      })
      .partial(),
    update: z.object({ autoUpdate: z.boolean() }).partial(),
    receiver: z
      .object({
        listenGain: z.enum(LISTEN_GAINS),
        hopBands: z.boolean(),
        priorityFanId: z.string().min(1).max(64).nullable(),
      })
      .partial(),
    publicUrl: z
      .string()
      .trim()
      .max(255)
      .regex(/^$|^https?:\/\/[^\s/]+(\/\S*)?$/, 'Expected http://host:port'),
  })
  .partial();

export type UpdateSettings = z.infer<typeof updateSettingsSchema>;

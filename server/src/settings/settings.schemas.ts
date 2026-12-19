import { z } from 'zod';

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
    /** Path of rpitx's sendook binary. */
    sendookPath: string;
    /** Run sendook through `sudo -n` (rpitx needs root to drive the GPIO clock). */
    useSudo: boolean;
    /** Log transmissions instead of keying the radio. */
    dryRun: boolean;
  };
  update: {
    /** GitHub "owner/name" that publishes releases. */
    repo: string;
    /** Token with read access to the repository; only needed while it is private. */
    token: string;
    /** Install new releases without being asked. */
    autoUpdate: boolean;
  };
  /**
   * Address people on the network reach this app at, e.g. http://fanpi.local:3000.
   * Used for the "Visit" link on the Home Assistant device page.
   */
  publicUrl: string;
}

/** What the API returns: secrets are replaced by "is one set". */
export interface SettingsView {
  mqtt: Omit<Settings['mqtt'], 'password'> & { hasPassword: boolean };
  rf: Settings['rf'];
  update: Omit<Settings['update'], 'token'> & { hasToken: boolean };
  publicUrl: string;
}

const topicSegment = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\w-]+(\/[\w-]+)*$/, 'Use letters, digits, - and _ (with / between levels)');

/**
 * Every field is optional: send only what changes. For the two secrets,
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
        sendookPath: z.string().trim().min(1).max(500),
        useSudo: z.boolean(),
        dryRun: z.boolean(),
      })
      .partial(),
    update: z
      .object({
        repo: z
          .string()
          .trim()
          .max(140)
          .regex(/^$|^[\w.-]+\/[\w.-]+$/, 'Expected owner/name'),
        token: z.string().trim().max(255),
        autoUpdate: z.boolean(),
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

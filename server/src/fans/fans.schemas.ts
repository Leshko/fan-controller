import { z } from 'zod';
import { codeSchema, rfConfigSchema } from '../rf/rf.schemas.js';

export const MAX_SPEEDS = 10;
export const MAX_BUTTONS = 24;

export const buttonIdSchema = z.string().regex(/^[a-z0-9-]{1,48}$/);

/**
 * The icons a button can carry, with the Material Design icon Home Assistant
 * shows for each. The web UI draws its own versions (web/src/app/fan/button-icons.ts).
 */
export const BUTTON_ICONS = {
  light: 'mdi:lightbulb',
  'dim-down': 'mdi:brightness-5',
  'dim-up': 'mdi:brightness-7',
  'color-temp': 'mdi:theme-light-dark',
  timer: 'mdi:timer-outline',
  breeze: 'mdi:weather-windy',
  reverse: 'mdi:swap-horizontal',
  power: 'mdi:power',
  fan: 'mdi:fan',
  sleep: 'mdi:weather-night',
  sun: 'mdi:white-balance-sunny',
  snow: 'mdi:snowflake',
  up: 'mdi:arrow-up',
  down: 'mdi:arrow-down',
  plus: 'mdi:plus',
  minus: 'mdi:minus',
  star: 'mdi:star',
} as const;

export type ButtonIcon = keyof typeof BUTTON_ICONS;

const buttonIconSchema = z.enum(
  Object.keys(BUTTON_ICONS) as [ButtonIcon, ...ButtonIcon[]],
);

/**
 * Any other button on the remote: dimming, colour temperature, a timer,
 * reverse. Pressing it sends its code and nothing is tracked.
 */
const buttonSchema = z.object({
  /**
   * Stable across renames, because Home Assistant entities hang off it.
   * Left out for a new button; the server derives one from the name.
   */
  id: buttonIdSchema.optional(),
  name: z.string().trim().min(1, 'Name the button').max(32),
  code: codeSchema,
  icon: buttonIconSchema.optional(),
});

export interface FanButton {
  id: string;
  name: string;
  code: string;
  icon?: ButtonIcon;
}

const lightSchema = z.discriminatedUnion('mode', [
  /** The fan has no light. */
  z.object({ mode: z.literal('none') }),
  /**
   * One button flips the light, so the remote cannot say "on" or "off".
   * The app remembers which it is and only sends the code when it must change.
   */
  z.object({ mode: z.literal('toggle'), toggleCode: codeSchema }),
  /** Separate on and off buttons. */
  z.object({
    mode: z.literal('discrete'),
    onCode: codeSchema,
    offCode: codeSchema,
  }),
]);

/** Everything a person fills in to describe a fan. */
export const fanInputSchema = z.object({
  name: z.string().trim().min(1, 'Give the fan a name').max(60),
  rf: rfConfigSchema,
  light: lightSchema,
  fanOffCode: codeSchema,
  /**
   * True when the remote has one power button that turns the fan off and on
   * again. Like a toggle light, it is then only pressed while the fan runs.
   */
  fanOffToggles: z.boolean().default(false),
  /** Slowest first. */
  speeds: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Name the speed').max(24),
        code: codeSchema,
      }),
    )
    .min(1, 'Add at least one speed')
    .max(MAX_SPEEDS),
  buttons: z.array(buttonSchema).max(MAX_BUTTONS).default([]),
  /**
   * Listen for the real remote with the USB receiver and move the tracked
   * state along with it, so a press on the remote is not missed.
   */
  followRemote: z.boolean().default(false),
});

export type FanInput = z.infer<typeof fanInputSchema>;

/** What the app believes the fan is doing. The fan itself never reports back. */
export interface FanState {
  light: boolean;
  /** 0 is off; 1..n is an index into speeds, slowest first. */
  speed: number;
  /** The speed "turn on" goes back to. */
  lastSpeed: number;
}

export interface Fan extends Omit<FanInput, 'buttons'> {
  /** Stable, URL-safe; taken from the name when the fan is created. */
  id: string;
  buttons: FanButton[];
  state: FanState;
}

export const fanIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);

export const fanCommandSchema = z.discriminatedUnion('type', [
  /** Light on or off. With a toggle light, nothing is sent if it already is. */
  z.object({ type: z.literal('light'), on: z.boolean() }),
  /** Press the light button once. */
  z.object({ type: z.literal('lightToggle') }),
  /** 0 turns the fan off. */
  z.object({
    type: z.literal('speed'),
    speed: z.number().int().min(0).max(MAX_SPEEDS),
  }),
  /** Fan on (at the last speed used) or off. */
  z.object({ type: z.literal('power'), on: z.boolean() }),
  /** Press one of the fan's other buttons. */
  z.object({ type: z.literal('button'), id: buttonIdSchema }),
]);

export type FanCommand = z.infer<typeof fanCommandSchema>;

/** Correct what the app believes without transmitting anything. */
export const syncStateSchema = z
  .object({
    light: z.boolean(),
    speed: z.number().int().min(0).max(MAX_SPEEDS),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to sync');

export type SyncState = z.infer<typeof syncStateSchema>;

/** A button of the real remote, as far as the app knows what it does. */
export type RemoteControl =
  /** One button that flips the light. */
  | { kind: 'lightToggle' }
  | { kind: 'light'; on: boolean }
  /** The fan's off button, or its power button when that toggles. */
  | { kind: 'off' }
  /** 1..n, an index into speeds. */
  | { kind: 'speed'; speed: number }
  /** One of the other buttons: nothing is tracked for these. */
  | { kind: 'button'; id: string };

export interface CommandResult {
  fan: Fan;
  /**
   * True when nothing had to be sent: a toggle light, or a fan with a toggle
   * power button, was already in the requested state.
   */
  skipped: boolean;
  /** False when skipped, or when dry run is on and the radio stayed quiet. */
  transmitted: boolean;
}

import { z } from 'zod';
import { codeSchema, rfConfigSchema } from '../rf/rf.schemas.js';

export const MAX_SPEEDS = 10;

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

export interface Fan extends FanInput {
  /** Stable, URL-safe; taken from the name when the fan is created. */
  id: string;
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

export interface CommandResult {
  fan: Fan;
  /**
   * True when nothing had to be sent: a toggle light was already in the
   * requested state.
   */
  skipped: boolean;
  /** False when skipped, or when dry run is on and the radio stayed quiet. */
  transmitted: boolean;
}

import { z } from 'zod';

/** A remote button as a string of on/off symbols, exactly as given to sendook. */
export const codeSchema = z
  .string()
  .trim()
  .min(1, 'Enter the code')
  .max(1024)
  .regex(/^[01]+$/, 'A code is made of 0s and 1s only');

/** How a remote keys its carrier: the arguments of rpitx's sendook. */
export const rfConfigSchema = z.object({
  /** Carrier frequency in Hz (sendook -f). */
  frequencyHz: z.number().int().min(50_000).max(1_500_000_000),
  /** Duration of a "0" symbol in microseconds (sendook -0). */
  bit0Us: z.number().int().min(10).max(1_000_000),
  /** Duration of a "1" symbol in microseconds (sendook -1). */
  bit1Us: z.number().int().min(10).max(1_000_000),
  /** How many times the code is sent per button press (sendook -r). */
  repeat: z.number().int().min(1).max(50),
  /** Gap between repeats in microseconds (sendook -p). */
  pauseUs: z.number().int().min(0).max(5_000_000),
  /**
   * What sends this fan's codes: rpitx on the Pi's own pin or the CC1101
   * module. Absent: whichever Settings chooses for all fans.
   */
  transmitter: z.enum(['rpitx', 'cc1101']).optional(),
});

export type RfConfig = z.infer<typeof rfConfigSchema>;

export const testTransmitSchema = z.object({
  rf: rfConfigSchema,
  code: codeSchema,
});

export type TestTransmit = z.infer<typeof testTransmitSchema>;

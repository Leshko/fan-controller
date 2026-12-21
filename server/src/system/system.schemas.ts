import { z } from 'zod';

/** A shutdown or reboot only happens with this in the body, never by a stray request. */
export const powerRequestSchema = z.object({
  confirm: z.literal(true, { error: 'Confirm with { "confirm": true }' }),
});

export type PowerRequest = z.infer<typeof powerRequestSchema>;

import { z } from "zod";

/**
 * The fork's own settings, under the key `fork` of `Settings`: one part per feature, named after
 * it, as `handoffs: HandoffSettings.prefault({})`. The rules of `Settings` hold: every field has a
 * default, and a value that was once saved stays valid, because one bad value in `settings.json`
 * resets the whole file, upstream's settings too.
 *
 * `settings.ts` imports this file, so nothing here may import from `settings.ts`.
 */
export const ForkSettings = z.object({});
export type ForkSettings = z.infer<typeof ForkSettings>;

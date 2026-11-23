import { z } from '@twin/contracts';

/** Public pick-tool types (three-free). */
export const PickPointOptionsSchema = z.object({
  /** Show the coordinate label next to each picked point (wdpapi coordinateShow). */
  coordinateShow: z.boolean().default(true),
  /** Show a marker at each picked point (wdpapi iconShow). */
  iconShow: z.boolean().default(true),
  /** Pick on model surfaces first, then the ground plane y = 0 (`surface`); or only the ground plane (`ground`). */
  coordZRef: z.enum(['surface', 'ground']).default('surface'),
}).strict();
export const PickPolylineOptionsSchema = PickPointOptionsSchema.extend({
  color: z.string().regex(/^#?[0-9a-fA-F]{6}$/).default('ffd23f'),
}).strict();
export type PickPointOptions = z.input<typeof PickPointOptionsSchema>;
export type PickPolylineOptions = z.input<typeof PickPolylineOptionsSchema>;

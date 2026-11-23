import { ColorSchema, IdSchema, Vec3Schema, z, type Bookmark, type Vec3 } from '@twin/contracts';

/** Public option schemas and types for runtime overlays; free of three.js so declaration consumers do not need @types/three. */
export const RefSchema = z.object({ entityId: IdSchema, nodeKey: IdSchema.optional() }).strict();
export const AnchorSchema = z.union([Vec3Schema, RefSchema]);
export type AnchorInput = z.infer<typeof AnchorSchema>;

export const OutlineStyleSchema = z.object({
  color: ColorSchema.default('#ffb020'),
  hiddenColor: ColorSchema.optional(),
  thickness: z.number().min(0.5).max(4).default(1.5),
  strength: z.number().min(0.5).max(10).default(4),
  glow: z.number().min(0).max(1).default(0),
  pulseMs: z.number().int().min(0).max(10000).default(0),
}).strict();
export type OutlineStyle = z.input<typeof OutlineStyleSchema>;







export const CameraLimitsSchema = z.object({
  minDistance: z.number().min(0.05).max(5000).optional(),
  maxDistance: z.number().min(0.05).max(5000).optional(),
  minPolarAngle: z.number().min(0).max(Math.PI).optional(),
  maxPolarAngle: z.number().min(0).max(Math.PI).optional(),
  minAzimuthAngle: z.number().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  maxAzimuthAngle: z.number().min(-Math.PI * 2).max(Math.PI * 2).optional(),
  targetBounds: z.object({ min: Vec3Schema, max: Vec3Schema }).strict().nullable().optional(),
  enableRotate: z.boolean().optional(),
  enablePan: z.boolean().optional(),
  enableZoom: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.minDistance !== undefined && value.maxDistance !== undefined && value.minDistance > value.maxDistance) ctx.addIssue({ code: 'custom', message: 'minDistance must not exceed maxDistance' });
  if (value.minPolarAngle !== undefined && value.maxPolarAngle !== undefined && value.minPolarAngle > value.maxPolarAngle) ctx.addIssue({ code: 'custom', message: 'minPolarAngle must not exceed maxPolarAngle' });
  if (value.targetBounds && value.targetBounds.min.some((min, index) => min > value.targetBounds!.max[index])) ctx.addIssue({ code: 'custom', message: 'targetBounds.min must not exceed max' });
});
export type CameraLimits = z.input<typeof CameraLimitsSchema>;
export interface ResolvedCameraLimits {
  minDistance: number; maxDistance: number; minPolarAngle: number; maxPolarAngle: number;
  minAzimuthAngle: number | null; maxAzimuthAngle: number | null;
  targetBounds: { min: Vec3; max: Vec3 } | null; enableRotate: boolean; enablePan: boolean; enableZoom: boolean;
}
export const DEFAULT_CAMERA_LIMITS: ResolvedCameraLimits = {
  minDistance: 0.15, maxDistance: 1500, minPolarAngle: 0, maxPolarAngle: Math.PI, minAzimuthAngle: null, maxAzimuthAngle: null,
  targetBounds: null, enableRotate: true, enablePan: true, enableZoom: true,
};

export const BoxSelectSchema = z.object({
  mode: z.enum(['entity', 'node']).default('entity'),
  match: z.enum(['intersect', 'contain']).default('intersect'),
}).strict();
export type BoxSelectOptions = z.input<typeof BoxSelectSchema>;
export interface ScreenRect { x: number; y: number; width: number; height: number }

import { Vec3Schema, z, type Vec3 } from '@twin/contracts';
import { RotatorSchema } from './schema.js';

/** Public motion types (three-free). */
export const EASE_TYPES = ['Linear', 'EaseIn', 'EaseOut', 'EaseInOut', 'InOut'] as const;
export const MOTION_STATES = ['Playing', 'Paused', 'Stopped'] as const;
export type MotionKind = 'location' | 'rotation' | 'scale' | 'selfRotation' | 'path';
export type MotionState = typeof MOTION_STATES[number];

const Common = {
  easeType: z.enum(EASE_TYPES).default('Linear'),
  /** Duration of one pass in seconds. */
  duration: z.number().finite().positive().max(86400).default(3),
  /** Number of passes; -1 loops forever. */
  loopTime: z.number().int().min(-1).max(100000).default(1),
  /** Play keyframes from last to first. */
  reverse: z.boolean().default(false),
  state: z.enum(MOTION_STATES).default('Playing'),
};
export const LocationMotionSchema = z.object({
  locations: z.array(Vec3Schema).min(2).max(10000), ...Common,
  turnAlong: z.boolean().default(false), turnAround: z.boolean().default(false), smooth: z.boolean().default(false),
}).strict();
export const RotationMotionSchema = z.object({ rotators: z.array(RotatorSchema).min(2).max(10000), ...Common }).strict();
const PositiveVec3 = z.tuple([z.number().finite().positive(), z.number().finite().positive(), z.number().finite().positive()]);
export const ScaleMotionSchema = z.object({ scales: z.array(PositiveVec3).min(2).max(10000), ...Common }).strict();
export const SelfRotationSchema = z.object({
  rotateAxis: z.enum(['X', 'Y', 'Z']).default('Y'),
  rotateDirection: z.enum(['Clockwise', 'CounterClockwise']).default('Clockwise'),
  /** Degrees per second. */
  rotateSpeed: z.number().finite().min(0).max(36000).default(90),
  state: z.enum(MOTION_STATES).default('Playing'),
}).strict();
export const PathMotionSchema = z.object({
  /** Seconds to traverse the whole path once. */
  time: z.number().finite().positive().max(86400).default(10),
  bLoop: z.boolean().default(false),
  bReverse: z.boolean().default(false),
  offset: Vec3Schema.default([0, 0, 0]),
  rotator: RotatorSchema.default({}),
  /** Turn the entity to face the direction of travel. */
  turnAlong: z.boolean().default(true),
  state: z.enum(MOTION_STATES).default('Playing'),
}).strict();
export type LocationMotion = z.input<typeof LocationMotionSchema>;
export type RotationMotion = z.input<typeof RotationMotionSchema>;
export type ScaleMotion = z.input<typeof ScaleMotionSchema>;
export type SelfRotationMotion = z.input<typeof SelfRotationSchema>;
export type PathMotion = z.input<typeof PathMotionSchema>;
export interface MotionEvent { eid: string; kind: MotionKind; progress: number; state: MotionState; location?: Vec3; passedPointIndex?: number; pathEid?: string }

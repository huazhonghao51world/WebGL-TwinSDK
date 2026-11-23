import * as THREE from 'three';
import { TwinError, Vec3Schema, parseWith, z, type Vec3 } from '@twin/contracts';
import type { Entity } from './entity.js';
import { LOCATED_TYPES, TRANSFORM_TYPES, RotatorSchema } from './schema.js';
import {
  EASE_TYPES, MOTION_STATES, LocationMotionSchema, RotationMotionSchema, ScaleMotionSchema, SelfRotationSchema, PathMotionSchema,
  type MotionKind, type MotionState, type MotionEvent, type LocationMotion, type RotationMotion, type ScaleMotion, type SelfRotationMotion, type PathMotion,
} from './motion-types.js';
export * from './motion-types.js';

/*
 * Entity motion aligned with wdpapi AnimationController (PlayLocation/Rotation/Scale/SelfRotationAnimation and their
 * Update* calls, state Playing/Paused/Stopped) and Bound MoveAlongPath. Motion only drives the rendered transform;
 * stop() either commits the final pose to entity data (default) or restores the pose the entity had before.
 */



/** What the controller needs from the entity manager. */
export interface MotionTarget {
  object: THREE.Object3D;
  /** Pushes the rendered transform to derived draws (instancing, attachments). */
  sync(): void;
}
export interface MotionHost {
  resolve(entity: Entity | string): Entity;
  target(entity: Entity): MotionTarget;
  /** Re-renders the entity from its stored data (discarding motion transforms). */
  restore(entity: Entity): void;
  commit(entity: Entity, pose: { location?: Vec3; rotator?: { pitch: number; yaw: number; roll: number }; scale3d?: Vec3 }): Promise<void>;
  pathPoints(path: Entity): THREE.Vector3[];
  setPathProgress(path: Entity, fraction: number | null): void;
  emit(name: 'motion.progress' | 'motion.ended', payload: MotionEvent): void;
}

const ease: Record<typeof EASE_TYPES[number], (t: number) => number> = {
  Linear: t => t,
  EaseIn: t => t * t,
  EaseOut: t => 1 - (1 - t) * (1 - t),
  EaseInOut: t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  InOut: t => t * t * (3 - 2 * t),
};
interface Track {
  kind: MotionKind;
  entity: Entity;
  options: Record<string, unknown> & { state: MotionState };
  elapsed: number;
  passes: number;
  base: { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 };
  sample(t: number, target: MotionTarget): void;
  /** Seconds per pass; Infinity for continuous motions. */
  period: number;
  path?: Entity;
  lastEmit: number;
  lastIndex: number;
}
const key = (eid: string, kind: MotionKind) => `${eid}|${kind}`;
function rotatorQuaternion(r: { pitch: number; yaw: number; roll: number }): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(r.pitch), THREE.MathUtils.degToRad(r.yaw), THREE.MathUtils.degToRad(r.roll), 'XYZ'));
}
function toRotator(q: THREE.Quaternion) {
  const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  return { pitch: THREE.MathUtils.radToDeg(e.x), yaw: THREE.MathUtils.radToDeg(e.y), roll: THREE.MathUtils.radToDeg(e.z) };
}
function segmentSampler(points: THREE.Vector3[], smooth: boolean) {
  if (smooth && points.length > 2) {
    const curve = new THREE.CatmullRomCurve3(points);
    return { at: (t: number) => curve.getPointAt(t), tangent: (t: number) => curve.getTangentAt(t), index: (t: number) => Math.min(points.length - 1, Math.floor(t * (points.length - 1))) };
  }
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]));
  const total = lengths[lengths.length - 1] || 1;
  const locate = (t: number) => {
    const d = t * total;
    let i = 1;
    while (i < lengths.length - 1 && lengths[i] < d) i++;
    const span = lengths[i] - lengths[i - 1] || 1;
    return { i, f: (d - lengths[i - 1]) / span };
  };
  return {
    at: (t: number) => { const { i, f } = locate(t); return points[i - 1].clone().lerp(points[i], f); },
    tangent: (t: number) => { const { i } = locate(t); return points[i].clone().sub(points[i - 1]).normalize(); },
    index: (t: number) => locate(t).i - 1,
  };
}

export class MotionController {
  private tracks = new Map<string, Track>();
  constructor(private readonly host: MotionHost) {}

  private start(kind: MotionKind, entity: Entity, options: Track['options'], period: number, sample: Track['sample'], path?: Entity): void {
    const existing = this.tracks.get(key(entity.eid!, kind));
    const target = this.host.target(entity);
    const base = existing?.base || { position: target.object.position.clone(), quaternion: target.object.quaternion.clone(), scale: target.object.scale.clone() };
    this.tracks.set(key(entity.eid!, kind), { kind, entity, options, elapsed: 0, passes: 0, base, sample, period, path, lastEmit: 0, lastIndex: -1 });
    if (options.state === 'Stopped') void this.stop(entity, kind);
  }
  private requireTypes(entity: Entity, types: ReadonlySet<string>, what: string): void {
    if (!types.has(entity.type)) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `${entity.type} does not support ${what} animation`);
  }
  playLocation(input: { entity: Entity | string } & LocationMotion): void {
    const entity = this.host.resolve(input.entity);
    this.requireTypes(entity, LOCATED_TYPES, 'location');
    const { entity: _entity, ...rest } = input;
    const options = parseWith(LocationMotionSchema, rest);
    const points = (options.reverse ? [...options.locations].reverse() : options.locations).map(point => new THREE.Vector3(...point));
    const sampler = segmentSampler(points, options.smooth);
    const easing = ease[options.easeType];
    this.start('location', entity, options, options.duration, (t, target) => {
      const local = options.turnAround ? (t <= 0.5 ? t * 2 : 2 - t * 2) : t;
      const u = easing(local);
      target.object.position.copy(sampler.at(u));
      if (options.turnAlong) {
        const direction = sampler.tangent(u).multiplyScalar(options.turnAround && t > 0.5 ? -1 : 1);
        if (direction.lengthSq() > 1e-8) target.object.rotation.set(0, Math.atan2(direction.x, direction.z), 0);
      }
    });
  }
  playRotation(input: { entity: Entity | string } & RotationMotion): void {
    const entity = this.host.resolve(input.entity);
    this.requireTypes(entity, TRANSFORM_TYPES, 'rotation');
    const { entity: _entity, ...rest } = input;
    const options = parseWith(RotationMotionSchema, rest);
    const keys = (options.reverse ? [...options.rotators].reverse() : options.rotators).map(rotatorQuaternion);
    const easing = ease[options.easeType];
    this.start('rotation', entity, options, options.duration, (t, target) => {
      const x = easing(t) * (keys.length - 1);
      const i = Math.min(keys.length - 2, Math.floor(x));
      target.object.quaternion.copy(keys[i]).slerp(keys[i + 1], x - i);
    });
  }
  playScale(input: { entity: Entity | string } & ScaleMotion): void {
    const entity = this.host.resolve(input.entity);
    this.requireTypes(entity, TRANSFORM_TYPES, 'scale');
    const { entity: _entity, ...rest } = input;
    const options = parseWith(ScaleMotionSchema, rest);
    const keys = (options.reverse ? [...options.scales].reverse() : options.scales).map(scale => new THREE.Vector3(...scale));
    const easing = ease[options.easeType];
    this.start('scale', entity, options, options.duration, (t, target) => {
      const x = easing(t) * (keys.length - 1);
      const i = Math.min(keys.length - 2, Math.floor(x));
      target.object.scale.copy(keys[i]).lerp(keys[i + 1], x - i);
    });
  }
  playSelfRotation(input: { entity: Entity | string } & SelfRotationMotion): void {
    const entity = this.host.resolve(input.entity);
    this.requireTypes(entity, LOCATED_TYPES, 'self-rotation');
    const { entity: _entity, ...rest } = input;
    const options = parseWith(SelfRotationSchema, rest);
    const axis = new THREE.Vector3(options.rotateAxis === 'X' ? 1 : 0, options.rotateAxis === 'Y' ? 1 : 0, options.rotateAxis === 'Z' ? 1 : 0);
    const sign = options.rotateDirection === 'Clockwise' ? -1 : 1;
    let baseQuaternion: THREE.Quaternion | null = null;
    this.start('selfRotation', entity, options, Infinity, (elapsedSeconds, target) => {
      baseQuaternion ??= target.object.quaternion.clone();
      const angle = THREE.MathUtils.degToRad(options.rotateSpeed) * elapsedSeconds * sign;
      target.object.quaternion.copy(baseQuaternion).multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
    });
  }
  /** wdpapi Bound / MoveAlongPath: moves an entity along a Path covering; the path shows passColor behind it. */
  moveAlongPath(input: { entity: Entity | string; path: Entity | string } & PathMotion): void {
    const entity = this.host.resolve(input.entity);
    const path = this.host.resolve(input.path);
    this.requireTypes(entity, LOCATED_TYPES, 'path');
    if (path.type !== 'Path') throw new TwinError('E_INVALID_ARGUMENT', 'path must be a Path entity');
    const { entity: _entity, path: _path, ...rest } = input;
    const options = parseWith(PathMotionSchema, rest);
    const raw = this.host.pathPoints(path);
    const points = (options.bReverse ? [...raw].reverse() : raw).map(point => point.clone().add(new THREE.Vector3(...options.offset)));
    const sampler = segmentSampler(points, false);
    const extra = rotatorQuaternion(options.rotator);
    this.start('path', entity, { ...options, loopTime: options.bLoop ? -1 : 1 }, options.time, (t, target) => {
      target.object.position.copy(sampler.at(t));
      if (options.turnAlong) {
        const direction = sampler.tangent(t);
        if (direction.lengthSq() > 1e-8) target.object.quaternion.setFromEuler(new THREE.Euler(0, Math.atan2(direction.x, direction.z), 0)).multiply(extra);
      }
      this.host.setPathProgress(path, options.bReverse ? 1 - t : t);
    }, path);
    const track = this.tracks.get(key(entity.eid!, 'path'))!;
    track.lastIndex = -1;
    (track as Track & { indexOf: (t: number) => number }).indexOf = t => sampler.index(t);
  }
  /** wdpapi Update*Animation: change state (Playing / Paused / Stopped) or restart with new options. */
  update(kind: MotionKind, input: { entity: Entity | string; state?: MotionState } & Record<string, unknown>): void {
    const entity = this.host.resolve(input.entity);
    const track = this.tracks.get(key(entity.eid!, kind));
    if (!track) throw new TwinError('E_NOT_FOUND', `No ${kind} animation is running on ${entity.eid}`);
    const { entity: _entity, state, ...changes } = input;
    if (Object.keys(changes).length) {
      const merged = { ...track.options, ...changes, entity, ...(state ? { state } : {}) };
      const method = { location: 'playLocation', rotation: 'playRotation', scale: 'playScale', selfRotation: 'playSelfRotation', path: 'moveAlongPath' }[kind] as 'playLocation';
      if (kind === 'path') (merged as Record<string, unknown>).path = track.path;
      if (kind === 'path') { delete (merged as Record<string, unknown>).loopTime; }
      this[method](merged as never);
      return;
    }
    if (state) {
      parseWith(z.enum(MOTION_STATES), state);
      if (state === 'Stopped') void this.stop(entity, kind);
      else track.options.state = state;
    }
  }
  get(entity: Entity | string): Array<{ kind: MotionKind; state: MotionState; progress: number; passes: number }> {
    const eid = this.host.resolve(entity).eid!;
    return [...this.tracks.values()].filter(track => track.entity.eid === eid).map(track => ({
      kind: track.kind, state: track.options.state, progress: track.period === Infinity ? 0 : Math.min(1, track.elapsed / track.period), passes: track.passes,
    }));
  }
  list(): Array<{ eid: string; kind: MotionKind; state: MotionState }> {
    return [...this.tracks.values()].map(track => ({ eid: track.entity.eid!, kind: track.kind, state: track.options.state }));
  }
  /**
   * Stops motion. `restore: false` (default) keeps the entity where it is and writes the pose into its data;
   * `restore: true` returns it to the pose it had before the motion started.
   */
  async stop(entity: Entity | string, kind?: MotionKind, options: { restore?: boolean } = {}): Promise<void> {
    const resolved = this.host.resolve(entity);
    const tracks = [...this.tracks.values()].filter(track => track.entity === resolved && (!kind || track.kind === kind));
    for (const track of tracks) {
      this.tracks.delete(key(resolved.eid!, track.kind));
      if (track.path) this.host.setPathProgress(track.path, null);
    }
    if (!tracks.length) return;
    if (options.restore) { this.host.restore(resolved); return; }
    const target = this.host.target(resolved);
    const pose: Parameters<MotionHost['commit']>[1] = {};
    if (LOCATED_TYPES.has(resolved.type)) pose.location = target.object.position.toArray() as Vec3;
    if (TRANSFORM_TYPES.has(resolved.type)) { pose.rotator = toRotator(target.object.quaternion); pose.scale3d = target.object.scale.toArray() as Vec3; }
    await this.host.commit(resolved, pose);
  }
  async stopAll(options: { restore?: boolean } = {}): Promise<void> {
    for (const entity of new Set([...this.tracks.values()].map(track => track.entity))) {
      if (entity.inScene) await this.stop(entity, undefined, options);
    }
    this.tracks.clear();
  }
  /** Drops every track without touching entity data (scene unload). */
  clear(): void { this.tracks.clear(); }
  /** Drops tracks of entities that left the scene. */
  prune(): void { for (const [id, track] of this.tracks) if (!track.entity.inScene) this.tracks.delete(id); }
  get count(): number { return this.tracks.size; }

  frame(now: number, deltaSeconds: number): void {
    for (const track of [...this.tracks.values()]) {
      if (!track.entity.inScene) { this.tracks.delete(key(track.entity.eid || '', track.kind)); continue; }
      if (track.options.state !== 'Playing') continue;
      track.elapsed += deltaSeconds;
      const target = this.host.target(track.entity);
      if (track.period === Infinity) { track.sample(track.elapsed, target); target.sync(); continue; }
      let finished = false;
      while (track.elapsed >= track.period) {
        track.passes++;
        const loops = Number(track.options.loopTime);
        if (loops !== -1 && track.passes >= loops) { finished = true; track.elapsed = track.period; break; }
        track.elapsed -= track.period;
      }
      const t = Math.min(1, track.elapsed / track.period);
      track.sample(t, target);
      target.sync();
      const indexOf = (track as Track & { indexOf?: (t: number) => number }).indexOf;
      const pointIndex = indexOf ? indexOf(t) : undefined;
      // passedPointIndex is only reported when a new path point is passed.
      const passedPointIndex = pointIndex !== undefined && pointIndex !== track.lastIndex ? pointIndex : undefined;
      if (now - track.lastEmit > 100 || passedPointIndex !== undefined) {
        track.lastEmit = now;
        if (pointIndex !== undefined) track.lastIndex = pointIndex;
        this.host.emit('motion.progress', {
          eid: track.entity.eid!, kind: track.kind, progress: t, state: 'Playing', location: target.object.position.toArray() as Vec3,
          ...(track.path ? { pathEid: track.path.eid! } : {}), ...(passedPointIndex !== undefined ? { passedPointIndex } : {}),
        });
      }
      if (finished) {
        track.options.state = 'Stopped';
        this.host.emit('motion.ended', { eid: track.entity.eid!, kind: track.kind, progress: 1, state: 'Stopped', location: target.object.position.toArray() as Vec3, ...(track.path ? { pathEid: track.path.eid! } : {}) });
        void this.stop(track.entity, track.kind);
      }
    }
  }
}

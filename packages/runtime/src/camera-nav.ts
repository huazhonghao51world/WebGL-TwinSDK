import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TwinError, Vec3Schema, parseWith, z, type Vec3 } from '@twin/contracts';
import type { SceneGraph } from './graph.js';
import { pickingRaycaster } from './picking.js';

/** wdpapi SetCameraMode: RTS = orbit (default), FPS = first person, TPS = third person with an avatar. */
export const CAMERA_MODES = ['RTS', 'FPS', 'TPS'] as const;
export type CameraMode = typeof CAMERA_MODES[number];
export const COLLISION_MODES = ['none', 'profile', 'bounds', 'mixed'] as const;
export const COLLISION_PROFILES = ['noCollision', 'pawn'] as const;
export const GROUND_ADAPTION_MODES = ['none', 'avoid', 'keepHeight'] as const;
export type GroundAdaptionMode = typeof GROUND_ADAPTION_MODES[number];

export interface CameraCollision {
  mode: typeof COLLISION_MODES[number];
  collisionProfile: typeof COLLISION_PROFILES[number];
  /** Horizontal boundary polygon in world metres ([x, y, z], y is height); used by 'bounds' / 'mixed'. */
  customPoints: Vec3[];
  /** Clamp camera height to the min~max y of customPoints. */
  useHeightLimit: boolean;
}
export const DEFAULT_CAMERA_COLLISION: CameraCollision = { mode: 'none', collisionProfile: 'noCollision', customPoints: [], useHeightLimit: false };

export interface CameraModeState {
  mode: CameraMode;
  /** FPS: eye position; TPS: avatar feet position; RTS: camera position. */
  location: Vec3;
  /** Degrees. pitch < 0 looks down. */
  rotation: { pitch: number; yaw: number };
}
export interface SetCameraModeOptions {
  mode?: CameraMode;
  durationMs?: number;
  location?: Vec3;
  rotation?: { pitch?: number; yaw?: number };
}

const CollisionSchema = z.object({
  mode: z.enum(COLLISION_MODES).optional(),
  collisionProfile: z.enum(COLLISION_PROFILES).optional(),
  customPoints: z.array(Vec3Schema).max(1000).optional(),
  useHeightLimit: z.boolean().optional(),
}).strict();
const ModeSchema = z.object({
  mode: z.enum(CAMERA_MODES).default('RTS'),
  durationMs: z.number().finite().min(0).max(60000).default(600),
  location: Vec3Schema.optional(),
  rotation: z.object({ pitch: z.number().finite().min(-89).max(89).optional(), yaw: z.number().finite().optional() }).strict().optional(),
}).strict();

const EYE_HEIGHT = 1.7;
const RTS_CLEARANCE = 0.3;
const BODY_RADIUS = 0.3;
const STEP_HEIGHT = 0.5;
const WALK_SPEED = 3;
const AVATAR_HEIGHT = 1.7;
const UP = new THREE.Vector3(0, 1, 0);
const KEYS: Record<string, 'forward' | 'backward' | 'left' | 'right' | 'up' | 'down'> = {
  KeyW: 'forward', ArrowUp: 'forward', KeyS: 'backward', ArrowDown: 'backward',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', KeyE: 'up', PageUp: 'up', KeyQ: 'down', PageDown: 'down',
};

export interface CameraNavHost {
  world: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  canvas: HTMLCanvasElement;
  graph: () => SceneGraph | null;
  /** Animates camera position + look target; resolves when the flight ends. */
  transition: (position: THREE.Vector3, target: THREE.Vector3, durationMs: number) => Promise<void>;
  /** Called before leaving RTS so orbit-only features (self rotate, follow) stop. */
  leaveOrbit: () => void;
  emit: (state: CameraModeState) => void;
}

/**
 * Replicates wdpapi camera navigation: camera modes (RTS / FPS / TPS), camera collision
 * (physical "pawn" profile and custom boundary polygon), ground adaption and the collision bounds helper.
 */
export class CameraNavigation {
  private modeValue: CameraMode = 'RTS';
  private collision: CameraCollision = structuredClone(DEFAULT_CAMERA_COLLISION);
  private ground: GroundAdaptionMode = 'avoid';
  private boundsVisible = false;
  private boundsHelper: THREE.LineSegments | null = null;
  private readonly avatar: THREE.Group;
  private readonly pawn = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private boom = 4;
  private switching = 0;
  private readonly pressed = new Set<string>();
  /** RTS keyboard flight (WASD / arrows pan, Q/E down/up, Shift ×3); off by default like wdpapi keyboard.normal. */
  private rtsKeys = { enabled: false, speed: 1 };
  setKeyboard(options: { enabled?: boolean; speed?: number }): { enabled: boolean; speed: number } {
    if (options.enabled !== undefined) this.rtsKeys.enabled = Boolean(options.enabled);
    if (options.speed !== undefined) {
      if (!Number.isFinite(options.speed) || options.speed <= 0 || options.speed > 20) throw new TwinError('E_INVALID_ARGUMENT', 'Keyboard speed must be in (0, 20]');
      this.rtsKeys.speed = options.speed;
    }
    if (!this.rtsKeys.enabled && this.modeValue === 'RTS') this.pressed.clear();
    return { ...this.rtsKeys };
  }
  getKeyboard(): { enabled: boolean; speed: number } { return { ...this.rtsKeys }; }
  private drag: { x: number; y: number } | null = null;
  private wheel = 0;
  private last: THREE.Vector3 | null = null;
  private lastGround: number | null = null;
  private readonly ray = pickingRaycaster();

  constructor(private readonly host: CameraNavHost) {
    this.avatar = new THREE.Group();
    this.avatar.name = 'twin-tps-avatar';
    const material = new THREE.MeshStandardMaterial({ color: '#4fc3f7', roughness: 0.5, metalness: 0.1 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(BODY_RADIUS, AVATAR_HEIGHT - BODY_RADIUS * 2, 4, 12), material);
    body.position.y = AVATAR_HEIGHT / 2;
    body.castShadow = true;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.3, 12), new THREE.MeshStandardMaterial({ color: '#ffb020' }));
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, AVATAR_HEIGHT * 0.8, -BODY_RADIUS - 0.1);
    this.avatar.add(body, nose);
    this.avatar.visible = false;
    host.world.add(this.avatar);
    host.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    host.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    host.canvas.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  get mode(): CameraMode { return this.modeValue; }
  /** True while a mode switch flight is running. */
  get busy(): boolean { return this.switching > 0; }

  async setMode(input: SetCameraModeOptions | CameraMode = { mode: 'RTS' }): Promise<CameraModeState> {
    const options = parseWith(ModeSchema, typeof input === 'string' ? { mode: input } : input);
    const camera = this.host.camera;
    const target = this.host.controls.target;
    const look = target.clone().sub(camera.position);
    if (look.lengthSq() < 1e-8) look.set(0, 0, -1);
    look.normalize();
    const yaw = options.rotation?.yaw !== undefined ? THREE.MathUtils.degToRad(options.rotation.yaw) : Math.atan2(-look.x, -look.z);
    const pitchRaw = options.rotation?.pitch !== undefined ? THREE.MathUtils.degToRad(options.rotation.pitch) : Math.asin(THREE.MathUtils.clamp(look.y, -1, 1));
    const pitch = THREE.MathUtils.clamp(pitchRaw, -1.5, 1.5);
    const previous = this.modeValue;
    if (options.mode !== 'RTS') this.host.leaveOrbit();
    this.modeValue = options.mode;
    this.yaw = yaw;
    this.pitch = pitch;
    this.pressed.clear();
    this.drag = null;
    let position: THREE.Vector3;
    let lookAt: THREE.Vector3;
    if (options.mode === 'FPS') {
      const eye = options.location ? new THREE.Vector3(...options.location) : camera.position.clone();
      if (!options.location || this.ground !== 'none') eye.y = this.groundAt(eye, Infinity) + EYE_HEIGHT;
      position = this.clampBounds(eye);
      lookAt = position.clone().add(this.direction());
      this.avatar.visible = false;
    } else if (options.mode === 'TPS') {
      const feet = options.location ? new THREE.Vector3(...options.location) : (previous === 'RTS' ? target.clone() : camera.position.clone());
      feet.y = this.groundAt(feet, Infinity);
      this.pawn.copy(this.clampBounds(feet, false));
      if (options.rotation?.pitch === undefined) this.pitch = THREE.MathUtils.degToRad(-20);
      this.avatar.position.copy(this.pawn);
      this.avatar.rotation.y = this.yaw;
      this.avatar.visible = true;
      ({ position, target: lookAt } = this.tpsPose());
    } else {
      this.avatar.visible = false;
      position = options.location ? new THREE.Vector3(...options.location) : camera.position.clone();
      const distance = previous === 'TPS' ? Math.max(4, this.boom) : 10;
      lookAt = previous === 'TPS' ? this.pawn.clone().setY(this.pawn.y + 1) : position.clone().add(this.direction().multiplyScalar(distance));
      if (options.rotation) lookAt = position.clone().add(this.direction().multiplyScalar(distance));
    }
    this.switching++;
    try { await this.host.transition(position, lookAt, options.durationMs); } finally { this.switching--; }
    this.last = null;
    this.lastGround = null;
    const state = this.getMode();
    this.host.emit(state);
    return state;
  }
  getMode(): CameraModeState {
    const position = this.modeValue === 'TPS' ? this.pawn : this.host.camera.position;
    let yaw = this.yaw;
    let pitch = this.pitch;
    if (this.modeValue === 'RTS') {
      const look = this.host.controls.target.clone().sub(this.host.camera.position).normalize();
      yaw = Math.atan2(-look.x, -look.z);
      pitch = Math.asin(THREE.MathUtils.clamp(look.y, -1, 1));
    }
    const round = (value: number) => Math.round(value * 1000) / 1000;
    return {
      mode: this.modeValue,
      location: position.toArray().map(round) as Vec3,
      rotation: { pitch: round(THREE.MathUtils.radToDeg(pitch)), yaw: round(THREE.MathUtils.radToDeg(yaw)) },
    };
  }

  setCollision(input: Partial<CameraCollision>): CameraCollision {
    const parsed = parseWith(CollisionSchema, input);
    const next: CameraCollision = { ...this.collision, ...Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined)) };
    if ((next.mode === 'bounds' || next.mode === 'mixed') && next.customPoints.length < 3) {
      throw new TwinError('E_INVALID_ARGUMENT', `Collision mode '${next.mode}' requires at least 3 customPoints`);
    }
    this.collision = structuredClone(next);
    this.last = null;
    this.updateBoundsHelper();
    return this.getCollision();
  }
  getCollision(): CameraCollision { return structuredClone(this.collision); }
  resetCollision(): void { this.collision = structuredClone(DEFAULT_CAMERA_COLLISION); this.updateBoundsHelper(); }
  setGroundAdaption(mode: GroundAdaptionMode): void {
    this.ground = parseWith(z.enum(GROUND_ADAPTION_MODES), mode);
    this.lastGround = null;
  }
  getGroundAdaption(): GroundAdaptionMode { return this.ground; }
  showCollisionBounds(show: boolean): void { this.boundsVisible = parseWith(z.boolean(), show); this.updateBoundsHelper(); }
  isCollisionBoundsVisible(): boolean { return this.boundsVisible; }

  /** Per-frame update. `transitioning` suspends user input and constraints while a programmatic flight runs. */
  frame(deltaSeconds: number, transitioning: boolean): void {
    const camera = this.host.camera;
    const target = this.host.controls.target;
    if (transitioning) { this.last = null; this.wheel = 0; return; }
    const dt = Math.min(deltaSeconds, 0.1);
    if (this.modeValue === 'FPS') this.frameFps(dt);
    else if (this.modeValue === 'TPS') this.frameTps(dt);
    else this.frameRts(dt);
    this.wheel = 0;
    if (this.modeValue !== 'RTS') camera.lookAt(target);
    this.last = camera.position.clone();
  }

  dispose(): void {
    this.host.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.host.canvas.removeEventListener('wheel', this.onWheel);
    this.host.canvas.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.avatar.removeFromParent();
    this.avatar.traverse(object => {
      if (object instanceof THREE.Mesh) { object.geometry.dispose(); (object.material as THREE.Material).dispose(); }
    });
    this.removeBoundsHelper();
  }

  /* ------------------------------------------------------------------ modes */

  private frameRts(dt = 0): void {
    const camera = this.host.camera;
    const target = this.host.controls.target;
    if (this.rtsKeys.enabled && dt > 0) {
      const flat = target.clone().sub(camera.position).setY(0);
      const forward = flat.lengthSq() > 1e-8 ? flat.normalize() : new THREE.Vector3(0, 0, -1);
      const right = new THREE.Vector3().crossVectors(forward, UP);
      const move = this.inputVector(forward, right);
      const vertical = (this.held('up') ? 1 : 0) - (this.held('down') ? 1 : 0);
      if (move.lengthSq() || vertical) {
        // Speed follows the orbit distance so the keys feel the same on a 1 m part and a 200 m site.
        const distance = Math.max(1, camera.position.distanceTo(target));
        const fast = this.pressed.has('ShiftLeft') || this.pressed.has('ShiftRight') ? 3 : 1;
        const step = distance * 0.6 * this.rtsKeys.speed * fast * dt;
        move.multiplyScalar(step);
        move.y += vertical * step;
        camera.position.add(move);
        target.add(move);
        this.host.controls.update();
      }
    }
    if (this.last && this.last.equals(camera.position)) return;
    const before = camera.position.clone();
    if (this.physical && this.last) {
      const blocked = this.sweep(this.last, camera.position, RTS_CLEARANCE);
      if (blocked) camera.position.copy(blocked);
    }
    if (this.ground === 'keepHeight') {
      const ground = this.groundAt(camera.position, camera.position.y + STEP_HEIGHT);
      if (this.lastGround !== null && this.last && (this.last.x !== camera.position.x || this.last.z !== camera.position.z)) {
        const dy = ground - this.lastGround;
        camera.position.y += dy;
        target.y += dy;
      }
      this.lastGround = ground;
    }
    if (this.ground !== 'none') {
      const floor = this.groundAt(camera.position, camera.position.y + STEP_HEIGHT) + RTS_CLEARANCE;
      if (camera.position.y < floor) camera.position.y = floor;
    }
    const clamped = this.clampBounds(camera.position.clone());
    target.add(clamped.clone().sub(camera.position));
    camera.position.copy(clamped);
    if (!before.equals(camera.position)) camera.lookAt(target);
  }

  private frameFps(dt: number): void {
    const camera = this.host.camera;
    this.syncAnglesFromCamera();
    const speed = WALK_SPEED * (this.pressed.has('ShiftLeft') || this.pressed.has('ShiftRight') ? 3 : 1);
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3().crossVectors(forward, UP);
    const move = this.inputVector(forward, right).multiplyScalar(speed * dt);
    if (this.wheel) move.addScaledVector(forward, -this.wheel * 0.01);
    const vertical = (this.held('up') ? 1 : 0) - (this.held('down') ? 1 : 0);
    const from = camera.position.clone();
    const to = from.clone().add(move);
    to.y += vertical * speed * dt;
    let next = this.physical ? this.slide(from, to, EYE_HEIGHT) : to;
    const ground = this.groundAt(next, next.y - EYE_HEIGHT + STEP_HEIGHT);
    if (this.ground === 'keepHeight') {
      next.y += ground - (this.lastGround ?? ground);
      next.y = Math.max(next.y, ground + 0.2);
    } else if (this.ground === 'avoid') {
      next.y = Math.max(next.y, ground + EYE_HEIGHT);
    }
    this.lastGround = ground;
    next = this.clampBounds(next);
    camera.position.copy(next);
    this.host.controls.target.copy(next).add(this.direction());
  }

  private frameTps(dt: number): void {
    const speed = WALK_SPEED * (this.pressed.has('ShiftLeft') || this.pressed.has('ShiftRight') ? 3 : 1);
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3().crossVectors(forward, UP);
    const move = this.inputVector(forward, right).multiplyScalar(speed * dt);
    if (this.wheel) this.boom = THREE.MathUtils.clamp(this.boom * (1 + this.wheel * 0.001), 1.5, 30);
    if (move.lengthSq() > 0) {
      const from = this.pawn.clone().setY(this.pawn.y + AVATAR_HEIGHT / 2);
      const to = from.clone().add(move);
      const next = this.physical ? this.slide(from, to, AVATAR_HEIGHT / 2) : to;
      next.y = this.groundAt(next, this.pawn.y + STEP_HEIGHT);
      this.pawn.copy(this.clampBounds(next, false));
      this.avatar.rotation.y = Math.atan2(-move.x, -move.z);
    }
    this.avatar.position.copy(this.pawn);
    const pose = this.tpsPose();
    this.host.camera.position.copy(pose.position);
    this.host.controls.target.copy(pose.target);
  }

  /** Spring arm: camera sits behind the avatar and is pulled in when scene geometry is in between. */
  private tpsPose(): { position: THREE.Vector3; target: THREE.Vector3 } {
    const pivot = this.pawn.clone().setY(this.pawn.y + AVATAR_HEIGHT * 0.9);
    const back = this.direction().negate();
    let distance = this.boom;
    const hit = this.cast(pivot, back, distance);
    if (hit !== null) distance = Math.max(0.3, hit - 0.2);
    const position = pivot.clone().addScaledVector(back, distance);
    if (this.ground !== 'none') position.y = Math.max(position.y, this.groundAt(position, position.y + STEP_HEIGHT) + RTS_CLEARANCE);
    return { position, target: pivot };
  }

  /* ---------------------------------------------------------------- physics */

  private get physical(): boolean {
    return (this.collision.mode === 'profile' || this.collision.mode === 'mixed') && this.collision.collisionProfile === 'pawn';
  }
  private get bounded(): boolean {
    return (this.collision.mode === 'bounds' || this.collision.mode === 'mixed') && this.collision.customPoints.length >= 3;
  }
  /** Distance to the first visible scene surface along a ray, or null. */
  private cast(origin: THREE.Vector3, direction: THREE.Vector3, far: number): number | null {
    const graph = this.host.graph();
    if (!graph || far <= 0) return null;
    this.ray.set(origin, direction.clone().normalize());
    this.ray.near = 0;
    this.ray.far = far;
    try {
      for (const hit of graph.intersect(this.ray)) if (graph.hit(hit)) return hit.distance;
      return null;
    } finally { this.ray.far = Infinity; }
  }
  /** Height of the walkable surface under `point`, searching downward from `fromY` (floor plane y = 0 otherwise). */
  groundAt(point: THREE.Vector3, fromY: number): number {
    const top = Number.isFinite(fromY) ? fromY : 10000;
    const hit = this.cast(new THREE.Vector3(point.x, top, point.z), new THREE.Vector3(0, -1, 0), top + 1000);
    return hit === null ? 0 : top - hit;
  }
  /** Stops a straight move before it penetrates geometry; returns null when the path is free. */
  private sweep(from: THREE.Vector3, to: THREE.Vector3, radius: number): THREE.Vector3 | null {
    const delta = to.clone().sub(from);
    const length = delta.length();
    if (length < 1e-6) return null;
    const hit = this.cast(from, delta, length + radius);
    if (hit === null) return null;
    return from.clone().addScaledVector(delta.normalize(), Math.max(0, hit - radius));
  }
  /** Moves a body horizontally, sliding along walls (tests at the given heights below `from`). */
  private slide(from: THREE.Vector3, to: THREE.Vector3, bodyHalf: number): THREE.Vector3 {
    const blocked = (candidate: THREE.Vector3): boolean => {
      const move = candidate.clone().sub(from).setY(0);
      const length = move.length();
      if (length < 1e-6) return false;
      for (const offset of [0, -bodyHalf + STEP_HEIGHT]) {
        const origin = from.clone();
        origin.y += offset;
        if (this.cast(origin, move, length + BODY_RADIUS) !== null) return true;
      }
      return false;
    };
    if (!blocked(to)) return to;
    const alongX = new THREE.Vector3(to.x, to.y, from.z);
    if (!blocked(alongX)) return alongX;
    const alongZ = new THREE.Vector3(from.x, to.y, to.z);
    if (!blocked(alongZ)) return alongZ;
    return new THREE.Vector3(from.x, to.y, from.z);
  }
  /** Keeps a point inside the customPoints polygon (XZ) and, optionally, its height range. */
  private clampBounds(point: THREE.Vector3, height = true): THREE.Vector3 {
    if (!this.bounded) return point;
    const polygon = this.collision.customPoints;
    if (!inside(point.x, point.z, polygon)) {
      let best = { d: Infinity, x: point.x, z: point.z };
      for (let index = 0; index < polygon.length; index++) {
        const a = polygon[index];
        const b = polygon[(index + 1) % polygon.length];
        const abx = b[0] - a[0];
        const abz = b[2] - a[2];
        const t = THREE.MathUtils.clamp(((point.x - a[0]) * abx + (point.z - a[2]) * abz) / (abx * abx + abz * abz || 1), 0, 1);
        const x = a[0] + abx * t;
        const z = a[2] + abz * t;
        const d = (x - point.x) ** 2 + (z - point.z) ** 2;
        if (d < best.d) best = { d, x, z };
      }
      point.x = best.x;
      point.z = best.z;
    }
    if (height && this.collision.useHeightLimit) {
      const ys = polygon.map(item => item[1]);
      point.y = THREE.MathUtils.clamp(point.y, Math.min(...ys), Math.max(...ys));
    }
    return point;
  }

  /* ------------------------------------------------------------------ input */

  private direction(): THREE.Vector3 {
    return new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
  }
  /** Lets programmatic flights (focus, flyTo, setPose) re-aim the first person view. */
  private syncAnglesFromCamera(): void {
    const look = this.host.controls.target.clone().sub(this.host.camera.position);
    if (look.lengthSq() < 1e-8) return;
    look.normalize();
    this.yaw = Math.atan2(-look.x, -look.z);
    this.pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(look.y, -1, 1)), -1.5, 1.5);
  }
  private held(action: string): boolean { return [...this.pressed].some(code => KEYS[code] === action); }
  private inputVector(forward: THREE.Vector3, right: THREE.Vector3): THREE.Vector3 {
    const move = new THREE.Vector3();
    if (this.held('forward')) move.add(forward);
    if (this.held('backward')) move.sub(forward);
    if (this.held('right')) move.add(right);
    if (this.held('left')) move.sub(right);
    return move.lengthSq() ? move.normalize() : move;
  }
  private typing(): boolean {
    const active = document.activeElement;
    return Boolean(active && active !== document.body && active !== this.host.canvas && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))
      || Boolean(active && (active as HTMLElement).isContentEditable);
  }
  private onPointerDown = (event: PointerEvent) => {
    if (this.modeValue === 'RTS') return;
    this.drag = { x: event.clientX, y: event.clientY };
  };
  private onPointerMove = (event: PointerEvent) => {
    if (!this.drag || this.modeValue === 'RTS' || this.busy) return;
    const dx = event.clientX - this.drag.x;
    const dy = event.clientY - this.drag.y;
    this.drag = { x: event.clientX, y: event.clientY };
    const sensitivity = 0.003 * (this.host.controls.rotateSpeed || 1);
    if (this.modeValue === 'FPS') this.syncAnglesFromCamera();
    this.yaw -= dx * sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sensitivity, -1.5, 1.5);
    if (this.modeValue === 'FPS') this.host.controls.target.copy(this.host.camera.position).add(this.direction());
  };
  private onPointerUp = () => { this.drag = null; };
  private onWheel = (event: WheelEvent) => {
    if (this.modeValue === 'RTS') return;
    event.preventDefault();
    this.wheel += event.deltaY;
  };
  private onContextMenu = (event: MouseEvent) => { if (this.modeValue !== 'RTS') event.preventDefault(); };
  private onKeyDown = (event: KeyboardEvent) => {
    if ((this.modeValue === 'RTS' && !this.rtsKeys.enabled) || this.typing() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (KEYS[event.code] || event.code.startsWith('Shift')) {
      this.pressed.add(event.code);
      if (event.code.startsWith('Arrow') || event.code.startsWith('Page')) event.preventDefault();
    }
  };
  private onKeyUp = (event: KeyboardEvent) => { this.pressed.delete(event.code); };
  private onBlur = () => { this.pressed.clear(); this.drag = null; };

  /* ----------------------------------------------------------------- bounds */

  private updateBoundsHelper(): void {
    this.removeBoundsHelper();
    const points = this.collision.customPoints;
    if (!this.boundsVisible || points.length < 2) return;
    const ys = points.map(item => item[1]);
    const low = this.collision.useHeightLimit ? Math.min(...ys) : 0;
    const high = this.collision.useHeightLimit ? Math.max(...ys) : Math.max(5, ...ys);
    const vertices: number[] = [];
    for (let index = 0; index < points.length; index++) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      for (const y of [low, high]) vertices.push(a[0], y, a[2], b[0], y, b[2]);
      vertices.push(a[0], low, a[2], a[0], high, a[2]);
    }
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    this.boundsHelper = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#ff5a5a', depthTest: false, transparent: true, opacity: 0.9 }));
    this.boundsHelper.name = 'twin-collision-bounds';
    this.boundsHelper.renderOrder = 999;
    this.host.world.add(this.boundsHelper);
  }
  private removeBoundsHelper(): void {
    if (!this.boundsHelper) return;
    this.boundsHelper.removeFromParent();
    this.boundsHelper.geometry.dispose();
    (this.boundsHelper.material as THREE.Material).dispose();
    this.boundsHelper = null;
  }
}

function inside(x: number, z: number, polygon: Vec3[]): boolean {
  let result = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, , zi] = polygon[i];
    const [xj, , zj] = polygon[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) result = !result;
  }
  return result;
}

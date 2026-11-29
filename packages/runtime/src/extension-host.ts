import * as THREE from 'three';
import { TwinError, type NodeRef } from '@twin/contracts';

/** A long-lived piece of extension state (lights, post-processing, controllers …) that must be undone on reset. */
export interface ExtensionState { dispose?: () => void }
export type FrameCallback = (deltaSeconds: number, now: number) => void;
export type RenderOverride = (context: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; deltaSeconds: number }) => void;

export interface ExtensionHostOptions {
  world: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  lights: { sun: THREE.DirectionalLight; hemisphere: THREE.HemisphereLight };
  /** Scene root of the loaded case (null while unloaded). */
  root: () => THREE.Object3D | null;
  object: (ref: NodeRef) => THREE.Object3D;
  meshes: () => ReturnType<import('./graph.js').SceneGraph['meshes']>;
  nodes: () => Array<{ entityId: string; nodeKey: string; name: string; label?: string }>;
  target: () => THREE.Vector3;
  requestShadows: () => void;
  animations: (entityId: string) => THREE.AnimationClip[];
  paint: (ref: NodeRef, id: string, color: string | null, priority: number) => void;
}

/**
 * Controlled low-level access for case-specific function packages (customApi). Everything registered here
 * (state, frame callbacks, render override, camera ownership) is tracked and undone by reset(), which the
 * platform calls when leaving API debug, reloading a scene or disposing the viewer.
 */
export class ExtensionHost {
  /** The three.js namespace the viewer renders with; packages must use this instance, not their own copy. */
  readonly THREE = THREE;
  private readonly states = new Map<string, ExtensionState>();
  private readonly frames = new Set<FrameCallback>();
  private readonly resizers = new Set<(width: number, height: number) => void>();
  private readonly tints = new Map<string, { ref: NodeRef; id: string }>();
  private override: { owner: string; render: RenderOverride } | null = null;
  private cameraOwner: { owner: string; restore: { position: THREE.Vector3; quaternion: THREE.Quaternion; target: THREE.Vector3 } } | null = null;
  constructor(private readonly options: ExtensionHostOptions) {}

  get scene(): THREE.Scene { return this.options.world; }
  get camera(): THREE.PerspectiveCamera { return this.options.camera; }
  get renderer(): THREE.WebGLRenderer { return this.options.renderer; }
  get canvas(): HTMLCanvasElement { return this.options.renderer.domElement; }
  /** The viewer's built-in sun and sky light (packages replacing the lighting should dim them and restore on dispose). */
  get defaultLights(): { sun: THREE.DirectionalLight; hemisphere: THREE.HemisphereLight } { return this.options.lights; }
  /** Root of the loaded case models; throws E_SCENE_NOT_READY while no scene is loaded. */
  get root(): THREE.Object3D {
    const root = this.options.root();
    if (!root) throw new TwinError('E_SCENE_NOT_READY', 'No scene is loaded');
    return root;
  }
  /** three.js object of a model entity or one of its nodes (nodeKey). */
  getObject(ref: NodeRef): THREE.Object3D { return this.options.object(ref); }
  /**
   * World-space geometry of every drawn mesh of the loaded case. The viewer batches/instances meshes for speed,
   * so traversing `root` does not reach drawable geometry reliably — use this for colliders, bounds etc.
   */
  getMeshes(): Array<{ geometry: THREE.BufferGeometry; matrixWorld: THREE.Matrix4; visible: boolean; entityId: string; nodeKey?: string; name: string; material: THREE.Material; color: THREE.Color }> {
    this.root;
    return this.options.meshes();
  }
  /** World bounds of the loaded case models. */
  getBounds(): THREE.Box3 {
    const box = new THREE.Box3();
    const local = new THREE.Box3();
    for (const mesh of this.getMeshes()) {
      if (!mesh.visible) continue;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      box.union(local.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld));
    }
    return box;
  }
  /**
   * Nodes whose nodeKey, glTF node name or display name matches (exact string or RegExp), so packages can use
   * either the platform's stable nodeKey (selection / click events) or the modeller's node names.
   */
  findNodes(name: string | RegExp): Array<{ entityId: string; nodeKey: string; name: string }> {
    this.root;
    const test = typeof name === 'string' ? (value: string) => value === name : (value: string) => name.test(value);
    return this.options.nodes().filter(node => test(node.nodeKey) || test(node.name) || (node.label !== undefined && test(node.label)))
      .map(({ entityId, nodeKey, name: nodeName }) => ({ entityId, nodeKey, name: nodeName }));
  }
  /** Current orbit target (look-at point) of the viewer camera. */
  getTarget(): THREE.Vector3 { return this.options.target().clone(); }
  /** Updates node tint (null clears); id separates independent tint layers (status, alarm …), higher priority wins. */
  setNodeColor(ref: NodeRef, color: string | null, options: { id?: string; priority?: number } = {}): void {
    const id = `ext:${options.id ?? 'default'}`;
    const key = `${ref.entityId}/${ref.nodeKey ?? ''}/${id}`;
    this.options.paint(ref, id, color, options.priority ?? 50);
    if (color) this.tints.set(key, { ref: { entityId: ref.entityId, ...(ref.nodeKey ? { nodeKey: ref.nodeKey } : {}) }, id });
    else this.tints.delete(key);
  }
  /** Clears every tint of one layer (or all layers when id is omitted). */
  clearNodeColors(id?: string): void {
    for (const [key, tint] of [...this.tints]) {
      if (id !== undefined && tint.id !== `ext:${id}`) continue;
      try { this.options.paint(tint.ref, tint.id, null, 0); } catch { /* scene changed */ }
      this.tints.delete(key);
    }
  }
  /** Updates shadow maps after changing lights or visibility. */
  updateShadows(): void { this.options.requestShadows(); }
  /**
   * glTF animation clips of a model entity (shared, read-only: do not modify or dispose). Tracks bind by node name,
   * so an AnimationMixer on getObject({ entityId }) drives the entity's own instance.
   */
  getAnimations(entityId: string): THREE.AnimationClip[] { return this.options.animations(entityId); }

  /** Returns existing state under key or creates it; state survives between calls until reset/disposeState. */
  state<T extends ExtensionState>(key: string, create: () => T): T {
    const existing = this.states.get(key);
    if (existing) return existing as T;
    const created = create();
    this.states.set(key, created);
    return created;
  }
  peekState<T extends ExtensionState>(key: string): T | undefined { return this.states.get(key) as T | undefined; }
  disposeState(key: string): boolean {
    const state = this.states.get(key);
    if (!state) return false;
    this.states.delete(key);
    try { state.dispose?.(); } catch (error) { console.error(`[twin-extension] dispose ${key} failed`, error); }
    return true;
  }
  listStates(): string[] { return [...this.states.keys()]; }

  onFrame(callback: FrameCallback): () => void {
    this.frames.add(callback);
    return () => { this.frames.delete(callback); };
  }
  onResize(callback: (width: number, height: number) => void): () => void {
    this.resizers.add(callback);
    return () => { this.resizers.delete(callback); };
  }
  /** Replaces the final draw call (e.g. an EffectComposer). Only one owner at a time; null releases. */
  setRenderOverride(owner: string, render: RenderOverride | null): void {
    if (!render) { if (this.override?.owner === owner) this.override = null; return; }
    if (this.override && this.override.owner !== owner) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `Rendering is already overridden by ${this.override.owner}`);
    this.override = { owner, render };
  }
  /** Takes the camera away from the built-in navigation (first-person, cinematic …); release restores the pose. */
  acquireCamera(owner: string): void {
    if (this.cameraOwner && this.cameraOwner.owner !== owner) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `Camera is already controlled by ${this.cameraOwner.owner}`);
    if (!this.cameraOwner) this.cameraOwner = { owner, restore: { position: this.camera.position.clone(), quaternion: this.camera.quaternion.clone(), target: this.options.target().clone() } };
  }
  releaseCamera(owner: string): void {
    if (this.cameraOwner?.owner !== owner) return;
    const { restore } = this.cameraOwner;
    this.cameraOwner = null;
    this.camera.position.copy(restore.position);
    this.camera.quaternion.copy(restore.quaternion);
    this.options.target().copy(restore.target);
  }
  get cameraControlledBy(): string | null { return this.cameraOwner?.owner ?? null; }

  /** @internal called by the viewer */
  frame(deltaSeconds: number, now: number): void {
    for (const callback of this.frames) {
      try { callback(deltaSeconds, now); } catch (error) { console.error('[twin-extension] frame callback failed', error); this.frames.delete(callback); }
    }
  }
  /** @internal */
  render(deltaSeconds: number): boolean {
    if (!this.override) return false;
    try { this.override.render({ renderer: this.renderer, scene: this.scene, camera: this.camera, deltaSeconds }); return true; }
    catch (error) { console.error('[twin-extension] render override failed; falling back', error); this.override = null; return false; }
  }
  /** @internal */
  resized(width: number, height: number): void { for (const callback of this.resizers) callback(width, height); }

  /** Undoes everything extensions registered; returns the disposed state keys. */
  reset(): string[] {
    const keys = [...this.states.keys()].reverse();
    for (const key of keys) this.disposeState(key);
    this.clearNodeColors();
    this.frames.clear();
    this.resizers.clear();
    this.override = null;
    if (this.cameraOwner) this.releaseCamera(this.cameraOwner.owner);
    return keys;
  }
}

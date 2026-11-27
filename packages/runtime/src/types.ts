import type { AssetProvider, Bookmark, NodeRef, SceneDocument, Transform, TwinError, Vec3 } from '@twin/contracts';
import type { EntityEvent } from './entity/entity.js';
import type { MotionEvent } from './entity/motion-types.js';
import type { CameraModeState } from './camera-nav.js';
import type { VtkLoaderOptions } from './vtk/loader.js';

export type ViewerState = 'created' | 'loading' | 'ready' | 'failed' | 'context-lost' | 'disposed';
export interface ViewerOptions {
  container: HTMLElement;
  assets: AssetProvider;
  pixelRatio?: number;
  /**
   * Longest texture edge in pixels after decoding. `'auto'` (default): 1024, or 512 when the page URL has
   * `?gpu=compact` (the only way to enter compact mode; GPUs are not auto-detected). `'original'` disables it.
   */
  textureMaxSize?: 'auto' | 256 | 512 | 1024 | 2048 | 4096 | 'original';
  /** @deprecated No effect since 0.7.6: a context loss no longer reloads into compact mode automatically. */
  reloadOnContextLoss?: boolean;
  /**
   * Draw repeated static meshes of a model (same geometry + material, 3 or more within a 24 m cell) as one
   * InstancedMesh. Picking, node visibility, tint and outline keep working per original mesh. Default true.
   */
  autoInstancing?: boolean;
  /** Vtk entity data loading (file:// proxy endpoint, credentials). */
  vtk?: VtkLoaderOptions;
}
export interface ViewerEvents {
  'viewer.ready': { viewerId: string };
  'viewer.error': TwinError;
  'viewer.contextLost': { viewerId: string };
  'viewer.contextRestored': { viewerId: string };
  'scene.loading': { sceneId: string };
  'scene.progress': { completed: number; total: number; stage: 'download' | 'decode' | 'reveal' };
  'scene.loaded': { sceneId: string; sceneRevision: string; instanceId: string };
  /** A scene loaded with `deferReveal` is fully visible: every entity shown, shaders compiled, lights in place. */
  'scene.revealed': { sceneId: string; instanceId: string | null };
  'scene.unloaded': { viewerId: string };
  /** wdpapi OnEntityClicked; null when empty space is clicked. */
  'entity.click': EntityEvent | null;
  'entity.dblclick': EntityEvent;
  'entity.mouseenter': EntityEvent;
  /** wdpapi OnMouseOutEntity; null when the pointer leaves every entity. */
  'entity.mouseout': EntityEvent | null;
  'selection.changed': { selected: NodeRef | null; source: string };
  'entity.transformed': { entityId: string; transform: Transform };
  'camera.changed': Bookmark;
  'camera.transitionEnded': { cancelled: boolean };
  /** wdpapi SetCameraMode finished switching (RTS / FPS / TPS). */
  'camera.modeChanged': CameraModeState;
  /** camera.setCameraCuts switched the view to another authored camera (also fired once when cuts start). */
  'camera.cutChanged': { entityId: string; shot: number; nodeKey: string; timeMs: number };
  'animation.started': PlaybackState;
  'animation.finished': PlaybackState;
  'animation.cancelled': PlaybackState;
  'measurement.changed': { points: Vec3[]; distance: number | null };
  'picking.boxSelected': { rect: { x: number; y: number; width: number; height: number }; refs: NodeRef[] };
  /** A point was picked by tools.startPickPoint. */
  'tools.pointPicked': { index: number; point: Vec3 };
  /** A polyline was closed (double click / finishPolyline / end) during tools.startPickPolyline. */
  'tools.polylinePicked': { index: number; points: Vec3[] };
  /** Entity motion progress (throttled to 100 ms, plus every passed path point). */
  'motion.progress': MotionEvent;
  /** Entity motion finished all passes (loopTime) or reached the end of a non-looping path. */
  'motion.ended': MotionEvent;
}
export interface PlaybackState {
  kind: 'none' | 'clip';
  entityId: string | null;
  name: string;
  timeMs: number;
  durationMs: number;
  playing: boolean;
  rate: number;
}
export interface ViewerMetrics {
  viewerId: string; state: ViewerState; sceneRevision: string | null;
  width: number; height: number; pixelRatio: number;
  /** GPU budget in effect: 'compact' on low-end / domestic GPUs or after a context loss. */
  gpuProfile: 'standard' | 'compact'; textureMaxSize: number | null;
  averageFps: number; p95FrameMs: number;
  frames: number; drawCalls: number; triangles: number; geometries: number; textures: number;
  entities: number; parts: number; instances: number; annotations: number; listeners: number;
  coverings: number; entityListeners: number; outlineGroups: number;
  note: string;
}
export interface Annotation { id: string; entityId: string; position: Vec3 }
export interface Anchor { x: number; y: number; visible: boolean; occluded: boolean }
export interface EntityPatch {
  entityId: string;
  transform?: Transform;
  visible?: boolean;
  material?: SceneDocument['entities'][number]['material'];
}

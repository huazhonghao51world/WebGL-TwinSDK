import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import {
  AssetRefSchema, BookmarkSchema, ColorSchema, TransformSchema, Vec3Schema, TwinError, SDK_VERSION,
  parseScene, parseWith, validateSceneAssets, uuid, z,
  type AssetRef, type AssetMetadata, type Bookmark, type NodeRef, type SceneDocument, type SceneEntity, type Vec3,
} from '@twin/contracts';
import { EventBus } from './events.js';
import { ExtensionHost } from './extension-host.js';
import { TwinLog, instrumentViewer, printSignature } from './console.js';
import { loadAsset, disposeAsset, percentile, type LoadedAsset } from './assets.js';
import { resolveGpuBudget, type GpuBudget } from './gpu-budget.js';
import { PoiLayer } from './entity/poi-layer.js';

/** Light with an optional shadow (three r18x typings moved shadow to the casting light classes). */
type ShadowLight = THREE.Light & { shadow?: THREE.LightShadow };
import { SceneGraph } from './graph.js';
import { lazyMatrix, pickingRaycaster } from './picking.js';
import {
  BoxSelectFeature, CameraLimitFeature, OutlineFeature,
  type FeatureHost,
} from './features.js';
import type { BoxSelectOptions, CameraLimits, OutlineStyle } from './feature-types.js';
import { EntityManager } from './entity/manager.js';
import { EnvironmentFeature } from './environment.js';
import type { EnvironmentSettings, PostSettings, SceneWeather } from './environment-types.js';
import { PickTools } from './tools.js';
import { CameraNavigation, type CameraCollision, type CameraMode, type GroundAdaptionMode, type SetCameraModeOptions } from './camera-nav.js';
import type { PickPointOptions, PickPolylineOptions } from './tools-types.js';
import type { LocationMotion, MotionKind, MotionState, PathMotion, RotationMotion, ScaleMotion, SelfRotationMotion } from './entity/motion-types.js';
import { Entity, type EntityEvent } from './entity/entity.js';
import type { CoveringType } from './entity/schema.js';
import { configureVtkLoader } from './vtk/loader.js';
import {
  listNodeCameras, resolveShotCamera, shotIndexAt,
  type CameraCutsOptions, type CameraCutsState, type NodeCameraInfo, type ResolvedNodeCamera,
} from './node-camera.js';
import type {
  Anchor, Annotation, EntityPatch, PlaybackState, ViewerEvents, ViewerMetrics, ViewerOptions, ViewerState,
} from './types.js';

interface Transition {
  start: number; duration: number; fromPosition: THREE.Vector3; fromTarget: THREE.Vector3;
  toPosition: THREE.Vector3; toTarget: THREE.Vector3; resolve: () => void; reject: (error: TwinError) => void;
}
interface Playback {
  state: PlaybackState;
  loop: boolean;
  mixer: THREE.AnimationMixer | null;
  action: THREE.AnimationAction | null;
}
const emptyPlayback = (): Playback => ({
  state: { kind: 'none', entityId: null, name: '', timeMs: 0, durationMs: 0, playing: false, rate: 1 },
  loop: false, mixer: null, action: null,
});
function abortError(): TwinError { return new TwinError('E_OPERATION_CANCELLED', 'Operation was cancelled'); }
/** Hover picks run only after the pointer and the camera have been still this long. */
const HOVER_SETTLE_MS = 150;
function toVec3(value: THREE.Vector3): Vec3 { return [value.x, value.y, value.z]; }
/** Screen-size label for the distance measurement (main value + secondary line). */
function measurementLabel(text: string, sub: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const scale = 2;
  const font = `600 ${15 * scale}px "PingFang SC","Microsoft YaHei",sans-serif`;
  const subFont = `400 ${11 * scale}px "PingFang SC","Microsoft YaHei",sans-serif`;
  const context = canvas.getContext('2d')!;
  context.font = font;
  const width = context.measureText(text).width;
  context.font = subFont;
  canvas.width = Math.ceil(Math.max(width, context.measureText(sub).width) + 24 * scale);
  canvas.height = 46 * scale;
  context.fillStyle = 'rgba(15, 20, 28, 0.86)';
  context.strokeStyle = '#ffe49c';
  context.lineWidth = 1.5 * scale;
  context.beginPath();
  context.roundRect(scale, scale, canvas.width - 2 * scale, canvas.height - 2 * scale, 6 * scale);
  context.fill();
  context.stroke();
  context.textAlign = 'center';
  context.fillStyle = '#ffe49c';
  context.font = font;
  context.fillText(text, canvas.width / 2, 20 * scale);
  context.fillStyle = 'rgba(226, 232, 240, 0.8)';
  context.font = subFont;
  context.fillText(sub, canvas.width / 2, 37 * scale);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, sizeAttenuation: false }));
  sprite.scale.set(canvas.width * 0.0003, canvas.height * 0.0003, 1);
  sprite.center.set(0.5, -0.25);
  sprite.renderOrder = 1000;
  return sprite;
}

export class TwinViewer {
  readonly viewerId = uuid();
  readonly events = new EventBus<ViewerEvents>();
  private state: ViewerState = 'created';
  private readonly renderer: THREE.WebGLRenderer;
  private readonly world = new THREE.Scene();
  private readonly viewCamera = new THREE.PerspectiveCamera(45, 1, 0.05, 3000);
  private readonly controls: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly resizeObserver: ResizeObserver;
  private readonly ray = pickingRaycaster();
  private readonly helpers: THREE.Object3D[] = [];
  private readonly selectionBox = new THREE.Box3Helper(new THREE.Box3(), '#ffdb92');
  private graph: SceneGraph | null = null;
  private document: SceneDocument | null = null;
  /** Identifies one successful scene load; regenerated on every (re)load, null while unloaded. */
  private instanceId: string | null = null;
  private loadedAssets = new Map<string, LoadedAsset>();
  private loader: AbortController | null = null;
  private loadGeneration = 0;
  private selected: NodeRef | null = null;
  private transition: Transition | null = null;
  private playback = emptyPlayback();
  private cuts: {
    entityId: string; matchFov: boolean; active: number;
    shots: Array<{ camera: string; fromMs: number; nodeKey: string; object: THREE.PerspectiveCamera }>;
    restore: { position: THREE.Vector3; target: THREE.Vector3; fov: number };
  } | null = null;
  private pointerStart: { x: number; y: number } | null = null;
  private hoverTimer = 0;
  private hoverPoint: { x: number; y: number } | null = null;
  private cameraMovedAt = 0;
  private readonly lastCameraMatrix = new THREE.Matrix4();
  private lastCameraEvent = 0;
  private lastFrame = 0;
  private frameTimes: number[] = [];
  private totalFrames = 0;
  private frameWaiters: Array<{ resolve: () => void; reject: (error: TwinError) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private annotationsList: Annotation[] = [];
  private pointCloud: THREE.Points | null = null;
  private measurementEnabled = false;
  private measurePoints: Vec3[] = [];
  private measureVisual: THREE.Group | null = null;
  private contextLost = false;
  private hiddenUntilReveal = false;
  private revealing = false;
  private revealPromise: Promise<void> | null = null;
  /** Asset keys in the order their download + decode finished (for the progressive reveal). */
  private assetArrival: string[] = [];
  private shadowPolicyOwned = false;
  private shadowSignature = Number.NaN;
  private lastShadowAt = 0;
  private shadowPending = false;
  private readonly gpuBudget: GpuBudget;
  private mutationVersion = 0;
  private outlineFx!: OutlineFeature;
  private limitFx!: CameraLimitFeature;
  private boxFx!: BoxSelectFeature;
  private entityFx!: EntityManager;
  private overlayLayer!: HTMLDivElement;
  private preserveCoverings = false;
  private hoverEntity: Entity | null = null;
  private hemisphere!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private envFx!: EnvironmentFeature;
  private toolsFx!: PickTools;
  private navFx!: CameraNavigation;
  private follow: { entity: Entity; last: THREE.Vector3 } | null = null;
  private startPose: Bookmark | null = null;
  private selectionStyle: { mode: 'outline' | 'box'; color: string } = { mode: 'outline', color: '#ffb020' };
  /** Controlled low-level access for case-specific function packages (customApi); reset on scene reload / dispose. */
  readonly extensions!: ExtensionHost;

  constructor(private readonly options: ViewerOptions) {
    if (!(options.container instanceof HTMLElement)) throw new TwinError('E_INVALID_ARGUMENT', 'A Viewer container is required');
    if (options.vtk) configureVtkLoader(options.vtk);
    this.gpuBudget = resolveGpuBudget(options.textureMaxSize ?? 'auto');
    const compact = this.gpuBudget.profile === 'compact';
    if (compact) TwinLog.warn(`低显存模式：贴图最长边 ${this.gpuBudget.textureMaxSize}px，关闭抗锯齿，像素比 ≤ 1（${this.gpuBudget.reason}）`);
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: !compact, alpha: false, powerPreference: 'high-performance' });
    } catch (error) {
      throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'WebGL2 initialization failed', error instanceof Error ? error.message : String(error));
    }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    // three r182+ removed PCFSoftShadowMap (falls back to PCF with a warning); PCF matches the scene team's workbench.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;
    this.renderer.setPixelRatio(this.budgetPixelRatio(parseWith(z.number().min(0.5).max(2), options.pixelRatio ?? 1)));
    this.renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline:none';
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', 'Industrial three-dimensional scene');
    options.container.appendChild(this.renderer.domElement);
    this.world.background = new THREE.Color('#101c2c');
    // World matrices are updated once per frame in renderFrame (batches need them before the render call).
    this.world.matrixWorldAutoUpdate = false;
    // [native-three 0.5.6] 惰性矩阵更新已注释。
    // lazyMatrix(this.world);
    this.viewCamera.position.set(9, 7, 12);
    this.controls = new OrbitControls(this.viewCamera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.minDistance = 0.15;
    this.controls.maxDistance = 1500;
    this.controls.target.set(0, 0.7, 0);
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener('start', this.onControlsStart);
    this.controls.addEventListener('change', this.onCameraChange);
    this.gizmo = new TransformControls(this.viewCamera, this.renderer.domElement);
    this.gizmo.setSpace('local');
    this.gizmo.addEventListener('dragging-changed', this.onGizmoDragging);
    this.gizmo.addEventListener('objectChange', this.onGizmoObjectChange);
    this.gizmo.addEventListener('mouseUp', this.onGizmoEnd);
    this.world.add(this.gizmo.getHelper());
    const hemisphere = new THREE.HemisphereLight('#d1ebff', '#263142', 2.8);
    const sun = new THREE.DirectionalLight('#fff1d4', 4);
    sun.position.set(6, 12, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, far: 40 });
    sun.shadow.bias = -0.0005;
    this.world.add(hemisphere, sun);
    this.hemisphere = hemisphere;
    this.sunLight = sun;
    this.extensions = new ExtensionHost({
      world: this.world, camera: this.viewCamera, renderer: this.renderer, lights: { sun, hemisphere },
      root: () => (this.state === 'ready' ? this.graph?.root ?? null : null),
      object: ref => {
        const graph = this.ready();
        if (!this.document?.entities.some(entity => entity.entityId === ref.entityId)) throw new TwinError('E_ENTITY_NOT_FOUND', `Entity ${ref.entityId} does not exist`);
        return ref.nodeKey ? graph.part({ entityId: ref.entityId, nodeKey: ref.nodeKey }).node : graph.entity(ref.entityId).root;
      },
      target: () => this.controls.target,
      meshes: () => this.ready().meshes(),
      nodes: () => {
        this.ready();
        const result: Array<{ entityId: string; nodeKey: string; name: string; label?: string }> = [];
        for (const entity of this.document?.entities || []) {
          const asset = entity.assetRef && this.loadedAssets.get(`${entity.assetRef.assetId}@${entity.assetRef.assetRevision}`);
          for (const node of asset ? asset.metadata.nodes : []) result.push({ entityId: entity.entityId, nodeKey: node.nodeKey, name: node.nodeName, label: node.name });
        }
        return result;
      },
      // Throttled with the graph's own changes (updateShadowPolicy): extensions that move casters call this every frame.
      requestShadows: () => { if (this.shadowPolicyOwned) this.shadowPending = true; else this.renderer.shadowMap.needsUpdate = true; },
      animations: entityId => {
        this.ready();
        const entity = this.document?.entities.find(item => item.entityId === entityId);
        const asset = entity?.assetRef && this.loadedAssets.get(`${entity.assetRef.assetId}@${entity.assetRef.assetRevision}`);
        return asset ? asset.gltf.animations : [];
      },
      paint: (ref, id, color, priority) => {
        const graph = this.ready();
        if (color) graph.setState(ref, { id, color, priority }); else graph.clearState(ref, id);
      },
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(250, 250), new THREE.MeshStandardMaterial({ color: '#142236', roughness: 0.95, metalness: 0 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    floor.receiveShadow = true;
    const grid = new THREE.GridHelper(160, 80, '#3a566c', '#23364b');
    grid.position.y = -0.01;
    this.helpers.push(floor, grid);
    this.world.add(...this.helpers, this.selectionBox);
    this.selectionBox.visible = false;
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('dblclick', this.onDoubleClick);
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    const host: FeatureHost = {
      world: this.world, camera: this.viewCamera, controls: this.controls, renderer: this.renderer, container: options.container,
      graph: () => this.ready(), peekGraph: () => (this.state === 'ready' ? this.graph : null),
      compact: () => this.gpuBudget.profile === 'compact',
      occluded: (point, ref) => this.isOccluded(point, ref),
      emit: (name, event) => this.events.emit(name, event),
    };
    this.outlineFx = new OutlineFeature(host);
    this.overlayLayer = document.createElement('div');
    this.overlayLayer.className = 'twin-overlay-layer';
    this.overlayLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:2';
    if (getComputedStyle(options.container).position === 'static') options.container.style.position = 'relative';
    options.container.appendChild(this.overlayLayer);
    this.limitFx = new CameraLimitFeature(this.controls);
    this.boxFx = new BoxSelectFeature(host, () => this.overlayLayer);
    PoiLayer.forceCpuMips = this.gpuBudget.profile === 'compact';
    this.entityFx = new EntityManager({
      world: this.world, camera: this.viewCamera, renderer: this.renderer, layer: this.overlayLayer,
      graph: () => this.ready(), peekGraph: () => (this.state === 'ready' ? this.graph : null),
      document: () => { this.ready(); return this.document!; },
      patchModels: patches => { this.updateEntities(patches.map(({ entityId, patch }) => ({ entityId, ...patch }) as EntityPatch)); },
      reload: document => this.reloadPreservingRuntime(document),
      setOutlines: groups => this.applyEntityOutlines(groups),
      setHighlight: (entityId, color) => {
        if (!this.graph) return;
        if (color) this.graph.setState({ entityId }, { id: 'entity-highlight', color, priority: 100 });
        else this.graph.clearState({ entityId }, 'entity-highlight');
      },
      emit: (name, event) => this.events.emit(name as keyof ViewerEvents, event as never),
    });
    this.envFx = new EnvironmentFeature({
      world: this.world, renderer: this.renderer, camera: this.viewCamera, hemisphere: this.hemisphere, sun: this.sunLight,
      setPost: settings => this.outlineFx.setPost(settings),
    });
    this.toolsFx = new PickTools({
      world: this.world, layer: this.overlayLayer, camera: this.viewCamera,
      viewport: () => { const size = this.renderer.getSize(new THREE.Vector2()); return { width: size.x, height: size.y }; },
      pick: (clientX, clientY, mode) => this.worldPoint(clientX, clientY, mode),
      emit: (name, payload) => this.events.emit(name, payload as never),
    });
    window.addEventListener('keydown', this.onKeyDown);
    this.navFx = new CameraNavigation({
      world: this.world, camera: this.viewCamera, controls: this.controls, canvas: this.renderer.domElement,
      graph: () => (this.state === 'ready' ? this.graph : null),
      transition: (position, target, durationMs) => this.beginTransition(position, target, durationMs),
      leaveOrbit: () => { this.controls.autoRotate = false; this.follow = null; this.haltControls(); },
      emit: state => this.events.emit('camera.modeChanged', state),
    });
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(options.container);
    this.resize();
    this.renderer.setAnimationLoop(this.frame);
    queueMicrotask(() => { if (this.state !== 'disposed') this.events.emit('viewer.ready', { viewerId: this.viewerId }); });
  }

  getState(): ViewerState { return this.state; }
  getCapabilities() {
    return {
      version: SDK_VERSION, renderer: 'three-webgl2', threeRevision: THREE.REVISION, coordinates: 'right-handed Y-up, metres; entity rotation XYZ radians',
      available: ['models.glb', 'stable-node-ids', 'instances.rigid', 'camera', 'selection', 'industrial.explode',
        'animations.clip', 'clipping.plane', 'measurement.distance', 'authoring.gizmo', 'entities.wdpapi-style',
        'covering.Poi', 'covering.Window', 'covering.Range', 'covering.Path', 'covering.Parabola', 'covering.Text3D', 'covering.HeatMap',
        'covering.HighlightArea', 'covering.Vtk', 'covering.Fire', 'entity.outline', 'entity.highlight', 'camera.limits', 'camera.follow', 'camera.selfRotate', 'viewport.capture', 'picking.box',
        'tools.pickPoint', 'tools.pickPolyline', 'environment', 'motion.keyframes', 'motion.path'],
      unavailable: ['webgl1', 'cad-conversion', 'draco', 'meshopt', 'ktx2', 'clipping.solid-cap', 'physics', 'gis'],
      limits: { maxEntities: 10000, maxTransformNodes: 100000, maxCoverings: 20000 },
    };
  }
  private alive(): void {
    if (this.state === 'disposed') throw new TwinError('E_VIEWER_DISPOSED', 'Viewer has been disposed');
  }
  private budgetPixelRatio(ratio: number): number {
    return this.gpuBudget.profile === 'compact' ? Math.min(ratio, 1) : ratio;
  }
  private ready(allowContextLost = false): SceneGraph {
    this.alive();
    if (this.contextLost && !allowContextLost) throw new TwinError('E_CONTEXT_LOST', 'WebGL context is lost');
    if (!this.graph || !this.document || (this.state !== 'ready' && !(allowContextLost && this.contextLost))) {
      throw new TwinError('E_SCENE_NOT_READY', 'Load a scene before using this operation');
    }
    return this.graph;
  }
  private report(error: unknown): TwinError {
    const failure = error instanceof TwinError ? error : new TwinError('E_ASSET_LOAD_FAILED', error instanceof Error ? error.message : String(error));
    this.events.emit('viewer.error', failure);
    return failure;
  }
  readonly scene = {
    /**
     * Loads a scene document. `preserveRuntime: true` swaps in a new revision of the same scene while keeping
     * business-added coverings, runtime state and the current camera pose (used by delivery auto-update).
     */
    load: (document: SceneDocument, options?: { signal?: AbortSignal; preserveRuntime?: boolean; deferReveal?: boolean }) =>
      options?.preserveRuntime && this.document
        ? this.reloadPreservingRuntime(document, options.signal, options.deferReveal)
        : this.loadScene(document, options?.signal, options?.deferReveal),
    /**
     * Shows a scene loaded with `deferReveal: true`. Compiles every material with the final lights first
     * (KHR_parallel_shader_compile when available, off the render loop), so the first visible frame does not
     * compile hundreds of shader programs at once — weak / domestic GPUs time out on that frame.
     */
    reveal: (): Promise<void> => this.revealScene(),
    /** False only while a scene loaded with `deferReveal` is waiting for `reveal()` (or still being revealed). */
    isRevealed: (): boolean => !this.hiddenUntilReveal && !this.revealing,
    registerAsset: async (reference: AssetRef): Promise<void> => {
      this.ready();
      const ref = parseWith(AssetRefSchema, reference);
      const document = structuredClone(this.document!);
      const existing = document.assets.find(asset => asset.assetId === ref.assetId && asset.assetRevision === ref.assetRevision);
      if (existing) {
        if (existing.contentHash !== ref.contentHash || existing.metadataHash !== ref.metadataHash) {
          throw new TwinError('E_INVALID_ARGUMENT', 'Asset revision is already registered with different content hashes');
        }
        return;
      }
      document.assets.push(ref);
      await this.reloadPreservingRuntime(document);
    },
    unload: () => { this.alive(); this.loadGeneration++; this.loader?.abort(); this.clearScene(); this.state = this.contextLost ? 'context-lost' : 'created'; },
    getDocument: (): SceneDocument => { this.ready(true); return structuredClone(this.document!); },
    getRevision: (): string | null => this.document?.sceneRevision || null,
    /**
     * Applies a new revision of the loaded document in place when its structure is unchanged
     * (same entities, hierarchy, assets and render batches): transforms, visibility, colours, names,
     * bookmarks, environment and semantics. Returns false when a full `load` is required.
     */
    patch: (raw: SceneDocument): boolean => {
      const graph = this.ready();
      const current = this.document!;
      const next = parseScene(raw);
      const assetKey = (doc: SceneDocument) => doc.assets.map(asset => `${asset.assetId}@${asset.assetRevision}:${asset.contentHash}:${asset.metadataHash}`).sort().join('|');
      if (next.sceneId !== current.sceneId || next.entities.length !== current.entities.length || assetKey(next) !== assetKey(current)) return false;
      const before = new Map(current.entities.map(entity => [entity.entityId, entity]));
      for (const entity of next.entities) {
        const old = before.get(entity.entityId);
        if (!old || old.kind !== entity.kind || old.parentId !== entity.parentId || old.renderMode !== entity.renderMode ||
          old.assetRef?.assetId !== entity.assetRef?.assetId || old.assetRef?.assetRevision !== entity.assetRef?.assetRevision ||
          old.material.metalness !== entity.material.metalness || old.material.roughness !== entity.material.roughness) return false;
      }
      if (next.semantics) validateSceneAssets(next, new Map([...this.loadedAssets].map(([key, asset]) => [key, asset.metadata])));
      graph.updateDefinitions(next);
      this.document = next;
      this.world.background = new THREE.Color(next.environment.background);
      for (const helper of this.helpers) helper.visible = next.environment.ground;
      this.entityFx.syncModels(next);
      this.syncOutlines();
      return true;
    },
    /** Scene instance id of the current load (changes on every reload, also of the same revision). */
    getInstanceId: (): string | null => this.instanceId,
    /**
     * A model entity's own colours (case-document colour override, else the asset material colours) weighted by
     * vertex count; textured materials without a tint are skipped and highlight styles are ignored. Used e.g. to
     * find "the blue devices".
     */
    getRenderedColors: (entityId: string): Array<{ color: string; weight: number }> => {
      const graph = this.ready(true);
      const render = graph.entity(parseWith(z.string().min(1), entityId));
      // Batched draws are detached from the scene tree and share a white batch material, so read the per-draw
      // asset colour recorded before batching instead of traversing the scene. The case document's material colour
      // override wins (as when rendering); transient highlight styles are ignored 鈥?this is the device's own colour.
      const override = render.definition.material.color ? new THREE.Color(render.definition.material.color) : null;
      const weights = new Map<string, number>();
      for (const draw of render.draws) {
        const material = (draw.sourceMaterial || (Array.isArray(draw.source.material) ? draw.source.material[0] : draw.source.material)) as THREE.Material & { map?: THREE.Texture | null };
        if (!override && material?.map && draw.originalColor.getHex() === 0xffffff) continue;
        const hex = `#${(override || draw.originalColor).getHexString()}`;
        weights.set(hex, (weights.get(hex) || 0) + (draw.source.geometry?.attributes?.position?.count || 1));
      }
      return [...weights.entries()].map(([color, weight]) => ({ color, weight })).sort((a, b) => b.weight - a.weight);
    },
    /** Names of the animation clips carried by a model entity's asset (playable with animations.playClip). */
    getClipNames: (entityId: string): string[] => {
      this.ready(true);
      const entity = this.document!.entities.find(item => item.entityId === entityId);
      if (!entity?.assetRef) return [];
      const asset = this.loadedAssets.get(`${entity.assetRef.assetId}@${entity.assetRef.assetRevision}`);
      return asset ? asset.metadata.clips.map(clip => clip.name) : [];
    },
    /** wdpapi Scene.Add: entity instances or `{ type, ...options }` JSON; resolves with the added entities. */
    add: async (items: Entity | Record<string, unknown> | Array<Entity | Record<string, unknown>>) => {
      const list = Array.isArray(items) ? items : [items];
      return this.entityFx.add(list as Array<Entity | ({ type: string } & Record<string, unknown>)>);
    },
    /** wdpapi Scene.Create(defaultParam, batchParams). */
    create: (defaults: { type: string } & Record<string, unknown>, batch: Array<Record<string, unknown>>) => this.entityFx.create(defaults, batch),
    /** wdpapi Scene.Creates(jsonData[]). */
    creates: (list: Array<{ type: string } & Record<string, unknown>>) => this.entityFx.add(list),
    getAll: () => { this.ready(true); return this.entityFx.all(); },
    getByEids: (eids: string[]) => { this.ready(true); return this.entityFx.getByEids(eids); },
    getByCustomId: (customIds: string[]) => { this.ready(true); return this.entityFx.getByCustomId(customIds); },
    getByEntityName: (names: string[]) => { this.ready(true); return this.entityFx.getByEntityName(names); },
    getByTypes: (types: string[]) => { this.ready(true); return this.entityFx.getByTypes(types); },
    getTypesByEids: (eids: string[]) => { this.ready(true); return this.entityFx.getTypesByEids(eids); },
    update: (entities: Array<Entity | string>, patch: Record<string, unknown>) => this.entityFx.update(entities, patch),
    updates: (items: Array<{ entity: Entity | string; data: Record<string, unknown> }>) => this.entityFx.updates(items),
    updateByCustomId: (customIds: string[], patch: Record<string, unknown>) => this.entityFx.updateByCustomId(customIds, patch),
    updateByCustomIds: (items: Array<{ customId: string } & Record<string, unknown>>) => this.entityFx.updateByCustomIds(items),
    updateByEntityName: (names: string[], patch: Record<string, unknown>) => this.entityFx.updateByEntityName(names, patch),
    updateByEntityNames: (items: Array<{ entityName: string } & Record<string, unknown>>) => this.entityFx.updateByEntityNames(items),
    delete: (entities: Array<Entity | string>) => this.entityFx.delete(entities),
    clearByEids: (eids: string[]) => this.entityFx.clearByEids(eids),
    clearByCustomId: (customIds: string[]) => this.entityFx.clearByCustomId(customIds),
    clearByEntityName: (names: string[]) => this.entityFx.clearByEntityName(names),
    clearByTypes: (types: string[]) => this.entityFx.clearByTypes(types),
    /** wdpapi Scene.Clear(entityTypesToIgnore): removes every entity except the ignored types. */
    clear: (typesToIgnore: string[] = []) => this.entityFx.clear(typesToIgnore),
    setLocation: (entities: Array<Entity | string>, location: Vec3) => this.entityFx.setLocation(entities, location),
    setLocations: (items: Array<{ entity: Entity | string; location: Vec3 }>) => this.entityFx.setLocations(items),
    setRotator: (entities: Array<Entity | string>, rotator: { pitch?: number; yaw?: number; roll?: number }) => this.entityFx.setRotator(entities, rotator),
    setScale3d: (entities: Array<Entity | string>, scale3d: Vec3) => this.entityFx.setScale3d(entities, scale3d),
    setVisible: (entities: Array<Entity | string>, bVisible = true) => this.entityFx.setVisible(entities, bVisible),
    setLocked: (entities: Array<Entity | string>, bLocked = true) => this.entityFx.setLocked(entities, bLocked),
    setEntityOutline: (options: { entities: Array<Entity | string>; bOutline?: boolean; color?: string; bCanbeOccluded?: boolean }) => {
      const { entities, ...style } = options || ({ entities: [] } as never);
      this.entityFx.outline(entities, style);
    },
    setEntityHighlight: (options: { entities: Array<Entity | string>; bHighlight?: boolean; color?: string }) => {
      const { entities, ...style } = options || ({ entities: [] } as never);
      this.entityFx.highlight(entities, style);
    },
    getBoundingBox: (entities: Array<Entity | string>) => { this.ready(); return this.entityFx.getBoundingBox(entities); },
    /** wdpapi Scene.Covering: covering-only queries and clears. */
    covering: {
      get: (type?: CoveringType) => { this.ready(true); return this.entityFx.coveringsOf(type); },
      clear: () => this.entityFx.clearByTypes(['Poi', 'Window', 'Range', 'Path', 'Parabola', 'Text3D', 'HeatMap', 'HighlightArea', 'Vtk', 'Fire']),
      clearByTypes: (types: CoveringType[]) => this.entityFx.clearByTypes(types),
    },
  };
  private async loadScene(raw: SceneDocument, signal?: AbortSignal, deferReveal = false): Promise<void> {
    this.alive();
    const document = parseScene(raw);
    if (signal?.aborted) throw abortError();
    if (this.contextLost) throw new TwinError('E_CONTEXT_LOST', 'Restore WebGL before loading a scene');
    const generation = ++this.loadGeneration;
    this.loader?.abort();
    this.clearScene(abortError(), this.preserveCoverings);
    this.state = 'loading';
    this.renderer.setAnimationLoop(this.frame);
    this.events.emit('scene.loading', { sceneId: document.sceneId });
    const controller = new AbortController();
    this.loader = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const loaded = new Map<string, LoadedAsset>();
    let candidate: SceneGraph | null = null;
    let installed = false;
    try {
      // All assets download and decode in parallel (like the scene team's workbench); texture decodes share one
      // bounded queue. The completion order is kept: a progressive reveal shows entities in that order.
      let completed = 0;
      const total = document.assets.length;
      this.events.emit('scene.progress', { completed: 0, total, stage: 'download' });
      const arrival: string[] = [];
      await Promise.all(document.assets.map(async ref => {
        const key = `${ref.assetId}@${ref.assetRevision}`;
        const asset = await loadAsset(ref, this.options.assets, controller.signal, this.gpuBudget.textureMaxSize);
        loaded.set(key, asset);
        arrival.push(key);
        this.events.emit('scene.progress', { completed: ++completed, total, stage: 'decode' });
      }));
      this.assetArrival = arrival;
      if (controller.signal.aborted || generation !== this.loadGeneration) throw abortError();
      const metadata = new Map<string, AssetMetadata>();
      const nodeCounts = new Map<string, number>();
      for (const [key, asset] of loaded) {
        metadata.set(key, asset.metadata);
        let count = 0;
        asset.gltf.scene.traverse(() => count++);
        nodeCounts.set(key, count);
      }
      validateSceneAssets(document, metadata);
      const nodeCount = document.entities.reduce((sum, entity) => sum + (entity.assetRef ? nodeCounts.get(`${entity.assetRef.assetId}@${entity.assetRef.assetRevision}`) || 0 : 1), 0);
      if (nodeCount > 100000) throw new TwinError('E_QUEUE_LIMIT', 'Scene exceeds the P0 transform-node budget');
      candidate = new SceneGraph(document, loaded, { autoInstancing: this.options.autoInstancing });
      if (controller.signal.aborted || generation !== this.loadGeneration) throw abortError();
      this.graph = candidate;
      candidate = null;
      this.loadedAssets = loaded;
      installed = true;
      this.document = document;
      this.world.add(this.graph.root);
      this.graph.root.visible = !deferReveal;
      this.hiddenUntilReveal = deferReveal;
      this.world.background = new THREE.Color(document.environment.background);
      for (const helper of this.helpers) helper.visible = document.environment.ground;
      this.renderer.shadowMap.enabled = document.entities.length < 100;
      const bookmark = document.bookmarks[0];
      if (bookmark) this.setPose(bookmark);
      this.state = 'ready';
      this.entityFx.syncModels(document);
      this.syncOutlines();
      if (!this.preserveCoverings) this.startPose = this.camera.getPose();
      this.diagnostics.reset();
      await this.whenFrameRendered();
      if (generation !== this.loadGeneration) throw abortError();
      this.instanceId = `scene-run-${uuid()}`;
      this.events.emit('scene.loaded', { sceneId: document.sceneId, sceneRevision: document.sceneRevision, instanceId: this.instanceId });
    } catch (error) {
      candidate?.dispose();
      if (!installed) for (const asset of loaded.values()) disposeAsset(asset.gltf);
      if (generation === this.loadGeneration && this.getState() !== 'disposed') {
        this.clearScene();
        this.state = this.contextLost ? 'context-lost' : 'failed';
      }
      if (controller.signal.aborted || generation !== this.loadGeneration) throw abortError();
      throw this.report(error);
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (this.loader === controller) this.loader = null;
    }
  }
  private clearScene(reason = abortError(), keepRuntime = false): void {
    if (!keepRuntime) this.extensions?.reset();
    this.cancelTransition();
    this.stopPlayback();
    this.releaseCameraCuts(false);
    this.gizmo.detach();
    this.graph?.dispose();
    this.graph = null;
    for (const asset of this.loadedAssets.values()) disposeAsset(asset.gltf);
    this.loadedAssets = new Map();
    this.document = null;
    this.instanceId = null;
    this.selected = null;
    this.selectionBox.visible = false;
    this.clearAnnotations();
    this.clearMeasurement();
    this.boxFx.cancel();
    this.outlineFx.clear(true);
    this.selectionOutlined = false;
    this.hoverEntity = null;
    this.toolsFx.end();
    this.follow = null;
    if (!keepRuntime) { this.entityFx.motion.clear(); this.entityFx.disposeCoverings(); this.entityFx.clearStyles(); this.entityFx.syncModels(null); this.envFx.reset(); }
    else this.entityFx.motion.prune();
    this.renderer.clippingPlanes = [];
    this.rejectFrames(reason);
    this.events.emit('scene.unloaded', { viewerId: this.viewerId });
  }

  private updateEntities(patches: EntityPatch[]) {
    const graph = this.ready();
    const patchSchema = z.array(z.object({
      entityId: z.string(), transform: TransformSchema.optional(), visible: z.boolean().optional(),
      material: z.object({ color: ColorSchema.optional(), metalness: z.number().min(0).max(1).optional(), roughness: z.number().min(0).max(1).optional() }).strict().optional(),
    }).strict()).max(10000);
    const parsed = parseWith(patchSchema, patches);
    const next = this.scene.getDocument();
    for (const patch of parsed) {
      const current = graph.entity(patch.entityId).definition;
      if (current.renderMode === 'instanced' && patch.material &&
          (patch.material.metalness !== undefined || patch.material.roughness !== undefined)) {
        throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Reload the scene to re-batch instanced PBR overrides');
      }
      const index = next.entities.findIndex(entity => entity.entityId === patch.entityId);
      next.entities[index] = { ...next.entities[index], ...patch };
    }
    const document = parseScene(next);
    graph.updateDefinitions(document);
    this.document = document;
    this.syncOutlines();
    return { requestId: uuid(), mutationVersion: ++this.mutationVersion };
  }
  readonly hierarchy = {
    getTree: () => this.scene.getDocument().entities.map(entity => ({
      ...entity, nodes: [...this.ready(true).entity(entity.entityId).parts.values()].map(part => structuredClone(part.metadata)),
    })),
    getNodes: (entityId: string) => [...this.ready(true).entity(entityId).parts.values()].map(part => structuredClone(part.metadata)),
    /** Shows / hides semantic nodes for this session only (not written to the scene document). */
    setNodeVisible: (refs: Array<Required<NodeRef>>, visible: boolean) => {
      const graph = this.ready();
      const parsed = parseWith(z.array(z.object({ entityId: z.string().min(1), nodeKey: z.string().min(1) }).strict()).max(20000), refs);
      for (const ref of parsed) graph.part(ref);
      for (const ref of parsed) graph.setPartVisible(ref, parseWith(z.boolean(), visible));
      this.syncOutlines();
    },
    getHiddenNodes: (): Array<Required<NodeRef>> => this.ready(true).hiddenParts(),
    showAllNodes: () => {
      const graph = this.ready();
      for (const ref of graph.hiddenParts()) graph.setPartVisible(ref, true);
      this.syncOutlines();
    },
  };
  readonly selection = {
    set: (selected: NodeRef | null, source = 'api') => {
      const graph = this.ready();
      if (selected) {
        graph.entity(selected.entityId);
        if (selected.nodeKey) graph.part({ entityId: selected.entityId, nodeKey: selected.nodeKey });
      }
      if (this.selected?.entityId === selected?.entityId && this.selected?.nodeKey === selected?.nodeKey) return;
      this.selected = selected ? { ...selected } : null;
      this.syncOutlines();
      this.events.emit('selection.changed', { selected: this.selected ? { ...this.selected } : null, source });
    },
    get: (): NodeRef | null => this.selected ? { ...this.selected } : null,
    clear: () => this.selection.set(null),
    isolate: (entityId: string | null) => { this.ready().isolate(entityId); this.syncOutlines(); },
    /** Selection highlight: GPU outline (default) or bounding box. Instanced entities always use the box. */
    setStyle: (style: { mode?: 'outline' | 'box'; color?: string }) => {
      this.alive();
      const parsed = parseWith(z.object({ mode: z.enum(['outline', 'box']).optional(), color: ColorSchema.optional() }).strict(), style);
      this.selectionStyle = { ...this.selectionStyle, ...parsed };
      (this.selectionBox.material as THREE.LineBasicMaterial).color.set(this.selectionStyle.color);
      this.syncOutlines();
    },
    getStyle: () => ({ ...this.selectionStyle }),
    /** Restores the default selection highlight (GPU outline, #ffb020). */
    resetStyle: () => this.selection.setStyle({ mode: 'outline', color: '#ffb020' }),
  };
  readonly outline = {
    set: (id: string, refs: NodeRef[], style?: OutlineStyle) => { this.outlineFx.set(id, refs, style); },
    remove: (id: string) => { this.alive(); this.outlineFx.remove(id); },
    clear: () => { this.alive(); this.outlineFx.clear(); },
    list: () => this.outlineFx.list(),
  };
  private selectionOutlined = false;
  private syncOutlines(): void {
    this.outlineFx.refresh();
    const selected = this.state === 'ready' && this.selectionStyle.mode === 'outline' ? this.selected : null;
    this.selectionOutlined = this.outlineFx.setSelection(selected, { color: this.selectionStyle.color, thickness: 2, strength: 6 }) && selected !== null;
    this.updateSelectionBox();
  }
  private updateSelectionBox(): void {
    if (!this.graph || !this.selected || this.selectionOutlined) { this.selectionBox.visible = false; return; }
    const box = this.graph.box(this.selected);
    this.selectionBox.visible = !box.isEmpty();
    this.selectionBox.box.copy(box).expandByScalar(0.035);
    this.selectionBox.updateMatrixWorld(true);
  }

  readonly camera = {
    getPose: (): Bookmark => ({ id: 'current', name: 'Current view', position: toVec3(this.viewCamera.position), target: toVec3(this.controls.target) }),
    setPose: (pose: Bookmark) => { this.alive(); this.cancelTransition(); this.setPose(parseWith(BookmarkSchema, pose)); },
    /** wdpapi CameraControl.Focus: a node reference, an entity / eid, or a list of entities (union of bounds). */
    focus: (target?: NodeRef | Entity | string | Array<Entity | string>, durationMs = 450) => this.focus(target, durationMs),
    flyTo: (pose: Bookmark, durationMs = 600) => {
      this.ready();
      const parsed = parseWith(BookmarkSchema, pose);
      return this.beginTransition(new THREE.Vector3(...parsed.position), new THREE.Vector3(...parsed.target), durationMs);
    },
    playTour: async (bookmarks: Bookmark[], signal?: AbortSignal) => {
      const cancel = () => this.cancelTransition();
      signal?.addEventListener('abort', cancel);
      try {
        for (const bookmark of bookmarks) {
          if (signal?.aborted) throw abortError();
          await this.camera.flyTo(bookmark, 1000);
        }
      } finally { signal?.removeEventListener('abort', cancel); }
    },
    /** Stops any camera flight / roam in progress (does not stop follow or self-rotation). */
    stop: () => this.cancelTransition(),
    /** Perspective cameras authored inside a model asset (glTF node.camera, e.g. UE CineCameraActor). */
    getNodeCameras: (entityId: string): NodeCameraInfo[] => this.nodeCameras(entityId).map(item => ({ ...item.info, path: [...item.info.path] })),
    /**
     * Drives the view from cameras authored in a model (UE Sequencer camera cuts exported to GLB). Each frame the view
     * copies the world pose (and vertical FOV) of the shot active at the entity's clip time (animations.getState().timeMs;
     * 0 while no clip of this entity is playing), so pause / seek / rate stay in sync. Mouse navigation is suspended
     * until clearCameraCuts(), which restores the previous view.
     */
    setCameraCuts: (options: CameraCutsOptions): CameraCutsState => {
      this.ready();
      const parsed = parseWith(z.object({
        entityId: z.string().min(1),
        shots: z.array(z.object({ camera: z.string().min(1), fromMs: z.number().finite().min(0) }).strict()).min(1).max(64),
        matchFov: z.boolean().default(true),
      }).strict(), options);
      if (this.extensions.cameraControlledBy !== null) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `Camera is controlled by ${this.extensions.cameraControlledBy}`);
      if (this.navFx.mode !== 'RTS') throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Camera cuts require RTS camera mode');
      const cameras = this.nodeCameras(parsed.entityId);
      const shots = parsed.shots.map(shot => {
        const { info, object } = resolveShotCamera(cameras, shot.camera);
        return { camera: shot.camera, fromMs: shot.fromMs, nodeKey: info.nodeKey, object };
      }).sort((a, b) => a.fromMs - b.fromMs);
      this.cancelTransition();
      this.follow = null;
      const restore = this.cuts?.restore ?? { position: this.viewCamera.position.clone(), target: this.controls.target.clone(), fov: this.viewCamera.fov };
      this.cuts = { entityId: parsed.entityId, matchFov: parsed.matchFov, active: -1, shots, restore };
      this.applyCameraCuts();
      return this.camera.getCameraCuts()!;
    },
    getCameraCuts: (): CameraCutsState | null => {
      const cuts = this.cuts;
      if (!cuts) return null;
      return {
        entityId: cuts.entityId, activeShot: Math.max(0, cuts.active), timeMs: this.cutsTime(),
        shots: cuts.shots.map(({ camera, fromMs, nodeKey }) => ({ camera, fromMs, nodeKey })),
      };
    },
    /** Ends camera cuts and returns to the view (and FOV) from before setCameraCuts. */
    clearCameraCuts: () => { this.alive(); this.releaseCameraCuts(true); },
    /** wdpapi ResetCameraPose: flies back to the scene start view (first scene bookmark, else the pose after load). */
    resetPose: (durationMs = 800) => {
      this.ready();
      const pose = this.document!.bookmarks[0] || this.startPose;
      if (!pose) throw new TwinError('E_SCENE_NOT_READY', 'No start pose recorded');
      return this.camera.flyTo({ ...pose, id: pose.id, name: pose.name }, durationMs);
    },
    /** wdpapi Move: translates camera and target together. */
    move: (options: { direction: 'forward' | 'backward' | 'left' | 'right' | 'up' | 'down'; distance: number; durationMs?: number }) => {
      this.ready();
      const parsed = parseWith(z.object({ direction: z.enum(['forward', 'backward', 'left', 'right', 'up', 'down']), distance: z.number().finite().min(0).max(10000), durationMs: z.number().min(0).max(60000).default(600) }).strict(), options);
      const forward = this.controls.target.clone().sub(this.viewCamera.position).setY(0).normalize();
      if (!forward.lengthSq()) forward.set(0, 0, -1);
      const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
      const vector = { forward, backward: forward.clone().negate(), right, left: right.clone().negate(), up: new THREE.Vector3(0, 1, 0), down: new THREE.Vector3(0, -1, 0) }[parsed.direction].multiplyScalar(parsed.distance);
      return this.beginTransition(this.viewCamera.position.clone().add(vector), this.controls.target.clone().add(vector), parsed.durationMs);
    },
    /** wdpapi Rotate: orbits the camera around the current target by an angle in degrees. */
    rotate: (options: { direction: 'left' | 'right' | 'up' | 'down'; angle: number; durationMs?: number }) => {
      this.ready();
      const parsed = parseWith(z.object({ direction: z.enum(['left', 'right', 'up', 'down']), angle: z.number().finite().min(0).max(360), durationMs: z.number().min(0).max(60000).default(600) }).strict(), options);
      const offset = this.viewCamera.position.clone().sub(this.controls.target);
      const spherical = new THREE.Spherical().setFromVector3(offset);
      const delta = THREE.MathUtils.degToRad(parsed.angle);
      if (parsed.direction === 'left') spherical.theta -= delta;
      if (parsed.direction === 'right') spherical.theta += delta;
      if (parsed.direction === 'up') spherical.phi = Math.max(0.01, spherical.phi - delta);
      if (parsed.direction === 'down') spherical.phi = Math.min(Math.PI - 0.01, spherical.phi + delta);
      return this.beginTransition(this.controls.target.clone().add(new THREE.Vector3().setFromSpherical(spherical)), this.controls.target.clone(), parsed.durationMs);
    },
    /** wdpapi ToggleCameraSelfRotate: continuous orbit around the target. Call with false to exit. */
    toggleSelfRotate: (enabled = true, options: { speed?: number; direction?: 'Clockwise' | 'CounterClockwise' } = {}) => {
      this.alive();
      if (enabled && this.navFx.mode !== 'RTS') throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Self rotation requires RTS camera mode');
      const parsed = parseWith(z.object({ speed: z.number().min(0).max(720).default(10), direction: z.enum(['Clockwise', 'CounterClockwise']).default('CounterClockwise') }).strict(), options);
      this.controls.autoRotate = parseWith(z.boolean(), enabled);
      this.controls.autoRotateSpeed = parsed.speed / 6 * (parsed.direction === 'Clockwise' ? -1 : 1);
      if (!enabled) this.haltControls();
    },
    isSelfRotating: () => this.controls.autoRotate,
    /** wdpapi Follow: keeps the camera offset to a moving entity. Exit with stopFollow(). */
    follow: async (entity: Entity | string, options: { durationMs?: number } = {}) => {
      this.ready();
      if (this.navFx.mode !== 'RTS') throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Follow requires RTS camera mode');
      const [target] = this.entityFx.getByEids([typeof entity === 'string' ? entity : entity.eid || '']);
      if (!target) throw new TwinError('E_ENTITY_NOT_FOUND', 'Follow target is not in the scene');
      await this.camera.focus(target, parseWith(z.number().min(0).max(60000).default(600), options.durationMs));
      this.follow = { entity: target, last: this.entityFx.box(target).getCenter(new THREE.Vector3()) };
    },
    stopFollow: () => { this.alive(); this.follow = null; },
    getFollow: () => (this.follow ? { eid: this.follow.entity.eid } : null),
    /** wdpapi SetCameraSpeed: multipliers for mouse rotate / zoom / pan (default 1). */
    setSpeed: (speed: { rotateSpeed?: number; zoomSpeed?: number; panSpeed?: number }) => {
      this.alive();
      const parsed = parseWith(z.object({ rotateSpeed: z.number().min(0).max(20).optional(), zoomSpeed: z.number().min(0).max(20).optional(), panSpeed: z.number().min(0).max(20).optional() }).strict(), speed);
      if (parsed.rotateSpeed !== undefined) this.controls.rotateSpeed = parsed.rotateSpeed;
      if (parsed.zoomSpeed !== undefined) this.controls.zoomSpeed = parsed.zoomSpeed;
      if (parsed.panSpeed !== undefined) this.controls.panSpeed = parsed.panSpeed;
      return this.camera.getSpeed();
    },
    getSpeed: () => ({ rotateSpeed: this.controls.rotateSpeed, zoomSpeed: this.controls.zoomSpeed, panSpeed: this.controls.panSpeed }),
    resetSpeed: () => { this.alive(); this.controls.rotateSpeed = 1; this.controls.zoomSpeed = 1; this.controls.panSpeed = 1; },
    setLimits: (limits: CameraLimits) => { this.alive(); return this.limitFx.set(limits); },
    getLimits: () => this.limitFx.get(),
    resetLimits: () => { this.alive(); this.limitFx.reset(); },
    /**
     * wdpapi SetCameraMode: 'RTS' orbit (default) / 'FPS' first person / 'TPS' third person.
     * FPS/TPS: drag to look, WASD / arrows to move, Shift to run, Q/E down/up (FPS), wheel = step (FPS) or boom length (TPS).
     */
    setMode: (options: SetCameraModeOptions | CameraMode = { mode: 'RTS' }) => { this.ready(); return this.navFx.setMode(options); },
    getMode: () => this.navFx.getMode(),
    /** WASD / arrow keys pan the RTS camera (Q/E down/up, Shift faster). FPS/TPS always use the keyboard. */
    setKeyboard: (options: { enabled?: boolean; speed?: number }) => { this.alive(); return this.navFx.setKeyboard(parseWith(z.object({ enabled: z.boolean().optional(), speed: z.number().optional() }).strict(), options)); },
    getKeyboard: () => this.navFx.getKeyboard(),
    /** wdpapi SetCameraCollision: merged into the current settings. */
    setCollision: (options: Partial<CameraCollision>) => { this.alive(); return this.navFx.setCollision(options); },
    getCollision: () => this.navFx.getCollision(),
    resetCollision: () => { this.alive(); this.navFx.resetCollision(); },
    /** wdpapi SetGroundAdaption: 'none' / 'avoid' (default, never below ground) / 'keepHeight' (keep clearance above terrain). */
    setGroundAdaption: (options: { mode: GroundAdaptionMode }) => { this.alive(); this.navFx.setGroundAdaption(parseWith(z.object({ mode: z.string() }).strict(), options).mode as GroundAdaptionMode); },
    getGroundAdaption: () => ({ mode: this.navFx.getGroundAdaption() }),
    /** wdpapi ShowCollisionBounds: draws the customPoints boundary. */
    showCollisionBounds: (show = false) => { this.alive(); this.navFx.showCollisionBounds(show); },
    isCollisionBoundsVisible: () => this.navFx.isCollisionBoundsVisible(),
  };
  /** Discards OrbitControls damping momentum so the camera stops exactly where it is. */
  private haltControls(): void {
    const position = this.viewCamera.position.clone();
    const target = this.controls.target.clone();
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = true;
    this.viewCamera.position.copy(position);
    this.controls.target.copy(target);
    this.controls.update();
  }
  private setPose(pose: Bookmark): void {
    this.viewCamera.position.fromArray(pose.position);
    this.controls.target.fromArray(pose.target);
    this.controls.update();
  }
  private nodeCameras(entityId: string): ResolvedNodeCamera[] {
    const render = this.ready().entity(entityId);
    if (!render.asset || !render.model) return [];
    const nodes: Array<{ name?: string }> = render.asset.gltf.parser.json.nodes || [];
    const keys = new Map(render.asset.metadata.nodes.map(node => [node.nodeIndex, node.nodeKey]));
    return listNodeCameras(render.model, index => nodes[index]?.name || `node_${index}`, index => keys.get(index) ?? `node-${index}`);
  }
  private cutsTime(): number {
    const state = this.playback.state;
    return this.cuts && state.kind === 'clip' && state.entityId === this.cuts.entityId ? state.timeMs : 0;
  }
  private applyCameraCuts(): void {
    const cuts = this.cuts;
    if (!cuts) return;
    const timeMs = this.cutsTime();
    const index = shotIndexAt(cuts.shots, timeMs);
    const source = cuts.shots[index].object;
    source.updateWorldMatrix(true, false);
    source.matrixWorld.decompose(this.viewCamera.position, this.viewCamera.quaternion, new THREE.Vector3());
    const distance = Math.max(1, this.controls.target.distanceTo(this.viewCamera.position));
    this.controls.target.copy(this.viewCamera.position).addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(this.viewCamera.quaternion), distance);
    if (cuts.matchFov && Math.abs(this.viewCamera.fov - source.fov) > 1e-6) {
      this.viewCamera.fov = source.fov;
      this.viewCamera.updateProjectionMatrix();
    }
    if (index !== cuts.active) {
      cuts.active = index;
      this.events.emit('camera.cutChanged', { entityId: cuts.entityId, shot: index, nodeKey: cuts.shots[index].nodeKey, timeMs });
    }
  }
  private releaseCameraCuts(restore: boolean): void {
    const cuts = this.cuts;
    if (!cuts) return;
    this.cuts = null;
    this.viewCamera.fov = cuts.restore.fov;
    this.viewCamera.updateProjectionMatrix();
    if (restore) {
      this.viewCamera.position.copy(cuts.restore.position);
      this.controls.target.copy(cuts.restore.target);
      this.haltControls();
    }
  }
  private focus(target: NodeRef | Entity | string | Array<Entity | string> | undefined, duration: number): Promise<void> {
    const graph = this.ready();
    let box: THREE.Box3;
    if (target === undefined || target === null) box = graph.box();
    else if (Array.isArray(target) || typeof target === 'string' || target instanceof Entity) {
      const list = Array.isArray(target) ? target : [target];
      if (!list.length) throw new TwinError('E_INVALID_ARGUMENT', 'Focus requires at least one entity');
      box = new THREE.Box3();
      for (const item of list) box.union(this.entityFx.box(item));
    } else {
      graph.entity(target.entityId);
      box = graph.box(target);
    }
    if (box.isEmpty()) throw new TwinError('E_ENTITY_NOT_FOUND', 'No visible geometry to focus');
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.25, box.getSize(new THREE.Vector3()).length() / 2);
    const direction = this.viewCamera.position.clone().sub(this.controls.target).normalize();
    if (!direction.lengthSq()) direction.set(1, 0.7, 1).normalize();
    return this.beginTransition(center.clone().addScaledVector(direction, radius / Math.sin(THREE.MathUtils.degToRad(22.5)) * 1.2), center, duration);
  }
  private beginTransition(position: THREE.Vector3, target: THREE.Vector3, duration: number): Promise<void> {
    parseWith(z.number().finite().min(0).max(60000), duration);
    this.cancelTransition();
    if (!duration) { this.viewCamera.position.copy(position); this.controls.target.copy(target); this.controls.update(); return this.whenFrameRendered(); }
    return new Promise((resolve, reject) => {
      this.transition = { start: performance.now(), duration, fromPosition: this.viewCamera.position.clone(), fromTarget: this.controls.target.clone(),
        toPosition: position, toTarget: target, resolve, reject };
    });
  }
  private cancelTransition(): void {
    if (!this.transition) return;
    const transition = this.transition;
    this.transition = null;
    transition.reject(abortError());
    this.events.emit('camera.transitionEnded', { cancelled: true });
  }
  private onControlsStart = () => this.cancelTransition();
  private onCameraChange = () => {
    if (performance.now() - this.lastCameraEvent < 100) return;
    this.lastCameraEvent = performance.now();
    this.events.emit('camera.changed', this.camera.getPose());
  };

  readonly animations = {
    playClip: (entityId: string, name: string, options: { loop?: boolean } = {}) => {
      const render = this.ready().entity(entityId);
      if (!render.asset || !render.model || render.definition.renderMode === 'instanced') throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Native clips require a standard model instance');
      const clip = render.asset.gltf.animations.find(item => item.name === name);
      if (!clip) throw new TwinError('E_NOT_FOUND', `Animation ${name} does not exist`);
      this.stopPlayback();
      const mixer = new THREE.AnimationMixer(render.model);
      const action = mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      this.playback = { mixer, action, loop: options.loop ?? true, state: {
        kind: 'clip', entityId, name, timeMs: 0, durationMs: clip.duration * 1000, playing: true, rate: 1,
      } };
      this.events.emit('animation.started', this.animations.getState());
    },
    pause: () => { this.ready(); this.playback.state.playing = false; },
    resume: () => {
      this.ready();
      if (this.playback.state.kind === 'none') throw new TwinError('E_INVALID_ARGUMENT', 'No active animation');
      if (this.playback.state.timeMs >= this.playback.state.durationMs) this.playback.state.timeMs = 0;
      this.playback.state.playing = true;
    },
    seek: (timeMs: number) => {
      this.ready();
      if (this.playback.state.kind === 'none') throw new TwinError('E_INVALID_ARGUMENT', 'No active animation');
      this.playback.state.timeMs = parseWith(z.number().finite().min(0).max(this.playback.state.durationMs), timeMs);
      this.applyPlayback();
    },
    setRate: (rate: number) => { this.ready(); this.playback.state.rate = parseWith(z.number().min(0.1).max(8), rate); },
    stop: () => { this.alive(); this.stopPlayback(); },
    getState: (): PlaybackState => ({ ...this.playback.state }),
  };
  private stopPlayback(): void {
    const previous = this.playback;
    if (previous.state.kind === 'none') return;
    previous.mixer?.stopAllAction();
    if (previous.mixer) previous.mixer.uncacheRoot(previous.mixer.getRoot());
    if (previous.state.entityId && this.graph) this.graph.restoreNodeTransforms(previous.state.entityId);
    this.playback = emptyPlayback();
    this.events.emit('animation.cancelled', { ...previous.state, playing: false });
  }
  private applyPlayback(): void {
    if (!this.graph || !this.document) return;
    const playback = this.playback;
    const state = playback.state;
    if (state.kind === 'clip') {
      if (playback.action) { playback.action.paused = false; playback.action.enabled = true; }
      playback.mixer?.setTime(Math.min(state.timeMs / 1000, state.durationMs / 1000));
      if (state.entityId) this.graph.syncEntity(this.graph.entity(state.entityId));
    }
  }


  readonly clipping = {
    setPlane: (normal: Vec3, constant: number) => {
      this.ready();
      const vector = new THREE.Vector3(...parseWith(Vec3Schema, normal));
      if (vector.lengthSq() < 0.000001) throw new TwinError('E_INVALID_ARGUMENT', 'Clipping normal must not be zero');
      this.renderer.clippingPlanes = [new THREE.Plane(vector, parseWith(z.number().finite(), constant)).normalize()];
    },
    clear: () => { this.alive(); this.renderer.clippingPlanes = []; },
  };
  readonly coordinates = {
    worldToScreen: (position: Vec3) => {
      this.ready();
      this.viewCamera.updateMatrixWorld();
      const projected = new THREE.Vector3(...parseWith(Vec3Schema, position)).project(this.viewCamera);
      const rect = this.renderer.domElement.getBoundingClientRect();
      return { x: (projected.x + 1) * rect.width / 2, y: (1 - projected.y) * rect.height / 2,
        depth: projected.z, visible: Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1 && projected.z >= -1 && projected.z <= 1 };
    },
  };
  readonly picking = {
    pick: (x: number, y: number): { ref: NodeRef; position: Vec3 } | null => {
      this.ready();
      const rect = this.renderer.domElement.getBoundingClientRect();
      parseWith(z.number().finite().min(0).max(rect.width), x);
      parseWith(z.number().finite().min(0).max(rect.height), y);
      const result = this.hit(rect.left + x, rect.top + y);
      return result ? { ref: result.ref, position: toVec3(result.point) } : null;
    },
    box: (rect: { x: number; y: number; width: number; height: number }, options?: BoxSelectOptions) => this.boxFx.select(rect, options),
    startBoxSelect: (options?: BoxSelectOptions) => this.boxFx.start(options),
    cancelBoxSelect: () => this.boxFx.cancel(),
    isBoxSelecting: () => this.boxFx.active,
    /** wdpapi PickWorldPointByScreenPos: world point under container pixel (x, y): model surface first, else ground y=0. */
    worldPointByScreenPos: (x: number, y: number): Vec3 | null => {
      this.ready();
      const rect = this.renderer.domElement.getBoundingClientRect();
      parseWith(z.number().finite().min(0).max(rect.width), x);
      parseWith(z.number().finite().min(0).max(rect.height), y);
      const point = this.worldPoint(rect.left + x, rect.top + y, 'surface');
      return point ? (point.toArray().map(value => Math.round(value * 1000) / 1000) as Vec3) : null;
    },
    /** wdpapi GetEntitiesInViewport: entities whose bounds intersect the camera frustum. */
    getEntitiesInViewport: (entityTypeFilter: string[] = [], bFilterForExclude = false) => {
      this.ready();
      const types = new Set(parseWith(z.array(z.string()), entityTypeFilter));
      this.viewCamera.updateMatrixWorld();
      const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.viewCamera.projectionMatrix, this.viewCamera.matrixWorldInverse));
      return this.entityFx.all().filter(entity => {
        if (types.size && types.has(entity.type) === bFilterForExclude) return false;
        if (!entity.bVisible) return false;
        const box = this.entityFx.box(entity);
        return !box.isEmpty() && frustum.intersectsBox(box);
      });
    },
  };
  /** wdpapi PickerPoint / PickerPolyline tools. While active, left clicks pick points instead of selecting entities. */
  readonly tools = {
    startPickPoint: (options?: PickPointOptions) => { this.ready(); this.cancelModes('tools'); this.toolsFx.startPickPoint(options); },
    getPickedPoints: () => this.toolsFx.getPickedPoints(),
    endPickPoint: () => { this.alive(); return this.toolsFx.endPickPoint(); },
    startPickPolyline: (options?: PickPolylineOptions) => { this.ready(); this.cancelModes('tools'); this.toolsFx.startPickPolyline(options); },
    getPickedPolylines: () => this.toolsFx.getPickedPolylines(),
    /** Closes the polyline being drawn (same as double click); picking continues with a new line. */
    finishPolyline: () => this.toolsFx.finishPolyline(),
    endPickPolyline: () => { this.alive(); return this.toolsFx.endPickPolyline(); },
    getActive: () => this.toolsFx.active,
    /** Leaves any pick tool and removes its helpers without returning data. */
    end: () => { this.alive(); this.toolsFx.end(); },
  };
  /** wdpapi Environment: time of day, weather, custom lighting/fog and post settings. reset() restores the scene look. */
  readonly environment = {
    setSkylightTime: (time: string, durationSeconds = 0) => { this.ready(); this.envFx.setSkylightTime(time, durationSeconds); },
    getSkylightTime: () => this.envFx.getSkylightTime(),
    setSceneWeather: (weather: SceneWeather, durationSeconds = 0) => { this.ready(); this.envFx.setSceneWeather(weather, durationSeconds); },
    getSceneWeather: () => this.envFx.getSceneWeather(),
    setSceneCustomSettings: (settings: EnvironmentSettings) => { this.ready(); this.envFx.setSceneCustomSettings(settings); },
    getSceneCustomSettings: () => this.envFx.getSceneCustomSettings(),
    setScenePostSettings: (settings: PostSettings) => { this.alive(); this.envFx.setScenePostSettings(settings); },
    getScenePostSettings: () => this.envFx.getScenePostSettings(),
    getEnvironment: () => this.envFx.getEnvironment(),
    reset: () => { this.alive(); this.envFx.reset(); },
  };
  /** wdpapi Animation (entity location/rotation/scale/self-rotation) and Bound MoveAlongPath. */
  readonly motion = {
    playLocation: (options: { entity: Entity | string } & LocationMotion) => { this.ready(); this.entityFx.motion.playLocation(options); },
    playRotation: (options: { entity: Entity | string } & RotationMotion) => { this.ready(); this.entityFx.motion.playRotation(options); },
    playScale: (options: { entity: Entity | string } & ScaleMotion) => { this.ready(); this.entityFx.motion.playScale(options); },
    playSelfRotation: (options: { entity: Entity | string } & SelfRotationMotion) => { this.ready(); this.entityFx.motion.playSelfRotation(options); },
    moveAlongPath: (options: { entity: Entity | string; path: Entity | string } & PathMotion) => { this.ready(); this.entityFx.motion.moveAlongPath(options); },
    /** Change state (Playing / Paused / Stopped) or restart a running motion with new options. */
    update: (kind: MotionKind, options: { entity: Entity | string; state?: MotionState } & Record<string, unknown>) => { this.ready(); this.entityFx.motion.update(kind, options); },
    get: (entity: Entity | string) => this.entityFx.motion.get(entity),
    list: () => this.entityFx.motion.list(),
    /** Stops motion; restore=true returns to the pose before the motion, otherwise the current pose is kept and saved. */
    stop: (entity: Entity | string, kind?: MotionKind, options?: { restore?: boolean }) => this.entityFx.motion.stop(entity, kind, options),
    stopAll: (options?: { restore?: boolean }) => this.entityFx.motion.stopAll(options),
  };
  /** Exits every interactive mode so a new one can start cleanly. */
  private cancelModes(except: 'tools' | 'measure' | 'box' | 'gizmo'): void {
    if (except !== 'tools') this.toolsFx.end();
    if (except !== 'measure' && this.measurementEnabled) { this.measurementEnabled = false; this.clearMeasurement(); }
    if (except !== 'box') this.boxFx.cancel();
    if (except !== 'gizmo') this.gizmo.detach();
  }
  private worldPoint(clientX: number, clientY: number, mode: 'surface' | 'ground'): THREE.Vector3 | null {
    if (mode === 'surface') {
      const hit = this.hit(clientX, clientY);
      if (hit) return hit.point.clone();
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1), this.viewCamera);
    return this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  }
  /** Esc leaves the current interactive mode: box select ? pick polyline (close line) ? measurement ? gizmo. */
  private onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || this.state !== 'ready') return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== this.renderer.domElement && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
    if (this.boxFx.active) this.boxFx.cancel();
    else if (this.toolsFx.active === 'polyline' && this.toolsFx.getPickedPolylines().length) this.toolsFx.finishPolyline();
    else if (this.measurementEnabled) this.measurements.end();
    else if (this.gizmo.object) this.gizmo.detach();
  };
  readonly measurements = {
    /** wdpapi Measure.Start: click two model surface points to measure. Exit with end(). */
    start: () => { this.ready(); this.cancelModes('measure'); this.measurementEnabled = true; this.clearMeasurement(); },
    /** wdpapi Measure.End: leaves measuring mode and removes the measurement graphics. */
    end: () => { this.alive(); this.measurementEnabled = false; this.clearMeasurement(); },
    isActive: () => this.measurementEnabled,
    /** Same as start() / end(). */
    enable: (enabled: boolean) => { if (parseWith(z.boolean(), enabled)) this.measurements.start(); else this.measurements.end(); },
    clear: () => { this.alive(); this.clearMeasurement(); },
    get: () => ({ points: structuredClone(this.measurePoints), distance: this.measurePoints.length === 2 ? this.measurements.distance(this.measurePoints[0], this.measurePoints[1]) : null }),
    distance: (first: Vec3, second: Vec3): number => new THREE.Vector3(...parseWith(Vec3Schema, first)).distanceTo(new THREE.Vector3(...parseWith(Vec3Schema, second))),
  };
  private clearMeasurement(): void {
    if (this.measureVisual) {
      this.measureVisual.traverse(object => {
        if (object instanceof THREE.Line || object instanceof THREE.Points) {
          object.geometry.dispose();
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose();
        } else if (object instanceof THREE.Sprite) {
          object.material.map?.dispose();
          object.material.dispose();
        }
      });
      this.measureVisual.removeFromParent();
      this.measureVisual = null;
    }
    this.measurePoints = [];
  }
  private addMeasurement(point: THREE.Vector3): void {
    const previous = this.measurePoints.length < 2 ? [...this.measurePoints] : [];
    this.clearMeasurement();
    this.measurePoints = [...previous, toVec3(point)];
    const visual = new THREE.Group();
    const geometry = new THREE.BufferGeometry().setFromPoints(this.measurePoints.map(value => new THREE.Vector3(...value)));
    const points = new THREE.Points(geometry, new THREE.PointsMaterial({ color: '#ffe49c', size: 0.13, depthTest: false }));
    visual.add(points);
    if (this.measurePoints.length === 2) {
      visual.add(new THREE.Line(geometry.clone(), new THREE.LineBasicMaterial({ color: '#ffe49c', depthTest: false })));
      const [a, b] = this.measurePoints.map(value => new THREE.Vector3(...value));
      const distance = a.distanceTo(b);
      const tag = measurementLabel(`${distance >= 100 ? distance.toFixed(1) : distance.toFixed(2)} m`, `ΔH ${(b.y - a.y).toFixed(2)} m`);
      tag.position.copy(a).add(b).multiplyScalar(0.5);
      visual.add(tag);
    }
    this.world.add(visual);
    this.measureVisual = visual;
    this.events.emit('measurement.changed', this.measurements.get());
  }
  readonly annotations = {
    set: (annotations: Annotation[]) => {
      const graph = this.ready();
      const parsed = parseWith(z.array(z.object({ id: z.string(), entityId: z.string(), position: Vec3Schema }).strict()).max(20000), annotations);
      for (const annotation of parsed) graph.entity(annotation.entityId);
      this.clearAnnotations();
      this.annotationsList = parsed;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(parsed.flatMap(item => item.position), 3));
      this.pointCloud = new THREE.Points(geometry, new THREE.PointsMaterial({ color: '#66d9cb', size: 0.12, sizeAttenuation: true }));
      this.world.add(this.pointCloud);
    },
    projectAnchor: (ref: NodeRef): Anchor => {
      const box = this.ready().box(ref);
      if (box.isEmpty()) return { x: 0, y: 0, visible: false, occluded: false };
      const point = box.getCenter(new THREE.Vector3());
      point.y = box.max.y + 0.25;
      const clipped = this.renderer.clippingPlanes.some(plane => plane.distanceToPoint(point) < 0);
      const direction = point.clone().sub(this.viewCamera.position);
      const distance = direction.length();
      this.ray.set(this.viewCamera.position, direction.normalize());
      const occluded = this.graph!.intersect(this.ray).some(hit => {
        if (hit.distance >= distance - 0.05 || this.renderer.clippingPlanes.some(plane => plane.distanceToPoint(hit.point) < 0)) return false;
        const object = this.graph!.hit(hit);
        return object !== null && (object.entityId !== ref.entityId || Boolean(ref.nodeKey && object.nodeKey !== ref.nodeKey));
      });
      const projected = point.project(this.viewCamera);
      const rect = this.renderer.domElement.getBoundingClientRect();
      return { x: (projected.x + 1) * rect.width / 2, y: (1 - projected.y) * rect.height / 2,
        visible: !clipped && !occluded && projected.z >= -1 && projected.z <= 1 && Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1, occluded };
    },
    clear: () => { this.alive(); this.clearAnnotations(); },
  };
  private clearAnnotations(): void {
    if (this.pointCloud) {
      this.pointCloud.geometry.dispose();
      const material = this.pointCloud.material;
      for (const item of Array.isArray(material) ? material : [material]) item.dispose();
      this.pointCloud.removeFromParent();
      this.pointCloud = null;
    }
    this.annotationsList = [];
  }
  readonly authoring = {
    attachGizmo: (entityId: string, mode: 'translate' | 'rotate' | 'scale' = 'translate') => {
      const graph = this.ready();
      this.gizmo.setMode(parseWith(z.enum(['translate', 'rotate', 'scale']), mode));
      this.cancelModes('gizmo');
      this.gizmo.attach(graph.entity(entityId).root);
    },
    /** Exits gizmo mode (also: Esc). Changes already dragged are kept. */
    detachGizmo: () => { this.alive(); this.gizmo.detach(); },
    getGizmo: () => (this.gizmo.object ? { entityId: this.gizmo.object.name, mode: this.gizmo.mode as 'translate' | 'rotate' | 'scale' } : null),
  };
  private onGizmoDragging = (event: { value: unknown }) => { this.controls.enabled = event.value !== true; };
  private onGizmoObjectChange = () => { this.graph?.sync(); this.updateSelectionBox(); };
  private onGizmoEnd = () => {
    if (!this.graph || !this.gizmo.object) return;
    const object = this.gizmo.object;
    const entityId = object.name;
    try {
      const transform = parseWith(TransformSchema, {
        position: toVec3(object.position), rotation: [object.rotation.x, object.rotation.y, object.rotation.z], scale: toVec3(object.scale),
      });
      this.updateEntities([{ entityId, transform }]);
      this.events.emit('entity.transformed', { entityId, transform });
    } catch (error) {
      if (this.document) this.graph.updateDefinitions(this.document);
      this.report(error);
    }
  };

  readonly viewport = {
    setPixelRatio: (ratio: number) => { this.alive(); this.renderer.setPixelRatio(this.budgetPixelRatio(parseWith(z.number().min(0.5).max(2), ratio))); this.resize(); },
    getPixelRatio: () => this.renderer.getPixelRatio(),
    capture: async (options: { type?: 'image/png' | 'image/jpeg' | 'image/webp'; quality?: number; scale?: number } = {}): Promise<Blob> => {
      this.ready();
      const parsed = parseWith(z.object({
        type: z.enum(['image/png', 'image/jpeg', 'image/webp']).default('image/png'),
        quality: z.number().min(0).max(1).optional(),
        scale: z.number().min(0.5).max(4).default(1),
      }).strict(), options);
      await this.whenFrameRendered();
      const base = this.renderer.getPixelRatio();
      const size = this.renderer.getSize(new THREE.Vector2());
      const ratio = base * parsed.scale;
      if (Math.max(size.x, size.y) * ratio > 8192) throw new TwinError('E_INVALID_ARGUMENT', 'Capture would exceed 8192 pixels');
      if (ratio !== base) { this.renderer.setPixelRatio(ratio); this.resize(); }
      try {
        this.renderFrame(0);
        return await new Promise((resolve, reject) => this.renderer.domElement.toBlob(blob => {
          if (blob) resolve(blob); else reject(new TwinError('E_CAPABILITY_UNAVAILABLE', 'Canvas capture failed'));
        }, parsed.type, parsed.quality));
      } finally {
        if (ratio !== base) { this.renderer.setPixelRatio(base); this.resize(); }
      }
    },
  };
  private renderFrame(deltaSeconds: number): void {
    this.world.updateMatrixWorld();
    // Any camera motion (orbit, damping, fly-to, FPS/TPS navigation) postpones hover picking.
    if (!this.lastCameraMatrix.equals(this.viewCamera.matrixWorld)) { this.lastCameraMatrix.copy(this.viewCamera.matrixWorld); this.cameraMovedAt = performance.now(); }
    this.graph?.prepareRender();
    this.entityFx.prepareRender(this.viewCamera);
    this.updateShadowPolicy();
    if (this.extensions.render(deltaSeconds)) return;
    if (this.outlineFx.active) this.outlineFx.render(deltaSeconds);
    else this.renderer.render(this.world, this.viewCamera);
  }
  /**
   * Static shadows (like the scene team's workbench): shadow maps are redrawn only when a shadow-casting light or
   * anything in the model graph changed, instead of every frame. Code that sets `shadowMap.autoUpdate = false`
   * itself (and drives `needsUpdate`) keeps full control.
   */
  private updateShadowPolicy(): void {
    const shadowMap = this.renderer.shadowMap;
    const graphDirty = this.graph?.consumeShadowDirty() ?? false;
    if (!shadowMap.enabled) return;
    if (shadowMap.autoUpdate) {
      if (this.shadowPolicyOwned) return;
      // First frame (or after external code re-enabled it): take over.
      this.shadowPolicyOwned = true;
      shadowMap.autoUpdate = false;
      shadowMap.needsUpdate = true;
      return;
    }
    if (!this.shadowPolicyOwned) return;
    const compact = this.gpuBudget.profile === 'compact';
    if (compact) this.capShadowMaps();
    let signature = 0;
    this.world.traverseVisible(object => {
      const light = object as ShadowLight;
      if (!light.isLight || !light.castShadow || !light.shadow) return;
      const e = light.matrixWorld.elements;
      const target = (light as THREE.DirectionalLight).target?.matrixWorld.elements;
      const camera = light.shadow.camera as THREE.OrthographicCamera;
      signature = signature * 31 + e[12] * 7 + e[13] * 11 + e[14] * 13 + light.intensity + light.shadow.mapSize.x
        + (target ? target[12] * 17 + target[13] * 19 + target[14] * 23 : 0)
        + (camera.left ?? 0) + (camera.right ?? 0) * 3 + (camera.top ?? 0) * 5 + camera.near * 29 + camera.far * 37 + light.id;
      signature %= 1e12;
    });
    const animating = this.playback.state.playing || !!this.cuts;
    const now = performance.now();
    // Moving casters (always-on production line, scene-package sequences) would otherwise redraw every shadow map
    // every frame: at most 10 Hz; low-end GPUs at most every 2 s (one pass per light over the whole scene stalls the driver).
    const interval = compact ? 2000 : 100;
    const due = now - this.lastShadowAt >= interval;
    if (signature !== this.shadowSignature || ((graphDirty || this.shadowPending || animating) && due)) {
      shadowMap.needsUpdate = true;
      this.lastShadowAt = now;
      this.shadowPending = false;
    } else if (graphDirty) this.shadowPending = true;
    this.shadowSignature = signature;
  }
  /**
   * Low-end GPUs: shadow maps at most 1024² (directional) / 256² (spot), and only the strongest directional
   * light plus at most two spot lights cast shadows. Pages / scene packages may raise sizes (e.g. 4096²) or add
   * many casting lights later; this runs every frame so it also catches those.
   */
  private capShadowMaps(): void {
    const directional: ShadowLight[] = [];
    const spots: ShadowLight[] = [];
    this.world.traverseVisible(object => {
      const light = object as ShadowLight;
      if (!light.isLight || !light.castShadow || !light.shadow) return;
      const limit = (light as THREE.SpotLight).isSpotLight || (light as THREE.PointLight).isPointLight ? 256 : 1024;
      const size = light.shadow.mapSize;
      if (size.x > limit || size.y > limit) {
        size.set(Math.min(size.x, limit), Math.min(size.y, limit));
        if (light.shadow.map) { light.shadow.map.dispose(); light.shadow.map = null; }
        this.renderer.shadowMap.needsUpdate = true;
      }
      ((light as THREE.DirectionalLight).isDirectionalLight ? directional : spots).push(light);
    });
    directional.sort((a, b) => b.intensity - a.intensity);
    spots.sort((a, b) => b.intensity - a.intensity);
    for (const light of [...directional.slice(1), ...spots.slice(2)]) {
      light.castShadow = false;
      const shadow = light.shadow;
      if (shadow?.map) { shadow.map.dispose(); shadow.map = null; }
    }
  }
  private isOccluded(point: THREE.Vector3, ref?: NodeRef): boolean {
    if (!this.graph) return false;
    const direction = point.clone().sub(this.viewCamera.position);
    const distance = direction.length();
    this.ray.set(this.viewCamera.position, direction.normalize());
    this.ray.far = distance;
    try {
      return this.graph.intersect(this.ray).some(hit => {
        if (hit.distance >= distance - 0.05 || this.renderer.clippingPlanes.some(plane => plane.distanceToPoint(hit.point) < 0)) return false;
        const object = this.graph!.hit(hit);
        return object !== null && (!ref || object.entityId !== ref.entityId || Boolean(ref.nodeKey && object.nodeKey !== ref.nodeKey));
      });
    } finally { this.ray.far = Infinity; }
  }
  private resize = () => {
    if (this.state === 'disposed') return;
    const rect = this.options.container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    this.viewCamera.aspect = width / height;
    this.viewCamera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.outlineFx?.resize();
    this.extensions?.resized(width, height);
  };
  private hit(clientX: number, clientY: number): { ref: NodeRef; point: THREE.Vector3 } | null {
    if (!this.graph || this.state !== 'ready') return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1), this.viewCamera);
    for (const intersection of this.graph.intersect(this.ray, this.pointCloud ? [this.pointCloud] : [])) {
      if (this.renderer.clippingPlanes.some(plane => plane.distanceToPoint(intersection.point) < 0)) continue;
      if (intersection.object === this.pointCloud && intersection.index !== undefined) {
        const annotation = this.annotationsList[intersection.index];
        if (annotation && this.graph.isVisible(annotation.entityId)) return { ref: { entityId: annotation.entityId }, point: intersection.point };
      }
      const ref = this.graph.hit(intersection);
      if (ref) return { ref, point: intersection.point };
    }
    return null;
  }
  private onPointerDown = (event: PointerEvent) => { if (event.button === 0) this.pointerStart = { x: event.clientX, y: event.clientY }; };
  private onPointerUp = (event: PointerEvent) => {
    const start = this.pointerStart;
    this.pointerStart = null;
    if (!start || this.gizmo.dragging || this.gizmo.axis || this.state !== 'ready' || Math.hypot(start.x - event.clientX, start.y - event.clientY) > 4) return;
    try {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.ray.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), this.viewCamera);
      if (this.toolsFx.handleClick(event.clientX, event.clientY)) return;
      const target = this.pickEntity(event.clientX, event.clientY);
      if (this.measurementEnabled) { if (target?.model) this.addMeasurement(new THREE.Vector3(...target.position)); return; }
      if (target?.model) this.selection.set(target.model, 'pointer');
      else if (!target) this.selection.set(null, 'pointer');
      if (target) this.entityFx.dispatch('click', target.event);
      else this.events.emit('entity.click', null);
    } catch (error) { this.report(error); }
  };
  private onPointerMove = (event: PointerEvent) => {
    if (this.state !== 'ready') return;
    this.hoverPoint = { x: event.clientX, y: event.clientY };
    clearTimeout(this.hoverTimer);
    // Pressed buttons mean the camera (or the gizmo) is being dragged: no hover picking while the view moves.
    if (event.buttons !== 0 || this.gizmo.dragging) return;
    this.hoverTimer = window.setTimeout(this.runHover, HOVER_SETTLE_MS);
  };
  /** Hover pick once the pointer has rested and the camera (including damping inertia) has stopped. */
  private runHover = () => {
    const point = this.hoverPoint;
    if (this.state !== 'ready' || !point || this.gizmo.dragging) return;
    const sinceCamera = performance.now() - this.cameraMovedAt;
    if (sinceCamera < HOVER_SETTLE_MS) { this.hoverTimer = window.setTimeout(this.runHover, HOVER_SETTLE_MS - sinceCamera); return; }
    try {
      // Model raycasts are only needed when someone listens to model hover events; POIs/coverings always hover.
      const models = this.events.has('entity.mouseenter') || this.events.has('entity.mouseout') || this.entityFx.hasHoverListeners();
      const target = this.pickEntity(point.x, point.y, models);
      this.entityFx.hover(target?.event.entity || null, target?.position);
    } catch (error) { this.report(error); }
  };
  private onPointerLeave = () => {
    clearTimeout(this.hoverTimer);
    this.hoverPoint = null;
    if (this.state === 'ready') this.entityFx.hover(null);
  };
  private onDoubleClick = (event: MouseEvent) => {
    if (this.state !== 'ready' || this.gizmo.dragging) return;
    try {
      if (this.toolsFx.handleDoubleClick()) return;
      const target = this.pickEntity(event.clientX, event.clientY);
      if (target) this.entityFx.dispatch('dblclick', target.event);
    } catch (error) { this.report(error); }
  };
  /**
   * Nearest pickable entity under the pointer: coverings and models compete by distance; locked entities are skipped.
   * `models = false` skips the model raycast unless a non-POI covering is hit (its occlusion still needs the models).
   */
  private pickEntity(clientX: number, clientY: number, models = true): { event: EntityEvent; position: Vec3; model: NodeRef | null } | null {
    if (!this.graph || this.state !== 'ready') return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1), this.viewCamera);
    const covering = this.entityFx.pick(this.ray);
    if (!models && (!covering || covering.entity.type === 'Poi')) {
      return covering ? { event: { eid: covering.entity.eid!, type: covering.entity.type, entity: covering.entity, position: covering.position }, position: covering.position, model: null } : null;
    }
    const hit = this.hit(clientX, clientY);
    const hitDistance = hit ? hit.point.distanceTo(this.viewCamera.position) : Infinity;
    const model = hit ? this.entityFx.staticEntity(hit.ref.entityId) : null;
    if (covering && (covering.distance <= hitDistance || covering.entity.type === 'Poi' || !model || model.bLocked)) {
      return { event: { eid: covering.entity.eid!, type: covering.entity.type, entity: covering.entity, position: covering.position }, position: covering.position, model: null };
    }
    if (!hit || !model || model.bLocked) return null;
    const position = hit.point.toArray() as Vec3;
    return { event: { eid: model.eid!, type: 'Static', entity: model, position, ...(hit.ref.nodeKey ? { nodeKey: hit.ref.nodeKey } : {}) }, position, model: hit.ref };
  }
  private async reloadPreservingRuntime(document: SceneDocument, signal?: AbortSignal, deferReveal = false): Promise<void> {
    const pose = this.camera.getPose();
    this.preserveCoverings = true;
    try { await this.loadScene(document, signal, deferReveal); }
    finally { this.preserveCoverings = false; }
    this.setPose(pose);
  }
  private revealScene(): Promise<void> {
    // Concurrent callers (page + fallback timer) share one reveal.
    if (!this.revealPromise) {
      this.revealing = true;
      this.revealPromise = this.revealSceneOnce().finally(() => { this.revealing = false; this.revealPromise = null; });
    }
    return this.revealPromise;
  }
  private async revealSceneOnce(): Promise<void> {
    const graph = this.ready();
    if (!this.hiddenUntilReveal) return;
    const generation = this.loadGeneration;
    const started = performance.now();
    const stale = () => generation !== this.loadGeneration || this.graph !== graph || this.state === 'disposed';
    // Shadow-casting light count is part of every lit shader: settle it before compiling.
    if (this.gpuBudget.profile === 'compact') this.capShadowMaps();
    // Progressive reveal (like the scene team's workbench): one entity at a time, so each step only compiles that
    // entity's shaders and uploads its buffers / textures. Showing everything in one frame is what times out weak GPUs.
    const groups = graph.revealGroups(this.assetArrival);
    for (const group of groups) for (const object of group.objects) object.visible = false;
    graph.root.visible = true;
    this.hiddenUntilReveal = false;
    for (const group of groups) {
      if (stale()) return;
      TwinLog.info(`显示实体 ${group.entityId}`);
      this.events.emit('scene.progress', { completed: groups.indexOf(group), total: groups.length, stage: 'reveal' });
      // compile() only walks visible objects: show this group alone for the synchronous compile call.
      const shown = groups.filter(other => other !== group).flatMap(other => other.objects.filter(object => object.visible));
      for (const object of shown) object.visible = false;
      for (const object of group.objects) object.visible = true;
      let compiling: Promise<unknown> = Promise.resolve();
      try { compiling = this.renderer.compileAsync(this.world, this.viewCamera); }
      catch (error) { TwinLog.warn('着色器预编译失败，直接显示', error); }
      for (const object of group.objects) object.visible = false;
      for (const object of shown) object.visible = true;
      await compiling.catch(() => undefined);
      if (stale()) return;
      for (const object of group.objects) object.visible = true;
      this.renderer.shadowMap.needsUpdate = true;
      // Two rendered frames: the first draws (uploads) the entity, the second lets the driver settle.
      await this.whenFrameRendered().catch(() => undefined);
      await this.whenFrameRendered().catch(() => undefined);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.events.emit('scene.progress', { completed: groups.length, total: groups.length, stage: 'reveal' });
    TwinLog.info(`场景逐个实体显示完成（${groups.length} 个），用时 ${Math.round(performance.now() - started)} ms`);
    await this.whenFrameRendered();
    if (!stale()) this.events.emit('scene.revealed', { sceneId: this.document!.sceneId, instanceId: this.instanceId });
  }
  private applyEntityOutlines(groups: Array<{ id: string; entityIds: string[]; color: string; occluded: boolean }>): void {
    for (const existing of this.outlineFx.list()) if (existing.id.startsWith('entity-outline-')) this.outlineFx.remove(existing.id);
    for (const group of groups) {
      this.outlineFx.set(group.id, group.entityIds.map(entityId => ({ entityId })), {
        color: group.color, thickness: 2, strength: 6, ...(group.occluded ? {} : { hiddenColor: group.color }),
      });
    }
  }
  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.state = 'context-lost';
    this.loadGeneration++;
    this.loader?.abort();
    this.cancelTransition();
    this.rejectFrames(new TwinError('E_CONTEXT_LOST', 'WebGL context is lost'));
    this.events.emit('viewer.contextLost', { viewerId: this.viewerId });
    // No automatic downgrade (profile follows the URL only): report it, the page decides whether to reload with ?gpu=compact.
    if (this.gpuBudget.profile !== 'compact') TwinLog.warn('WebGL 上下文丢失（显存不足或驱动重置）。可在地址中加 ?gpu=compact 使用低显存模式');
  };
  private onContextRestored = () => {
    if (this.state === 'disposed') return;
    this.contextLost = false;
    this.entityFx.restoreGpu();
    this.state = this.graph ? 'ready' : 'created';
    this.lastFrame = performance.now();
    this.events.emit('viewer.contextRestored', { viewerId: this.viewerId });
  };
  private frame = (now: number) => {
    if (this.state === 'disposed' || this.contextLost) return;
    try {
      const deltaMs = this.lastFrame ? Math.max(0, now - this.lastFrame) : 0;
      this.lastFrame = now;
      if (this.transition) {
        const transition = this.transition;
        const t = Math.min(1, (now - transition.start) / transition.duration);
        const eased = t * t * (3 - 2 * t);
        this.viewCamera.position.lerpVectors(transition.fromPosition, transition.toPosition, eased);
        this.controls.target.lerpVectors(transition.fromTarget, transition.toTarget, eased);
        if (t === 1) { this.transition = null; transition.resolve(); this.events.emit('camera.transitionEnded', { cancelled: false }); }
      }
      const extensionCamera = this.extensions.cameraControlledBy !== null || this.cuts !== null;
      if (extensionCamera) this.controls.enabled = false;
      else if (this.navFx.mode === 'RTS') {
        if (!this.gizmo.dragging) this.controls.enabled = true;
        this.controls.update(deltaMs / 1000);
        this.limitFx.clamp(this.viewCamera);
      } else {
        this.controls.enabled = false;
        this.viewCamera.lookAt(this.controls.target);
      }
      if (this.follow && this.state === 'ready') {
        if (!this.follow.entity.inScene) this.follow = null;
        else {
          const center = this.entityFx.box(this.follow.entity).getCenter(new THREE.Vector3());
          const delta = center.clone().sub(this.follow.last);
          if (delta.lengthSq() > 0) { this.viewCamera.position.add(delta); this.controls.target.add(delta); this.follow.last.copy(center); }
        }
      }
      if (!extensionCamera) this.navFx.frame(deltaMs / 1000, this.transition !== null);
      if (this.state === 'ready') {
        const size = this.renderer.getSize(new THREE.Vector2());
        this.entityFx.motion.frame(now, deltaMs / 1000);
        this.entityFx.frame({ seconds: now / 1000, camera: this.viewCamera, viewport: { width: size.x, height: size.y } });
        this.toolsFx.frame();
        this.envFx.frame(now, deltaMs / 1000);
        this.extensions.frame(deltaMs / 1000, now);
      }
      if (this.graph && this.state === 'ready') {
        const playback = this.playback;
        if (playback.state.playing) {
          playback.state.timeMs += deltaMs * playback.state.rate;
          if (playback.state.timeMs >= playback.state.durationMs) {
            if (playback.loop && playback.state.durationMs > 0) playback.state.timeMs %= playback.state.durationMs;
            else { playback.state.timeMs = playback.state.durationMs; playback.state.playing = false; this.events.emit('animation.finished', this.animations.getState()); }
          }
        }
        this.applyPlayback();
        this.applyCameraCuts();
        this.updateSelectionBox();
      }
      this.renderer.info.reset();
      this.renderFrame(deltaMs / 1000);
      if (this.state === 'ready' && deltaMs > 0) {
        this.frameTimes.push(deltaMs);
        if (this.frameTimes.length > 20000) this.frameTimes.shift();
      }
      this.totalFrames++;
      const waiters = this.frameWaiters.splice(0);
      for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.resolve(); }
    } catch (error) {
      this.state = 'failed';
      this.renderer.setAnimationLoop(null);
      this.rejectFrames(this.report(error));
    }
  };
  whenFrameRendered(): Promise<void> {
    this.alive();
    if (this.contextLost) return Promise.reject(new TwinError('E_CONTEXT_LOST', 'Cannot commit a frame without a context'));
    if (this.state === 'failed') return Promise.reject(new TwinError('E_SCENE_NOT_READY', 'Reload the failed Viewer before waiting for a frame'));
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: setTimeout(() => {
        this.frameWaiters = this.frameWaiters.filter(waiter => waiter !== entry);
        reject(new TwinError('E_SCENE_NOT_READY', 'Frame commit timed out'));
      }, 10000) };
      this.frameWaiters.push(entry);
    });
  }
  private rejectFrames(error: TwinError): void {
    for (const waiter of this.frameWaiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(error); }
  }
  readonly diagnostics = {
    getMetrics: (): ViewerMetrics => {
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      const mean = this.frameTimes.length ? this.frameTimes.reduce((sum, value) => sum + value, 0) / this.frameTimes.length : 0;
      return {
        viewerId: this.viewerId, state: this.state, sceneRevision: this.document?.sceneRevision || null,
        width: size.x, height: size.y, pixelRatio: this.renderer.getPixelRatio(),
        gpuProfile: this.gpuBudget.profile, textureMaxSize: Number.isFinite(this.gpuBudget.textureMaxSize) ? this.gpuBudget.textureMaxSize : null,
        averageFps: mean ? 1000 / mean : 0, p95FrameMs: percentile(this.frameTimes, 0.95),
        frames: this.totalFrames,
        drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles,
        geometries: this.renderer.info.memory.geometries, textures: this.renderer.info.memory.textures,
        entities: this.graph?.entities.size || 0,
        parts: this.graph ? [...this.graph.entities.values()].reduce((sum, entity) => sum + entity.parts.size, 0) : 0,
        instances: this.graph ? [...this.graph.instanceMeshes].reduce((sum, mesh) => sum + mesh.count, 0) : 0,
        annotations: this.annotationsList.length,
        coverings: this.entityFx.coveringCount, entityListeners: this.entityFx.listenerCount(), outlineGroups: this.outlineFx.list().length,
        listeners: this.events.count(),
        note: 'Observed local metrics; geometry/texture counts are not VRAM bytes. Synthetic fixtures are not target-hardware acceptance.',
      };
    },
    reset: () => { this.frameTimes = []; this.totalFrames = 0; },
    exportSession: () => ({ version: SDK_VERSION, timestamp: new Date().toISOString(), capabilities: this.getCapabilities(), metrics: this.diagnostics.getMetrics() }),
    getNodePose: (ref: Required<NodeRef>): { position: Vec3; quaternion: [number, number, number, number]; explodeOffset: Vec3 } => {
      const part = this.ready(true).part(ref);
      return { position: toVec3(part.node.position), quaternion: part.node.quaternion.toArray(), explodeOffset: part.wrapper ? toVec3(part.wrapper.position) : [0, 0, 0] };
    },
  };
  dispose(): void {
    if (this.state === 'disposed') return;
    this.loadGeneration++;
    this.loader?.abort();
    this.state = 'disposed';
    this.clearScene(new TwinError('E_VIEWER_DISPOSED', 'Viewer disposed'));
    this.outlineFx.dispose();
    window.removeEventListener('keydown', this.onKeyDown);
    this.navFx.dispose();
    this.toolsFx.dispose();
    this.envFx.dispose();
    this.entityFx.dispose();
    this.overlayLayer.remove();
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('start', this.onControlsStart);
    this.controls.removeEventListener('change', this.onCameraChange);
    this.controls.dispose();
    this.gizmo.removeEventListener('dragging-changed', this.onGizmoDragging);
    this.gizmo.removeEventListener('objectChange', this.onGizmoObjectChange);
    this.gizmo.removeEventListener('mouseUp', this.onGizmoEnd);
    this.gizmo.dispose();
    const canvas = this.renderer.domElement;
    clearTimeout(this.hoverTimer);
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    canvas.removeEventListener('dblclick', this.onDoubleClick);
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    for (const helper of [...this.helpers, this.selectionBox]) {
      if (helper instanceof THREE.Mesh || helper instanceof THREE.LineSegments) {
        helper.geometry.dispose();
        for (const material of Array.isArray(helper.material) ? helper.material : [helper.material]) material.dispose();
      }
    }
    this.world.traverse(object => { const light = object as ShadowLight; if (light.isLight && light.shadow) light.shadow.dispose(); });
    this.world.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
    this.events.clear();
    this.rejectFrames(new TwinError('E_VIEWER_DISPOSED', 'Viewer disposed'));
  }
}

/** Creates a viewer; prints the SDK signature once and adds Chinese console logging for API calls and events (see TwinLog). */
export function createTwinViewer(options: ViewerOptions): TwinViewer {
  printSignature();
  const viewer = new TwinViewer(options);
  instrumentViewer(viewer);
  return viewer;
}

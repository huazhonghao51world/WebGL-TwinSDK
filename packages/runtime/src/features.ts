import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const ColorAdjustShader = {
  uniforms: { tDiffuse: { value: null }, saturation: { value: 1 }, contrast: { value: 1 }, filterMode: { value: 0 }, filterIntensity: { value: 1 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float saturation; uniform float contrast; uniform int filterMode; uniform float filterIntensity; varying vec2 vUv;
  void main() {
    vec4 color = texture2D(tDiffuse, vUv);
    float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 rgb = mix(vec3(luma), color.rgb, saturation);
    rgb = (rgb - 0.18) * contrast + 0.18;
    vec3 filtered = rgb;
    if (filterMode == 1) filtered = vec3(dot(rgb, vec3(0.2126, 0.7152, 0.0722)));
    else if (filterMode == 2) filtered = vec3(dot(rgb, vec3(0.393, 0.769, 0.189)), dot(rgb, vec3(0.349, 0.686, 0.168)), dot(rgb, vec3(0.272, 0.534, 0.131)));
    else if (filterMode == 3) filtered = rgb * vec3(0.85, 0.95, 1.15);
    else if (filterMode == 4) filtered = rgb * vec3(1.15, 1.0, 0.82);
    gl_FragColor = vec4(max(mix(rgb, filtered, filterIntensity), 0.0), color.a);
  }`,
};
const FILTER_MODES: Record<string, number> = { none: 0, grayscale: 1, sepia: 2, cold: 3, warm: 4 };
import { IdSchema, TwinError, Vec3Schema, parseWith, z, type NodeRef } from '@twin/contracts';
import type { SceneGraph } from './graph.js';
import type { ViewerEvents } from './types.js';
import {
  BoxSelectSchema, CameraLimitsSchema, DEFAULT_CAMERA_LIMITS, OutlineStyleSchema, RefSchema,
  type BoxSelectOptions, type CameraLimits, type OutlineStyle, type ResolvedCameraLimits, type ScreenRect,
} from './feature-types.js';
export * from './feature-types.js';

export interface FeatureHost {
  world: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  container: HTMLElement;
  /** Ready scene graph; throws the Viewer's standard lifecycle errors. */
  graph(): SceneGraph;
  peekGraph(): SceneGraph | null;
  /** Low GPU memory profile is active. */
  compact?(): boolean;
  occluded(point: THREE.Vector3, ref?: NodeRef): boolean;
  emit<K extends keyof ViewerEvents>(name: K, event: ViewerEvents[K]): void;
}

/* ------------------------------------------------------------------ outline */

const SELECTION = '__selection';
const MAX_OUTLINE_GROUPS = 8;

export class OutlineFeature {
  private composer: EffectComposer | null = null;
  private output: OutputPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private color: ShaderPass | null = null;
  private postActive = false;
  private groups = new Map<string, { pass: OutlinePass; refs: NodeRef[]; style: z.infer<typeof OutlineStyleSchema> }>();
  constructor(private readonly host: FeatureHost) {}

  get active(): boolean { return this.postActive || [...this.groups.values()].some(group => group.pass.selectedObjects.length > 0); }

  private ensureComposer(): EffectComposer {
    if (this.composer) return this.composer;
    const size = this.host.renderer.getSize(new THREE.Vector2()).multiplyScalar(this.host.renderer.getPixelRatio());
    // Low-end GPUs: plain 8-bit target without MSAA (multisampled half-float targets are poorly supported).
    const compact = this.host.compact?.() === true;
    const target = new THREE.WebGLRenderTarget(size.x, size.y, compact ? {} : { type: THREE.HalfFloatType, samples: 4 });
    const composer = new EffectComposer(this.host.renderer, target);
    composer.addPass(new RenderPass(this.host.world, this.host.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0, 0.4, 0.85);
    this.bloom.enabled = false;
    composer.addPass(this.bloom);
    this.color = new ShaderPass(ColorAdjustShader);
    this.color.enabled = false;
    composer.addPass(this.color);
    this.output = new OutputPass();
    composer.addPass(this.output);
    this.composer = composer;
    this.resize();
    return composer;
  }
  private apply(id: string, refs: NodeRef[], style: z.infer<typeof OutlineStyleSchema>, graph: SceneGraph): void {
    const meshes: THREE.Object3D[] = [];
    for (const ref of refs) {
      const result = graph.meshesFor(ref);
      if (result.instanced) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `Outline is unavailable for instanced entity ${ref.entityId}; use selection box or appearance state`);
      meshes.push(...result.meshes);
    }
    let group = this.groups.get(id);
    if (!group) {
      if (this.groups.size >= MAX_OUTLINE_GROUPS + 1) throw new TwinError('E_QUEUE_LIMIT', `At most ${MAX_OUTLINE_GROUPS} outline groups are supported`);
      const composer = this.ensureComposer();
      const size = this.host.renderer.getSize(new THREE.Vector2());
      const pass = new OutlinePass(size, this.host.world, this.host.camera);
      composer.insertPass(pass, 1);
      group = { pass, refs, style };
      this.groups.set(id, group);
    }
    group.refs = refs;
    group.style = style;
    const pass = group.pass;
    pass.selectedObjects = meshes;
    graph.pin(`outline:${id}`, meshes);
    pass.visibleEdgeColor.set(style.color);
    pass.hiddenEdgeColor.set(style.hiddenColor || style.color).multiplyScalar(style.hiddenColor ? 1 : 0.35);
    pass.edgeThickness = style.thickness;
    pass.edgeStrength = style.strength;
    pass.edgeGlow = style.glow;
    pass.pulsePeriod = style.pulseMs / 1000;
  }
  set(id: string, refs: NodeRef[], style: OutlineStyle = {}): void {
    const graph = this.host.graph();
    parseWith(IdSchema, id);
    if (id === SELECTION) throw new TwinError('E_INVALID_ARGUMENT', 'Outline group id is reserved');
    const parsedRefs = parseWith(z.array(RefSchema).max(10000), refs);
    for (const ref of parsedRefs) {
      graph.entity(ref.entityId);
      if (ref.nodeKey) graph.part({ entityId: ref.entityId, nodeKey: ref.nodeKey });
    }
    this.apply(id, parsedRefs, parseWith(OutlineStyleSchema, style), graph);
  }
  /** Selection outline; returns false when the reference cannot be outlined so the caller can fall back. */
  setSelection(ref: NodeRef | null, style: OutlineStyle): boolean {
    const graph = this.host.peekGraph();
    if (!ref || !graph) { this.remove(SELECTION); return true; }
    if (graph.meshesFor(ref).instanced) { this.remove(SELECTION); return false; }
    this.apply(SELECTION, [ref], parseWith(OutlineStyleSchema, style), graph);
    return true;
  }
  remove(id: string): void {
    const group = this.groups.get(id);
    if (!group) return;
    this.host.peekGraph()?.pin(`outline:${id}`, []);
    this.composer?.removePass(group.pass);
    group.pass.dispose();
    this.groups.delete(id);
  }
  clear(includeSelection = false): void {
    for (const id of [...this.groups.keys()]) if (includeSelection || id !== SELECTION) this.remove(id);
  }
  list(): Array<{ id: string; refs: NodeRef[]; style: z.infer<typeof OutlineStyleSchema> }> {
    return [...this.groups].filter(([id]) => id !== SELECTION).map(([id, group]) => ({ id, refs: structuredClone(group.refs), style: { ...group.style } }));
  }
  /** Re-resolves meshes after the scene graph changed (visibility, isolate, reload). */
  refresh(): void {
    const graph = this.host.peekGraph();
    for (const [id, group] of this.groups) {
      if (!graph) { group.pass.selectedObjects = []; continue; }
      try { this.apply(id, group.refs.filter(ref => graph.entities.has(ref.entityId)), group.style, graph); }
      catch { group.pass.selectedObjects = []; graph.pin(`outline:${id}`, []); }
    }
  }
  /** Scene post settings (wdpapi SetScenePostSettings): saturation, contrast, colour filter and bloom. */
  setPost(settings: { saturation: number; contrast: number; bloomIntensity: number; bloomThreshold: number; filter: string; filterIntensity: number }): void {
    const needsColor = settings.saturation !== 1 || settings.contrast !== 1 || settings.filter !== 'none';
    const needsBloom = settings.bloomIntensity > 0;
    if (!needsColor && !needsBloom && !this.composer) return;
    this.ensureComposer();
    this.color!.enabled = needsColor;
    this.color!.uniforms.saturation.value = settings.saturation;
    this.color!.uniforms.contrast.value = settings.contrast;
    this.color!.uniforms.filterMode.value = FILTER_MODES[settings.filter] ?? 0;
    this.color!.uniforms.filterIntensity.value = settings.filterIntensity;
    this.bloom!.enabled = needsBloom;
    this.bloom!.strength = settings.bloomIntensity;
    this.bloom!.threshold = settings.bloomThreshold;
    this.postActive = needsColor || needsBloom;
  }
  render(deltaSeconds: number): void { this.composer!.render(deltaSeconds); }
  resize(): void {
    if (!this.composer) return;
    const size = this.host.renderer.getSize(new THREE.Vector2());
    this.composer.setPixelRatio(this.host.renderer.getPixelRatio());
    this.composer.setSize(size.x, size.y);
  }
  dispose(): void {
    this.clear(true);
    this.output?.dispose();
    this.bloom?.dispose();
    this.color?.dispose();
    this.composer?.dispose();
    this.composer = null;
  }
}

/* ------------------------------------------------------------ camera limits */

export class CameraLimitFeature {
  private limits: ResolvedCameraLimits = structuredClone(DEFAULT_CAMERA_LIMITS);
  constructor(private readonly controls: OrbitControls) { this.apply(); }
  set(input: CameraLimits): ResolvedCameraLimits {
    const parsed = parseWith(CameraLimitsSchema, input);
    const next = { ...this.limits };
    for (const [key, value] of Object.entries(parsed)) if (value !== undefined) (next as Record<string, unknown>)[key] = value;
    if (next.minDistance > next.maxDistance || next.minPolarAngle > next.maxPolarAngle) {
      throw new TwinError('E_INVALID_ARGUMENT', 'Merged camera limits are inconsistent');
    }
    this.limits = next;
    this.apply();
    return this.get();
  }
  get(): ResolvedCameraLimits { return structuredClone(this.limits); }
  reset(): void { this.limits = structuredClone(DEFAULT_CAMERA_LIMITS); this.apply(); }
  private apply(): void {
    const controls = this.controls;
    controls.minDistance = this.limits.minDistance;
    controls.maxDistance = this.limits.maxDistance;
    controls.minPolarAngle = this.limits.minPolarAngle;
    controls.maxPolarAngle = this.limits.maxPolarAngle;
    controls.minAzimuthAngle = this.limits.minAzimuthAngle ?? -Infinity;
    controls.maxAzimuthAngle = this.limits.maxAzimuthAngle ?? Infinity;
    controls.enableRotate = this.limits.enableRotate;
    controls.enablePan = this.limits.enablePan;
    controls.enableZoom = this.limits.enableZoom;
  }
  /** Keeps the orbit target inside the configured bounds, translating the camera with it. */
  clamp(camera: THREE.Camera): void {
    const bounds = this.limits.targetBounds;
    if (!bounds) return;
    const target = this.controls.target;
    const clamped = target.clone().clamp(new THREE.Vector3(...bounds.min), new THREE.Vector3(...bounds.max));
    if (clamped.equals(target)) return;
    camera.position.add(clamped.clone().sub(target));
    target.copy(clamped);
  }
}

/* ---------------------------------------------------------- box selection */

export class BoxSelectFeature {
  private session: { reject: (error: TwinError) => void; cleanup: () => void } | null = null;
  constructor(private readonly host: FeatureHost, private readonly layer: () => HTMLElement) {}
  select(rect: ScreenRect, input: BoxSelectOptions = {}): NodeRef[] {
    const graph = this.host.graph();
    const area = parseWith(z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative() }).strict(), rect);
    const options = parseWith(BoxSelectSchema, input);
    const refs: NodeRef[] = [];
    const corner = new THREE.Vector3();
    this.host.camera.updateMatrixWorld();
    const view = this.host.renderer.domElement.getBoundingClientRect();
    const test = (box: THREE.Box3): boolean => {
      if (box.isEmpty()) return false;
      let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let front = false;
      for (let index = 0; index < 8; index++) {
        corner.set(index & 1 ? box.max.x : box.min.x, index & 2 ? box.max.y : box.min.y, index & 4 ? box.max.z : box.min.z).project(this.host.camera);
        if (corner.z > 1) continue;
        front = true;
        const x = (corner.x + 1) * view.width / 2;
        const y = (1 - corner.y) * view.height / 2;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      if (!front) return false;
      const right = area.x + area.width;
      const bottom = area.y + area.height;
      return options.match === 'contain'
        ? minX >= area.x && maxX <= right && minY >= area.y && maxY <= bottom
        : maxX >= area.x && minX <= right && maxY >= area.y && minY <= bottom;
    };
    for (const entity of graph.entities.values()) {
      const entityId = entity.definition.entityId;
      if (!graph.isVisible(entityId)) continue;
      if (options.mode === 'node' && entity.parts.size) {
        for (const nodeKey of entity.parts.keys()) if (test(graph.box({ entityId, nodeKey }))) refs.push({ entityId, nodeKey });
      } else if (test(graph.box({ entityId }))) refs.push({ entityId });
    }
    return refs;
  }
  start(input: BoxSelectOptions = {}): Promise<{ rect: ScreenRect; refs: NodeRef[] }> {
    this.host.graph();
    const options = parseWith(BoxSelectSchema, input);
    this.cancel();
    const canvas = this.host.renderer.domElement;
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;border:1px dashed #7fd8ff;background:rgba(47,140,255,.15);pointer-events:none;display:none';
    this.layer().append(box);
    const wasEnabled = this.host.controls.enabled;
    this.host.controls.enabled = false;
    canvas.style.cursor = 'crosshair';
    let origin: { x: number; y: number } | null = null;
    return new Promise((resolve, reject) => {
      const local = (event: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        return { x: Math.min(Math.max(event.clientX - rect.left, 0), rect.width), y: Math.min(Math.max(event.clientY - rect.top, 0), rect.height) };
      };
      const area = (point: { x: number; y: number }): ScreenRect => ({
        x: Math.min(origin!.x, point.x), y: Math.min(origin!.y, point.y), width: Math.abs(point.x - origin!.x), height: Math.abs(point.y - origin!.y),
      });
      const down = (event: PointerEvent) => {
        if (event.button !== 0) return;
        event.stopImmediatePropagation();
        origin = local(event);
        canvas.setPointerCapture(event.pointerId);
      };
      const move = (event: PointerEvent) => {
        if (!origin) return;
        const rect = area(local(event));
        Object.assign(box.style, { display: 'block', left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      };
      const up = (event: PointerEvent) => {
        if (!origin) return;
        event.stopImmediatePropagation();
        const rect = area(local(event));
        cleanup();
        try {
          const refs = this.select(rect, options);
          this.host.emit('picking.boxSelected', { rect, refs });
          resolve({ rect, refs });
        } catch (error) { reject(error); }
      };
      const cleanup = () => {
        canvas.removeEventListener('pointerdown', down, true);
        canvas.removeEventListener('pointermove', move, true);
        canvas.removeEventListener('pointerup', up, true);
        box.remove();
        canvas.style.cursor = '';
        this.host.controls.enabled = wasEnabled;
        this.session = null;
      };
      canvas.addEventListener('pointerdown', down, true);
      canvas.addEventListener('pointermove', move, true);
      canvas.addEventListener('pointerup', up, true);
      this.session = { reject, cleanup };
    });
  }
  get active(): boolean { return this.session !== null; }
  cancel(): void {
    const session = this.session;
    if (!session) return;
    session.cleanup();
    session.reject(new TwinError('E_OPERATION_CANCELLED', 'Box selection was cancelled'));
  }
}

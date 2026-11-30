import * as THREE from 'three';
import { TwinError, type NodeMetadata, type NodeRef, type SceneDocument, type SceneEntity, type Vec3 } from '@twin/contracts';
import { colorMaterial, instantiate, type LoadedAsset } from './assets.js';
import { ObjectBvh, PROXY_LAYER, accelerate, lazyMatrix, transforms } from './picking.js';

/** Built-in materials whose shaders support BatchedMesh. */
const BATCHABLE_MATERIALS = new Set([
  'MeshStandardMaterial', 'MeshPhysicalMaterial', 'MeshBasicMaterial', 'MeshLambertMaterial', 'MeshPhongMaterial', 'MeshToonMaterial', 'MeshMatcapMaterial',
]);
const VISIBLE_STAMP = Symbol('twinVisibleStamp');
type Stamped = THREE.Object3D & { [VISIBLE_STAMP]?: number };

const IDENTITY = new THREE.Matrix4();
const cullMatrix = new THREE.Matrix4();
const cullFrustum = new THREE.Frustum();
const SORT_FLOAT = new Float32Array(1);
const SORT_BITS = new Uint32Array(SORT_FLOAT.buffer);
const SORT_COUNTS = new Uint32Array(256);
/** Auto-instancing: repeated static meshes nearer than this (metres, XZ grid) share one InstancedMesh, so frustum culling stays effective. */
const INSTANCE_CELL = 24;
const MIN_INSTANCES = 3;
const ZERO_SCALE = new THREE.Vector3(0, 0, 0);
const PROXY_MASK = (1 << PROXY_LAYER) >>> 0;
const instanceMatrix = new THREE.Matrix4();
const parentInverse = new THREE.Matrix4();
/**
 * Repeated static meshes of one entity (same geometry + material) drawn as one InstancedMesh. The original meshes
 * stay in the hierarchy on PROXY_LAYER: picking, node visibility, bounds and getMeshes() keep using them; a member
 * that gets its own material (tint, outline pin, extension swap) is drawn by itself until it shares again.
 */
interface AutoInstance {
  mesh: THREE.InstancedMesh;
  /** Entity whose meshes this instance draws. */
  entityId: string;
  members: THREE.Mesh[];
  /** Last uploaded world matrix per member (NaN = never). */
  matrices: Float64Array;
  shown: Uint8Array;
}
function rigidOrthogonal(matrix: THREE.Matrix4): boolean {
  // InstancedMesh cannot flip winding per instance and its normal matrix assumes no shear.
  if (!(matrix.determinant() > 0)) return false;
  const e = matrix.elements;
  const dot = (a: number, b: number) => e[a] * e[b] + e[a + 1] * e[b + 1] + e[a + 2] * e[b + 2];
  const len = (a: number) => Math.sqrt(dot(a, a));
  const lx = len(0); const ly = len(4); const lz = len(8);
  return Math.abs(dot(0, 4)) < 1e-5 * lx * ly && Math.abs(dot(0, 8)) < 1e-5 * lx * lz && Math.abs(dot(4, 8)) < 1e-5 * ly * lz;
}
interface BatchInternals {
  _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array; _multiDrawCount: number; _visibilityChanged: boolean;
  _indirectTexture: THREE.DataTexture; _instanceInfo: unknown[]; _geometryInfo: Array<{ start: number; count: number }>;
}
/**
 * BatchedMesh whose per-instance frustum culling and depth sort run over cached world bounding spheres in typed
 * arrays (same tests and order as three.js r180, without re-reading the matrix texture every pass).
 */
class FastBatchedMesh extends THREE.BatchedMesh {
  /** World bounding sphere (x, y, z, r) per instance id. */
  spheres = new Float32Array(0);
  /** Local bounding sphere (x, y, z, r) per instance id. */
  localSpheres = new Float32Array(0);
  shown = new Uint8Array(0);
  starts = new Int32Array(0);
  counts = new Int32Array(0);
  private keys = new Uint32Array(0);
  private ids = new Uint32Array(0);
  private swapKeys = new Uint32Array(0);
  private swapIds = new Uint32Array(0);
  /** Call after all instances were added. */
  seal(): void {
    const internals = this as unknown as BatchInternals;
    const n = internals._instanceInfo.length;
    this.spheres = new Float32Array(n * 4); this.localSpheres = new Float32Array(n * 4);
    this.shown = new Uint8Array(n).fill(1);
    this.starts = new Int32Array(n); this.counts = new Int32Array(n);
    this.keys = new Uint32Array(n); this.ids = new Uint32Array(n); this.swapKeys = new Uint32Array(n); this.swapIds = new Uint32Array(n);
    const sphere = new THREE.Sphere();
    for (let id = 0; id < n; id++) {
      const geometryId = this.getGeometryIdAt(id);
      const info = internals._geometryInfo[geometryId];
      this.starts[id] = info.start; this.counts[id] = info.count;
      this.getBoundingSphereAt(geometryId, sphere);
      this.localSpheres.set([sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius], id * 4);
    }
  }
  setInstanceTransform(id: number, matrix: THREE.Matrix4): void {
    this.setMatrixAt(id, matrix);
    const l = this.localSpheres; const e = matrix.elements; const o = id * 4;
    const x = l[o]; const y = l[o + 1]; const z = l[o + 2];
    this.spheres[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
    this.spheres[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    this.spheres[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    this.spheres[o + 3] = l[o + 3] * matrix.getMaxScaleOnAxis();
  }
  setInstanceShown(id: number, shown: boolean): void {
    if ((this.shown[id] === 1) === shown) return;
    this.shown[id] = shown ? 1 : 0;
    this.setVisibleAt(id, shown);
  }
  override onBeforeRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: THREE.Group): void {
    const internals = this as unknown as BatchInternals;
    if ((camera as THREE.ArrayCamera).isArrayCamera || !this.matrixWorld.equals(IDENTITY) || this.customSort || !this.perObjectFrustumCulled || !this.sortObjects) {
      super.onBeforeRender(renderer, scene, camera, geometry, material, group);
      return;
    }
    const index = geometry.getIndex();
    const bytes = index === null ? 1 : (index.array as Uint16Array | Uint32Array).BYTES_PER_ELEMENT;
    cullMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    cullFrustum.setFromProjectionMatrix(cullMatrix, camera.coordinateSystem, (camera as THREE.Camera & { reversedDepth?: boolean }).reversedDepth);
    const planes = cullFrustum.planes;
    const c = camera.matrixWorld.elements;
    const px = c[12]; const py = c[13]; const pz = c[14];
    // Camera forward (-Z) in world space, normalised like Vector3.transformDirection.
    let fx = -c[8]; let fy = -c[9]; let fz = -c[10];
    const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    const transparent = material.transparent;
    const spheres = this.spheres; const shown = this.shown;
    let keys = this.keys; let ids = this.ids; let swapKeys = this.swapKeys; let swapIds = this.swapIds;
    let count = 0;
    for (let id = 0, n = shown.length; id < n; id++) {
      if (!shown[id]) continue;
      const o = id * 4;
      const x = spheres[o]; const y = spheres[o + 1]; const z = spheres[o + 2]; const r = spheres[o + 3];
      let inside = true;
      for (let i = 0; i < 6; i++) {
        const plane = planes[i];
        if (plane.normal.x * x + plane.normal.y * y + plane.normal.z * z + plane.constant < -r) { inside = false; break; }
      }
      if (!inside) continue;
      SORT_FLOAT[0] = (x - px) * fx + (y - py) * fy + (z - pz) * fz;
      const bits = SORT_BITS[0];
      // Order-preserving float -> uint; transparent batches sort far-to-near.
      const key = bits & 0x80000000 ? ~bits >>> 0 : (bits | 0x80000000) >>> 0;
      keys[count] = transparent ? ~key >>> 0 : key;
      ids[count] = id;
      count++;
    }
    for (let shift = 0; shift < 32; shift += 8) {
      SORT_COUNTS.fill(0);
      for (let i = 0; i < count; i++) SORT_COUNTS[(keys[i] >>> shift) & 0xff]++;
      let sum = 0;
      for (let b = 0; b < 256; b++) { const v = SORT_COUNTS[b]; SORT_COUNTS[b] = sum; sum += v; }
      for (let i = 0; i < count; i++) { const at = SORT_COUNTS[(keys[i] >>> shift) & 0xff]++; swapKeys[at] = keys[i]; swapIds[at] = ids[i]; }
      [keys, swapKeys] = [swapKeys, keys]; [ids, swapIds] = [swapIds, ids];
    }
    const starts = internals._multiDrawStarts; const counts = internals._multiDrawCounts;
    const indirect = internals._indirectTexture.image.data as Uint32Array;
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      starts[i] = this.starts[id] * bytes;
      counts[i] = this.counts[id];
      indirect[i] = id;
    }
    internals._indirectTexture.needsUpdate = true;
    internals._multiDrawCount = count;
    internals._visibilityChanged = false;
  }
}

interface Batch {
  mesh: FastBatchedMesh;
  /** Shared batch material (colour white when per-instance colours carry the tint). */
  material: THREE.Material;
  sourceMaterial: THREE.Material;
  pbr: string;
  colorable: boolean;
  draws: Draw[];
}
const MATERIAL_SKIP = new Set(['uuid', 'name', 'id', 'version', 'userData', 'type', '_listeners']);
const signatures = new WeakMap<THREE.Material, string>();
/**
 * Content key of a material: equal keys render identically. Exporters often give every mesh its own material
 * instance with identical settings, so batching by instance would batch nothing. The base colour of colour
 * materials is excluded: it becomes the per-instance batch colour (same result as material.color).
 */
function materialSignature(material: THREE.Material): string {
  let signature = signatures.get(material);
  if (signature !== undefined) return signature;
  const parts: string[] = [material.type];
  const colour = colorMaterial(material);
  for (const key of Object.keys(material).sort()) {
    if (MATERIAL_SKIP.has(key) || (colour && key === 'color')) continue;
    const value = (material as unknown as Record<string, unknown>)[key];
    if (typeof value === 'function') continue;
    if (value instanceof THREE.Texture) {
      parts.push(`${key}:tex:${value.source.uuid}:${value.offset.toArray()}:${value.repeat.toArray()}:${value.rotation}:${value.center.toArray()}:${value.channel}:${value.colorSpace}:${value.wrapS}:${value.wrapT}:${value.magFilter}:${value.minFilter}:${value.flipY}:${value.anisotropy}`);
    } else if (value instanceof THREE.Color) parts.push(`${key}:${value.getHexString()}`);
    else if (value && typeof (value as { toArray?: unknown }).toArray === 'function') parts.push(`${key}:${(value as { toArray(): number[] }).toArray()}`);
    else if (value === null || typeof value !== 'object') parts.push(`${key}:${String(value)}`);
    else parts.push(`${key}:${JSON.stringify(value)}`);
  }
  signature = parts.join('|');
  signatures.set(material, signature);
  return signature;
}
function pbrKey(definition: SceneEntity): string { return `${definition.material.metalness ?? ''}|${definition.material.roughness ?? ''}`; }
function geometrySignature(geometry: THREE.BufferGeometry): string {
  const attributes = Object.entries(geometry.attributes)
    .map(([name, attribute]) => `${name}:${attribute.itemSize}:${attribute.normalized ? 1 : 0}:${(attribute as THREE.BufferAttribute).array?.constructor.name ?? 'interleaved'}`)
    .sort().join(',');
  return `${attributes}|${geometry.index ? 'i' : 'n'}`;
}
/** Plain rigid single-material opaque meshes can be drawn by a BatchedMesh without any visual difference. */
function batchable(object: THREE.Mesh): boolean {
  if (object.constructor !== THREE.Mesh || Array.isArray(object.material)) return false;
  const material = object.material;
  if (!BATCHABLE_MATERIALS.has(material.type) || material.transparent || material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return false;
  const geometry = object.geometry;
  if (!geometry.attributes.position || geometry.groups.length > 1 || Object.keys(geometry.morphAttributes).length) return false;
  if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return false;
  return !object.onBeforeRender || object.onBeforeRender === THREE.Object3D.prototype.onBeforeRender;
}

export interface Part {
  metadata: NodeMetadata;
  node: THREE.Object3D;
  /** Created on first use (session visibility); plain scenes keep the asset hierarchy untouched like three.js. */
  wrapper: THREE.Group | null;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}
interface Draw {
  source: THREE.Mesh;
  mesh: THREE.Mesh;
  instance: number | null;
  entityId: string;
  nodeKey?: string;
  originalColor: THREE.Color;
  batch: Batch | null;
  batchId: number;
  /** Own material while drawn outside its batch (outlined, or PBR overrides differ from the batch). */
  standalone: THREE.Material | null;
  /**
   * Static batched leaf proxy taken out of its parent's `children` (its `parent` link is kept): three.js render,
   * shadow and matrix traversals never visit it; the graph keeps its matrixWorld current.
   */
  detached: boolean;
  /** Original (asset) material of a batched draw; its batch may merge several equal-looking materials. */
  sourceMaterial?: THREE.Material;
  /**
   * Asset material(s) of a standard mesh, shared like in a plain three.js scene. The mesh only gets private
   * copies while it is tinted or has PBR overrides (copy-on-write), and returns to these afterwards.
   */
  shared?: THREE.Material | THREE.Material[];
}
export interface EntityRender {
  definition: SceneEntity;
  root: THREE.Group;
  model: THREE.Object3D | null;
  parts: Map<string, Part>;
  draws: Draw[];
  asset: LoadedAsset | null;
}
interface VisualState { id: string; color: string; priority: number }

export class SceneGraph {
  readonly root = new THREE.Group();
  readonly entities = new Map<string, EntityRender>();
  readonly objects = new Map<THREE.Object3D, Draw[]>();
  readonly instanceMeshes = new Set<THREE.InstancedMesh>();
  private materials = new Set<THREE.Material>();
  private originals = new Map<THREE.Material, THREE.Color>();
  private originalPbr = new Map<THREE.Material, { metalness: number; roughness: number }>();
  private skeletons = new Set<THREE.Skeleton>();
  private styles = new Map<string, Map<string, VisualState>>();
  private dirtyBounds = new Set<THREE.InstancedMesh>();
  private isolated: string | null = null;
  private readonly batches: Batch[] = [];
  private readonly pins = new Map<string, Set<Draw>>();
  private visibleStamp = 0;
  /** Objects with stable world bounds, tracked for the pick BVH and batch transforms. */
  private tracked: THREE.Object3D[] = [];
  private trackedDraw: Array<Draw | null> = [];
  private trackIndex = new Map<THREE.Object3D, number>();
  /** Last seen world matrix per tracked object (Float64 compares exactly with Matrix4.elements). */
  private trackedMatrices = new Float64Array(0);
  /** Skinned / morphed meshes: bounds depend on the pose, so they are always ray candidates. */
  private unbounded: THREE.Object3D[] = [];
  private bvh: ObjectBvh | null = null;
  private boundsCurrent = false;
  private boundsEpoch = -1;
  private readonly autoInstances: AutoInstance[] = [];
  private readonly autoMembers = new WeakSet<THREE.Object3D>();
  private readonly autoPins = new Map<string, Set<THREE.Object3D>>();
  private readonly forcedStandalone = new Set<THREE.Object3D>();
  /** Something that casts shadows moved / appeared / disappeared since the last consumeShadowDirty(). */
  private shadowDirty = true;
  private casterMoved = false;
  private visibleCount = -1;

  constructor(readonly document: SceneDocument, assets: Map<string, LoadedAsset>, options: { autoInstancing?: boolean } = {}) {
    const batches = new Map<string, Draw[]>();
    const standardBatches = new Map<string, Draw[]>();
    try {
      for (const definition of document.entities) {
        const root = new THREE.Group();
        root.name = definition.entityId;
        const asset = definition.assetRef ? assets.get(`${definition.assetRef.assetId}@${definition.assetRef.assetRevision}`) : null;
        if (definition.assetRef && !asset) throw new TwinError('E_ASSET_LOAD_FAILED', `Missing asset for ${definition.entityId}`);
        const render: EntityRender = { definition, root, model: null, parts: new Map(), draws: [], asset: asset || null };
        this.entities.set(definition.entityId, render);
        if (asset) {
          const model = instantiate(asset);
          render.model = model;
          const nodeIndices = new Map<number, THREE.Object3D>();
          model.traverse(object => {
            const index: unknown = object.userData.twinNodeIndex;
            if (typeof index === 'number') nodeIndices.set(index, object);
            if (object instanceof THREE.SkinnedMesh) this.skeletons.add(object.skeleton);
          });
          const semanticNodes = new Map<THREE.Object3D, string>();
          for (const metadata of asset.metadata.nodes) {
            const node = metadata.nodeIndex === undefined ? undefined : nodeIndices.get(metadata.nodeIndex);
            if (!node || !node.parent) throw new TwinError('E_ASSET_LOAD_FAILED', `Cannot map node ${metadata.nodeKey}`);
            render.parts.set(metadata.nodeKey, { metadata, node, wrapper: null, position: node.position.clone(), quaternion: node.quaternion.clone() });
            semanticNodes.set(node, metadata.nodeKey);
          }
          model.traverse(object => {
            if (!(object instanceof THREE.Mesh)) return;
            // [native-three 0.5.6] 静态矩阵优化已注释：保持 three.js 原生 matrixAutoUpdate 行为。
            // if (!asset.metadata.clips.length && !asset.gltf.animations.length && !semanticNodes.has(object)) { object.updateMatrix(); object.matrixAutoUpdate = false; }
            let ancestor: THREE.Object3D | null = object;
            while (ancestor && !semanticNodes.has(ancestor)) ancestor = ancestor.parent;
            const nodeKey = ancestor ? semanticNodes.get(ancestor) : undefined;
            const sourceMaterial = Array.isArray(object.material) ? object.material[0] : object.material;
            const originalColor = colorMaterial(sourceMaterial) ? sourceMaterial.color.clone() : new THREE.Color('#ffffff');
            const draw: Draw = { source: object, mesh: object, instance: null, entityId: definition.entityId, nodeKey, originalColor, batch: null, batchId: -1, standalone: null, detached: false };
            render.draws.push(draw);
            if (definition.renderMode === 'instanced') {
              if (object instanceof THREE.SkinnedMesh || Array.isArray(object.material) || asset.metadata.clips.length) {
                throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Instancing requires rigid, single-material primitives without animation clips');
              }
              const key = `${definition.assetRef!.assetId}@${definition.assetRef!.assetRevision}:${object.geometry.uuid}:${object.material.uuid}:${definition.material.metalness}:${definition.material.roughness}`;
              const batch = batches.get(key) || [];
              batch.push(draw);
              batches.set(key, batch);
            // [native-three 0.5.6] BatchedMesh 按材质合批已注释：每个 Mesh 由 three.js 原生逐个绘制。
            // } else if (batchable(object)) {
            //   const key = `${materialSignature(object.material as THREE.Material)}|${pbrKey(definition)}|${geometrySignature(object.geometry)}`;
            //   draw.sourceMaterial = object.material as THREE.Material;
            //   const batch = standardBatches.get(key) || [];
            //   batch.push(draw);
            //   standardBatches.set(key, batch);
            //   object.layers.set(PROXY_LAYER);
            //   accelerate(object);
            //   this.objects.set(object, [draw]);
            } else {
              // 与原生 three.js 一致：直接使用模型自带（可共享）材质；染色 / PBR 覆写时才复制（见 paint）。
              draw.shared = object.material;
              object.castShadow = true;
              object.receiveShadow = true;
              // 拾取加速（three-mesh-bvh）只影响射线拾取，不参与渲染：0.5.7 恢复。
              accelerate(object);
              this.objects.set(object, [draw]);
            }
          });
          // Instanced entities keep a non-rendered transform tree for stable nodes and exact parent-space motion.
          if (definition.renderMode === 'standard') {
            root.add(model);
            // Animated assets move nodes every frame; only static assets are instanced.
            if (options.autoInstancing !== false && !asset.gltf.animations.length && !asset.metadata.clips.length) this.instanceRepeated(render);
          }
        }
      }
      for (const render of this.entities.values()) {
        const parent = render.definition.parentId ? this.entities.get(render.definition.parentId)!.root : this.root;
        parent.add(render.root);
        this.applyTransform(render);
      }
      for (const draws of batches.values()) {
        const first = draws[0];
        const source = first.source.material;
        if (Array.isArray(source)) throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'Multi-material instancing is unavailable');
        const material = this.cloneMaterial(source);
        const definition = this.entities.get(first.entityId)!.definition;
        this.applyPbr(material, definition);
        if (colorMaterial(material)) material.color.set('#ffffff');
        const mesh = new THREE.InstancedMesh(first.source.geometry, material, draws.length);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        // Bounds are recomputed for dirty meshes before every render (see prepareRender).
        mesh.frustumCulled = true;
        mesh.receiveShadow = true;
        draws.forEach((draw, index) => { draw.mesh = mesh; draw.instance = index; });
        this.instanceMeshes.add(mesh);
        this.root.add(mesh);
        this.objects.set(mesh, draws);
      }
      for (const draws of standardBatches.values()) this.buildBatch(draws);
      // [native-three 0.5.6] 惰性矩阵更新已注释：three.js 原生每帧 updateMatrix。
      // lazyMatrix(this.root);
      // for (const render of this.entities.values()) render.root.traverse(lazyMatrix);
      this.root.updateMatrixWorld(true);
      for (const render of this.entities.values()) for (const draw of render.draws) this.setDetached(draw, true);
      this.track();
      this.sync();
      for (const render of this.entities.values()) this.paint(render);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  private cloneMaterial(source: THREE.Material): THREE.Material {
    const result = source.clone();
    this.materials.add(result);
    if (colorMaterial(result)) this.originals.set(result, result.color.clone());
    if (result instanceof THREE.MeshStandardMaterial) this.originalPbr.set(result, { metalness: result.metalness, roughness: result.roughness });
    return result;
  }
  private releaseMaterial(material: THREE.Material): void {
    material.dispose();
    this.materials.delete(material);
    this.originals.delete(material);
    this.originalPbr.delete(material);
  }
  /** Returns a copy-on-write mesh to its shared asset material(s) and frees the private copies. */
  private releaseOwn(draw: Draw): void {
    const own = draw.mesh.material;
    draw.mesh.material = draw.shared!;
    for (const material of Array.isArray(own) ? own : [own]) this.releaseMaterial(material);
  }
  /** One multi-draw call for every opaque mesh sharing a material: per-instance matrices, visibility, colour and frustum culling. */
  private buildBatch(draws: Draw[]): void {
    const first = draws[0];
    const sourceMaterial = first.source.material as THREE.Material;
    const geometryIds = new Map<THREE.BufferGeometry, number>();
    let vertexCount = 0;
    let indexCount = 0;
    for (const draw of draws) {
      const geometry = draw.source.geometry;
      if (geometryIds.has(geometry)) continue;
      geometryIds.set(geometry, -1);
      vertexCount += geometry.attributes.position.count;
      indexCount += geometry.index ? geometry.index.count : 0;
    }
    const definition = this.entities.get(first.entityId)!.definition;
    const material = this.cloneMaterial(sourceMaterial);
    this.applyPbr(material, definition);
    const colorable = colorMaterial(material);
    if (colorable) material.color.set('#ffffff');
    const mesh = new FastBatchedMesh(draws.length, vertexCount, indexCount, material);
    mesh.name = 'twin-batch';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // Instances move independently; per-instance culling runs in BatchedMesh.onBeforeRender/onBeforeShadow.
    mesh.frustumCulled = false;
    for (const geometry of geometryIds.keys()) geometryIds.set(geometry, mesh.addGeometry(geometry));
    const batch: Batch = { mesh, material, sourceMaterial, pbr: pbrKey(definition), colorable, draws };
    for (const draw of draws) {
      draw.batch = batch;
      draw.batchId = mesh.addInstance(geometryIds.get(draw.source.geometry)!);
      // The proxy keeps the batch material so raycasts honour the original side.
      draw.source.material = material;
    }
    mesh.seal();
    this.batches.push(batch);
    this.root.add(mesh);
  }
  private track(): void {
    for (const [object, draws] of this.objects) {
      const skinned = object instanceof THREE.SkinnedMesh || Object.keys((object as THREE.Mesh).geometry?.morphAttributes || {}).length > 0;
      if (skinned) { this.unbounded.push(object); continue; }
      this.trackIndex.set(object, this.tracked.length);
      this.tracked.push(object);
      this.trackedDraw.push(draws.length === 1 && draws[0].batch ? draws[0] : null);
    }
    this.trackedMatrices = new Float64Array(this.tracked.length * 16).fill(Number.NaN);
    // 物体级 BVH 只用于射线拾取的候选筛选，不参与渲染：0.5.7 恢复。
    this.bvh = new ObjectBvh(this.tracked, (object, box) => {
      const mesh = object as THREE.Mesh;
      if (mesh instanceof THREE.InstancedMesh) {
        if (mesh.count === 0) return;
        if (!mesh.boundingBox) mesh.computeBoundingBox();
        box.copy(mesh.boundingBox!);
      } else {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        box.copy(mesh.geometry.boundingBox!);
      }
      box.applyMatrix4(mesh.matrixWorld);
    });
  }
  /** Detects moved objects: uploads batch transforms and refits pick bounds. Returns true when anything moved. */
  private refreshBounds(): boolean {
    if (!this.bvh) return false;
    // [native-three] lazyMatrix 已关闭，transforms.epoch 不再递增，不能用它判断"没有物体移动"；改为每次拾取时逐个比较矩阵。
    // if (this.boundsCurrent && this.boundsEpoch === transforms.epoch) return;
    this.boundsEpoch = transforms.epoch;
    let moved = false;
    const matrices = this.trackedMatrices;
    for (let index = 0; index < this.tracked.length; index++) {
      const object = this.tracked[index];
      if (this.trackedDraw[index]?.detached) object.matrixWorld.multiplyMatrices(object.parent!.matrixWorld, object.matrix);
      const matrix = object.matrixWorld;
      const elements = matrix.elements;
      const offset = index * 16;
      for (let k = 0; k < 16; k++) {
        if (matrices[offset + k] === elements[k]) continue;
        matrices.set(elements, offset);
        this.bvh.invalidate(index);
        moved = true;
        // Only moved shadow casters invalidate the shadow maps (indoor parts under a roof often do not cast).
        if (object.castShadow) this.casterMoved = true;
        const draw = this.trackedDraw[index];
        if (draw) draw.batch!.mesh.setInstanceTransform(draw.batchId, matrix);
        break;
      }
    }
    this.boundsCurrent = true;
    return moved;
  }
  /**
   * Uploads proxy transforms/visibility into the batches and auto-instances and refreshes instanced bounds.
   * Call after the world matrices are current and before rendering.
   */
  prepareRender(): void {
    this.preparePicking();
    // Every frame (not only at pick time): moved casters must refresh the shadow maps.
    this.refreshBounds();
    if (this.casterMoved) { this.shadowDirty = true; this.casterMoved = false; }
    const stamp = ++this.visibleStamp;
    let visibleCount = 0;
    this.root.traverseVisible(object => {
      (object as Stamped)[VISIBLE_STAMP] = stamp;
      visibleCount++;
      // Code that clones a proxy's layer mask (e.g. a package that batches meshes itself) would otherwise draw nothing.
      if (object.layers.mask >>> 0 === PROXY_MASK && !this.autoMembers.has(object) && !this.objects.get(object)?.[0]?.batch) object.layers.set(0);
    });
    if (visibleCount !== this.visibleCount) { this.visibleCount = visibleCount; this.shadowDirty = true; }
    for (const batch of this.batches) {
      for (const draw of batch.draws) {
        const source = draw.source;
        const visible = draw.detached ? source.visible && (source.parent as Stamped)[VISIBLE_STAMP] === stamp : (source as Stamped)[VISIBLE_STAMP] === stamp;
        batch.mesh.setInstanceShown(draw.batchId, draw.standalone === null && visible);
      }
    }
    for (const auto of this.autoInstances) this.syncAutoInstance(auto, stamp);
  }
  /** True once after anything that casts or receives shadows changed (moved, shown, hidden, re-materialised). */
  consumeShadowDirty(): boolean {
    const dirty = this.shadowDirty;
    this.shadowDirty = false;
    return dirty;
  }
  /**
   * Objects to show together when revealing the scene progressively: per visible entity its root plus the
   * auto-instances that draw its meshes, ordered from the lightest entity to the heaviest.
   */
  revealGroups(arrival: string[] = []): Array<{ entityId: string; objects: THREE.Object3D[] }> {
    const groups: Array<{ entityId: string; objects: THREE.Object3D[]; rank: number }> = [];
    for (const render of this.entities.values()) {
      if (!render.root.visible) continue;
      const objects: THREE.Object3D[] = [render.root];
      for (const auto of this.autoInstances) if (auto.entityId === render.definition.entityId) objects.push(auto.mesh);
      const ref = render.definition.assetRef;
      const at = ref ? arrival.indexOf(`${ref.assetId}@${ref.assetRevision}`) : -1;
      // Asset arrival order (first decoded first shown, like the workbench); entities without an asset first.
      groups.push({ entityId: render.definition.entityId, objects, rank: at < 0 ? (ref ? 1e6 + render.draws.length : -1) : at });
    }
    return groups.sort((a, b) => a.rank - b.rank).map(({ entityId, objects }) => ({ entityId, objects }));
  }
  private instanceRepeated(render: EntityRender): void {
    const model = render.model!;
    model.updateMatrixWorld(true);
    const groups = new Map<string, THREE.Mesh[]>();
    model.traverse(object => {
      const mesh = object as THREE.Mesh;
      if (mesh.constructor !== THREE.Mesh || Array.isArray(mesh.material) || mesh.material.transparent) return;
      const geometry = mesh.geometry;
      if (!geometry.attributes.position || geometry.groups.length > 1 || Object.keys(geometry.morphAttributes).length) return;
      if (mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || !rigidOrthogonal(mesh.matrixWorld)) return;
      const e = mesh.matrixWorld.elements;
      const key = `${geometry.uuid}|${mesh.material.uuid}|${Math.floor(e[12] / INSTANCE_CELL)}|${Math.floor(e[14] / INSTANCE_CELL)}`;
      const group = groups.get(key);
      if (group) group.push(mesh); else groups.set(key, [mesh]);
    });
    for (const members of groups.values()) {
      if (members.length < MIN_INSTANCES) continue;
      const first = members[0];
      const mesh = new THREE.InstancedMesh(first.geometry, first.material as THREE.Material, members.length);
      mesh.name = 'twin-auto-instance';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // Picking keeps using the original meshes (proxy layer); the instance itself is never a ray target.
      mesh.raycast = () => {};
      for (const member of members) { member.layers.set(PROXY_LAYER); this.autoMembers.add(member); }
      this.root.add(mesh);
      this.autoInstances.push({ mesh, entityId: render.definition.entityId, members, matrices: new Float64Array(members.length * 16).fill(Number.NaN), shown: new Uint8Array(members.length) });
    }
  }
  private syncAutoInstance(auto: AutoInstance, stamp: number): void {
    const { mesh, members, matrices, shown } = auto;
    // An extension (scene profile) that swaps the material of every member is adopted by the instance.
    const lead = members[0].material as THREE.Material;
    if (lead !== mesh.material && !Array.isArray(lead) && !this.materials.has(lead)
      && members.every(member => member.material === lead || this.materials.has(member.material as THREE.Material))) {
      mesh.material = lead;
      this.shadowDirty = true;
    }
    let changed = false;
    let casts = false;
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      // Tinted (own material copy), outlined or re-materialised members are drawn by themselves.
      const alone = member.material !== mesh.material || this.forcedStandalone.has(member);
      const layer = alone ? 0 : PROXY_LAYER;
      if (member.layers.mask >>> 0 !== ((1 << layer) >>> 0)) { member.layers.set(layer); this.shadowDirty = true; }
      // userData.twinCulled: an extension culls the member (e.g. indoor parts while the roof hides them).
      const visible = !alone && !!member.parent && (member as Stamped)[VISIBLE_STAMP] === stamp && member.userData.twinCulled !== true ? 1 : 0;
      if (visible && member.castShadow) casts = true;
      const offset = i * 16;
      if (visible) {
        const elements = member.matrixWorld.elements;
        let moved = shown[i] === 0;
        for (let k = 0; k < 16 && !moved; k++) if (matrices[offset + k] !== elements[k]) moved = true;
        if (moved) { matrices.set(elements, offset); mesh.setMatrixAt(i, member.matrixWorld); changed = true; }
      } else if (shown[i]) {
        mesh.setMatrixAt(i, instanceMatrix.makeScale(ZERO_SCALE.x, ZERO_SCALE.y, ZERO_SCALE.z));
        changed = true;
      }
      shown[i] = visible;
    }
    // The instance casts only while a shown member does (extensions turn off shadows of indoor / small members).
    if (mesh.castShadow !== casts) { mesh.castShadow = casts; this.shadowDirty = true; }
    if (!changed) return;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.computeBoundingBox();
    this.shadowDirty = true;
  }
  /** Scene intersections for a ray (BVH pre-filtered); `extra` objects are always tested. */
  intersect(raycaster: THREE.Raycaster, extra: THREE.Object3D[] = []): THREE.Intersection[] {
    this.preparePicking();
    this.refreshBounds();
    const candidates = this.bvh ? this.bvh.query(raycaster.ray, raycaster.near, raycaster.far, [...this.unbounded, ...extra]) : [...this.objects.keys(), ...extra];
    return raycaster.intersectObjects(candidates, false);
  }
  /** Draws outlined meshes outside their batch so post-processing can isolate them; `meshes = []` releases a pin. */
  pin(id: string, meshes: THREE.Object3D[]): void {
    const auto = new Set(meshes.filter(mesh => this.autoMembers.has(mesh)));
    if (auto.size) this.autoPins.set(id, auto); else this.autoPins.delete(id);
    this.forcedStandalone.clear();
    for (const set of this.autoPins.values()) for (const mesh of set) this.forcedStandalone.add(mesh);
    const previous = this.pins.get(id);
    const next = new Set<Draw>();
    for (const mesh of meshes) for (const draw of this.objects.get(mesh) || []) if (draw.batch) next.add(draw);
    if (next.size) this.pins.set(id, next); else this.pins.delete(id);
    const touched = new Set<string>();
    for (const draw of [...(previous || []), ...next]) touched.add(draw.entityId);
    for (const entityId of touched) { const render = this.entities.get(entityId); if (render) this.paint(render); }
  }
  private pinned(draw: Draw): boolean {
    for (const set of this.pins.values()) if (set.has(draw)) return true;
    return false;
  }
  private setDetached(draw: Draw, detached: boolean): void {
    const object = draw.source;
    const parent = object.parent;
    if (!parent || draw.detached === detached) return;
    if (detached) {
      if (!draw.batch || draw.standalone || object.matrixAutoUpdate || object.children.length) return;
      const at = parent.children.indexOf(object);
      if (at >= 0) parent.children.splice(at, 1);
    } else {
      object.matrixWorld.multiplyMatrices(parent.matrixWorld, object.matrix);
      parent.children.push(object);
    }
    draw.detached = detached;
  }
  private setStandalone(draw: Draw, standalone: boolean): void {
    const batch = draw.batch!;
    // A standalone draw is rendered from the proxy itself, so it must be part of the scene traversal.
    if (standalone) this.setDetached(draw, false);
    if (standalone && !draw.standalone) {
      draw.standalone = this.cloneMaterial(draw.sourceMaterial ?? batch.sourceMaterial);
      draw.source.material = draw.standalone;
      draw.source.layers.set(0);
      draw.source.castShadow = true;
      draw.source.receiveShadow = true;
    } else if (!standalone && draw.standalone) {
      this.releaseMaterial(draw.standalone);
      draw.standalone = null;
      draw.source.material = batch.material;
      draw.source.layers.set(PROXY_LAYER);
      this.setDetached(draw, true);
    }
  }
  private applyPbr(material: THREE.Material, definition: SceneEntity): void {
    if (material instanceof THREE.MeshStandardMaterial) {
      const original = this.originalPbr.get(material);
      material.metalness = definition.material.metalness ?? original?.metalness ?? material.metalness;
      material.roughness = definition.material.roughness ?? original?.roughness ?? material.roughness;
    } else if (definition.material.metalness !== undefined || definition.material.roughness !== undefined) {
      throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'PBR overrides require a PBR material');
    }
  }
  entity(id: string): EntityRender {
    const entity = this.entities.get(id);
    if (!entity) throw new TwinError('E_ENTITY_NOT_FOUND', `Entity ${id} does not exist`);
    return entity;
  }
  part(ref: Required<NodeRef>): Part {
    const part = this.entity(ref.entityId).parts.get(ref.nodeKey);
    if (!part) throw new TwinError('E_ENTITY_NOT_FOUND', `Node ${ref.nodeKey} does not exist`);
    return part;
  }
  /** Session-only node visibility: hides the semantic node wrapper (and its subtree), batched draws included. */
  setPartVisible(ref: Required<NodeRef>, visible: boolean): void {
    const part = this.part(ref);
    if (!part.wrapper) {
      if (visible) return;
      // Inserted in place of the node so sibling order (and thus draw order) is unchanged.
      const node = part.node;
      const parent = node.parent!;
      const wrapper = new THREE.Group();
      wrapper.name = `explode:${part.metadata.nodeKey}`;
      parent.children[parent.children.indexOf(node)] = wrapper;
      wrapper.parent = parent;
      node.parent = null;
      wrapper.add(node);
      wrapper.updateMatrixWorld(true);
      part.wrapper = wrapper;
    }
    part.wrapper.visible = visible;
  }
  hiddenParts(): Array<Required<NodeRef>> {
    const hidden: Array<Required<NodeRef>> = [];
    for (const entity of this.entities.values()) {
      for (const [nodeKey, part] of entity.parts) if (part.wrapper && !part.wrapper.visible) hidden.push({ entityId: entity.definition.entityId, nodeKey });
    }
    return hidden;
  }
  private related(candidate: string, ancestor: string): boolean {
    let current: EntityRender | undefined = this.entities.get(candidate);
    while (current) {
      if (current.definition.entityId === ancestor) return true;
      current = current.definition.parentId ? this.entities.get(current.definition.parentId) : undefined;
    }
    return false;
  }
  isVisible(id: string): boolean {
    let current: EntityRender | undefined = this.entity(id);
    while (current) {
      if (!current.definition.visible) return false;
      current = current.definition.parentId ? this.entities.get(current.definition.parentId) : undefined;
    }
    return !this.isolated || this.related(id, this.isolated) || this.related(this.isolated, id);
  }
  private applyTransform(entity: EntityRender): void {
    const transform = entity.definition.transform;
    entity.root.position.fromArray(transform.position);
    entity.root.rotation.set(...transform.rotation);
    entity.root.scale.fromArray(transform.scale);
    entity.root.visible = this.isVisible(entity.definition.entityId);
    entity.root.updateMatrix();
  }
  updateDefinitions(document: SceneDocument): void {
    for (const definition of document.entities) {
      if (definition.material.metalness === undefined && definition.material.roughness === undefined) continue;
      for (const draw of this.entity(definition.entityId).draws) {
        const materials = Array.isArray(draw.mesh.material) ? draw.mesh.material : [draw.mesh.material];
        if (materials.some(material => !(material instanceof THREE.MeshStandardMaterial))) {
          throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'PBR overrides require a PBR material');
        }
      }
    }
    for (const definition of document.entities) {
      const render = this.entity(definition.entityId);
      render.definition = definition;
      this.applyTransform(render);
      this.paint(render);
    }
    this.sync();
  }
  sync(): void {
    this.root.updateMatrixWorld(true);
    for (const entity of this.entities.values()) this.syncEntity(entity);
    this.prepareRender();
  }
  syncEntity(entity: EntityRender): void {
    this.boundsCurrent = false;
    entity.root.updateWorldMatrix(true, true);
    if (entity.definition.renderMode !== 'instanced' || !entity.model) return;
    entity.model.updateMatrixWorld(true);
    for (const draw of entity.draws) {
      const mesh = draw.mesh;
      if (!(mesh instanceof THREE.InstancedMesh) || draw.instance === null) continue;
      const matrix = new THREE.Matrix4().multiplyMatrices(entity.root.matrixWorld, draw.source.matrixWorld);
      if (!this.isVisible(entity.definition.entityId)) matrix.scale(new THREE.Vector3(0, 0, 0));
      mesh.setMatrixAt(draw.instance, matrix);
      mesh.instanceMatrix.needsUpdate = true;
      this.dirtyBounds.add(mesh);
    }
  }
  preparePicking(): void {
    for (const mesh of this.dirtyBounds) {
      mesh.computeBoundingSphere();
      mesh.computeBoundingBox();
      const index = this.trackIndex.get(mesh);
      if (index !== undefined) this.bvh?.invalidate(index);
    }
    this.dirtyBounds.clear();
  }
  /**
   * World-space geometry of every drawn mesh, independent of batching/instancing (for physics, measurement and
   * other extension code). `visible` follows the node / entity visibility chain at call time.
   */
  meshes(): Array<{ geometry: THREE.BufferGeometry; matrixWorld: THREE.Matrix4; visible: boolean; entityId: string; nodeKey?: string; name: string; material: THREE.Material; color: THREE.Color }> {
    const result: Array<{ geometry: THREE.BufferGeometry; matrixWorld: THREE.Matrix4; visible: boolean; entityId: string; nodeKey?: string; name: string; material: THREE.Material; color: THREE.Color }> = [];
    for (const entity of this.entities.values()) {
      for (const draw of entity.draws) {
        let visible = this.isVisible(draw.entityId);
        for (let item: THREE.Object3D | null = draw.source; item && visible; item = item.parent) if (!item.visible) visible = false;
        const material = draw.sourceMaterial ?? draw.batch?.sourceMaterial ?? (Array.isArray(draw.source.material) ? draw.source.material[0] : draw.source.material);
        result.push({ geometry: draw.source.geometry, matrixWorld: draw.source.matrixWorld, visible, entityId: draw.entityId, ...(draw.nodeKey ? { nodeKey: draw.nodeKey } : {}), name: draw.source.name, material, color: draw.originalColor.clone() });
      }
    }
    return result;
  }
  hit(intersection: THREE.Intersection): NodeRef | null {
    const draws = this.objects.get(intersection.object);
    const draw = intersection.instanceId === undefined ? draws?.[0] : draws?.[intersection.instanceId];
    if (!draw || !this.isVisible(draw.entityId)) return null;
    let source: THREE.Object3D | null = draw.source;
    while (source) {
      if (!source.visible) return null;
      source = source.parent;
    }
    return { entityId: draw.entityId, ...(draw.nodeKey ? { nodeKey: draw.nodeKey } : {}) };
  }
  isolate(id: string | null): void {
    if (id) this.entity(id);
    this.isolated = id;
    for (const entity of this.entities.values()) this.applyTransform(entity);
    this.sync();
  }
  private nodeRelated(entity: EntityRender, child: string | undefined, parent: string): boolean {
    let key = child;
    while (key) {
      if (key === parent) return true;
      key = entity.parts.get(key)?.metadata.parentKey || undefined;
    }
    return false;
  }
  /** Rendered meshes for a reference; instanced entities cannot be isolated per mesh. */
  meshesFor(ref: NodeRef): { meshes: THREE.Mesh[]; instanced: boolean } {
    const meshes = new Set<THREE.Mesh>();
    let instanced = false;
    for (const entity of this.entities.values()) {
      if (!this.related(entity.definition.entityId, ref.entityId)) continue;
      if (ref.nodeKey && entity.definition.entityId !== ref.entityId) continue;
      if (!this.isVisible(entity.definition.entityId)) continue;
      for (const draw of entity.draws) {
        if (ref.nodeKey && !this.nodeRelated(entity, draw.nodeKey, ref.nodeKey)) continue;
        if (draw.instance !== null) instanced = true;
        else meshes.add(draw.mesh);
      }
    }
    return { meshes: [...meshes], instanced };
  }
  box(ref?: NodeRef): THREE.Box3 {
    const box = new THREE.Box3();
    for (const entity of this.entities.values()) {
      if (ref && !this.related(entity.definition.entityId, ref.entityId)) continue;
      if (ref?.nodeKey && entity.definition.entityId !== ref.entityId) continue;
      if (!this.isVisible(entity.definition.entityId)) continue;
      for (const draw of entity.draws) {
        if (ref?.nodeKey && !this.nodeRelated(entity, draw.nodeKey, ref.nodeKey)) continue;
        if (!draw.source.geometry.boundingBox) draw.source.geometry.computeBoundingBox();
        if (!draw.source.geometry.boundingBox) continue;
        const matrix = entity.definition.renderMode === 'instanced'
          ? new THREE.Matrix4().multiplyMatrices(entity.root.matrixWorld, draw.source.matrixWorld) : draw.source.matrixWorld;
        box.union(draw.source.geometry.boundingBox.clone().applyMatrix4(matrix));
      }
    }
    return box;
  }
  restoreNodeTransforms(id: string): void {
    const entity = this.entity(id);
    for (const part of entity.parts.values()) { part.node.position.copy(part.position); part.node.quaternion.copy(part.quaternion); }
    this.syncEntity(entity);
  }
  setState(ref: NodeRef, state: VisualState): void {
    this.entity(ref.entityId);
    if (ref.nodeKey) this.part({ entityId: ref.entityId, nodeKey: ref.nodeKey });
    const key = `${ref.entityId}/${ref.nodeKey || ''}`;
    const states = this.styles.get(key) || new Map<string, VisualState>();
    const previous = states.get(state.id);
    if (previous?.color === state.color && previous.priority === state.priority) return;
    states.set(state.id, state);
    this.styles.set(key, states);
    this.paint(this.entity(ref.entityId));
  }
  clearState(ref: NodeRef, id: string): void {
    this.styles.get(`${ref.entityId}/${ref.nodeKey || ''}`)?.delete(id);
    this.paint(this.entity(ref.entityId));
  }
  clearStates(): void {
    this.styles.clear();
    for (const entity of this.entities.values()) this.paint(entity);
  }
  private paint(entity: EntityRender): void {
    for (const draw of entity.draws) {
      const states = [...(this.styles.get(`${draw.entityId}/`)?.values() || [])];
      let key = draw.nodeKey;
      while (key) {
        states.push(...(this.styles.get(`${draw.entityId}/${key}`)?.values() || []));
        key = entity.parts.get(key)?.metadata.parentKey || undefined;
      }
      states.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
      const color = states[0]?.color || entity.definition.material.color;
      if (draw.mesh instanceof THREE.InstancedMesh && draw.instance !== null) {
        draw.mesh.setColorAt(draw.instance, color ? new THREE.Color(color) : draw.originalColor);
        if (draw.mesh.instanceColor) draw.mesh.instanceColor.needsUpdate = true;
        continue;
      }
      if (draw.batch) {
        this.setStandalone(draw, this.pinned(draw) || draw.batch.pbr !== pbrKey(entity.definition));
        if (!draw.standalone) {
          if (draw.batch.colorable) draw.batch.mesh.setColorAt(draw.batchId, color ? new THREE.Color(color) : draw.originalColor);
          continue;
        }
      }
      if (draw.shared) {
        const pbr = entity.definition.material.metalness !== undefined || entity.definition.material.roughness !== undefined;
        // Extensions (scene profile packages) may swap a mesh's material; adopt it as the new shared source instead of discarding it.
        const current = Array.isArray(draw.mesh.material) ? draw.mesh.material : [draw.mesh.material];
        if (draw.mesh.material !== draw.shared && !current.every(material => this.materials.has(material))) draw.shared = draw.mesh.material;
        const own = draw.mesh.material !== draw.shared;
        if (!color && !pbr) {
          if (own) this.releaseOwn(draw);
          continue;
        }
        if (!own) {
          const shared = draw.shared;
          draw.mesh.material = Array.isArray(shared) ? shared.map(material => this.cloneMaterial(material)) : this.cloneMaterial(shared);
        }
      }
      for (const material of Array.isArray(draw.mesh.material) ? draw.mesh.material : [draw.mesh.material]) {
        this.applyPbr(material, entity.definition);
        if (colorMaterial(material)) {
          const original = this.originals.get(material);
          if (color) material.color.set(color);
          else if (original) material.color.copy(original);
        }
      }
    }
  }
  dispose(): void {
    this.root.removeFromParent();
    for (const mesh of this.instanceMeshes) mesh.dispose();
    for (const batch of this.batches) batch.mesh.dispose();
    for (const auto of this.autoInstances) auto.mesh.dispose();
    this.autoInstances.length = 0;
    this.autoPins.clear();
    this.forcedStandalone.clear();
    for (const material of this.materials) material.dispose();
    for (const skeleton of this.skeletons) skeleton.dispose();
    this.root.clear();
    this.entities.clear();
    this.instanceMeshes.clear();
    this.batches.length = 0;
    this.pins.clear();
    this.tracked = []; this.trackedDraw = []; this.trackIndex.clear(); this.unbounded = []; this.bvh = null;
    this.objects.clear();
    this.styles.clear();
    this.dirtyBounds.clear();
    this.materials.clear();
    this.originals.clear();
    this.originalPbr.clear();
    this.skeletons.clear();
  }
}

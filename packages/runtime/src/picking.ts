import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

/**
 * Objects on this layer are never drawn by the view camera (a batch draws them instead) but stay pickable:
 * every Raycaster that targets scene content must come from {@link pickingRaycaster}.
 */
export const PROXY_LAYER = 31;
/** Below this, brute-force triangle tests are cheaper than building a BVH. */
const BVH_MIN_TRIANGLES = 256;
const sphere = new THREE.Sphere();
const ray = new THREE.Ray();
const hitAt = new THREE.Vector3();

function triangleCount(geometry: THREE.BufferGeometry): number {
  return (geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0) / 3;
}

/** BVH-accelerated raycast; the tree is built on the first ray that reaches the mesh bounds. */
function bvhRaycast(this: THREE.Mesh, raycaster: THREE.Raycaster, intersects: THREE.Intersection[]): void {
  const geometry = this.geometry;
  if (this.material === undefined) return;
  // Same world bounding-sphere early-out as Mesh.raycast, before any per-mesh matrix inversion.
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  sphere.copy(geometry.boundingSphere!).applyMatrix4(this.matrixWorld);
  ray.copy(raycaster.ray).recast(raycaster.near);
  if (!sphere.containsPoint(ray.origin)) {
    if (ray.intersectSphere(sphere, hitAt) === null) return;
    if (ray.origin.distanceToSquared(hitAt) > (raycaster.far - raycaster.near) ** 2) return;
  }
  if (!geometry.boundsTree && triangleCount(geometry) >= BVH_MIN_TRIANGLES) {
    // indirect: keeps the index buffer untouched (it may be shared with a batch or other entities).
    geometry.boundsTree = new MeshBVH(geometry, { indirect: true });
  }
  acceleratedRaycast.call(this, raycaster, intersects);
}

/** Rigid, non-morphed meshes get BVH picking; skinned/morphed meshes keep three.js' exact raycast. */
export function accelerate(mesh: THREE.Mesh): void {
  if (mesh instanceof THREE.SkinnedMesh || mesh instanceof THREE.InstancedMesh || mesh instanceof THREE.BatchedMesh) return;
  if (Object.keys(mesh.geometry.morphAttributes).length) return;
  mesh.raycast = bvhRaycast;
}

export function pickingRaycaster(): THREE.Raycaster {
  const raycaster = new THREE.Raycaster();
  raycaster.layers.enable(PROXY_LAYER);
  return raycaster;
}

/**
 * Bounding-volume hierarchy over the world AABBs of whole objects. Rays only test objects whose box they cross,
 * instead of every object in the scene; boxes are conservative so results equal a full intersectObjects.
 */
export class ObjectBvh {
  private boxes = new Float32Array(0);
  private nodeBoxes = new Float32Array(0);
  /** Per node: left child (>= 0) or -(firstItem + 1) for leaves; leaves also use `counts`. */
  private nodeLeft = new Int32Array(0);
  private nodeRight = new Int32Array(0);
  private counts = new Int32Array(0);
  private parents = new Int32Array(0);
  private items = new Int32Array(0);
  private leafOf = new Int32Array(0);
  private nodeCount = 0;
  private dirty = new Set<number>();
  private stack = new Int32Array(64);
  constructor(private readonly objects: THREE.Object3D[], private readonly bound: (object: THREE.Object3D, target: THREE.Box3) => void) {
    this.rebuild();
  }
  private readBox(index: number, box: THREE.Box3): void {
    this.bound(this.objects[index], box.makeEmpty());
    const o = index * 6;
    if (box.isEmpty()) { this.boxes.fill(0, o, o + 6); this.boxes[o] = Infinity; return; }
    this.boxes[o] = box.min.x; this.boxes[o + 1] = box.min.y; this.boxes[o + 2] = box.min.z;
    this.boxes[o + 3] = box.max.x; this.boxes[o + 4] = box.max.y; this.boxes[o + 5] = box.max.z;
  }
  rebuild(): void {
    const n = this.objects.length;
    const box = new THREE.Box3();
    this.boxes = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) this.readBox(i, box);
    const capacity = Math.max(1, n * 2);
    this.nodeBoxes = new Float32Array(capacity * 6);
    this.nodeLeft = new Int32Array(capacity); this.nodeRight = new Int32Array(capacity);
    this.counts = new Int32Array(capacity); this.parents = new Int32Array(capacity).fill(-1);
    this.items = Int32Array.from({ length: n }, (_, i) => i);
    this.leafOf = new Int32Array(n);
    this.nodeCount = 0;
    const centers = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) centers[i * 3 + a] = (this.boxes[i * 6 + a] + this.boxes[i * 6 + 3 + a]) / 2;
    const build = (start: number, end: number, parent: number): number => {
      const node = this.nodeCount++;
      this.parents[node] = parent;
      if (end - start <= 4) {
        this.nodeLeft[node] = -(start + 1);
        this.counts[node] = end - start;
        for (let i = start; i < end; i++) this.leafOf[this.items[i]] = node;
        this.fit(node);
        return node;
      }
      let axis = 0; let best = -1;
      for (let a = 0; a < 3; a++) {
        let min = Infinity; let max = -Infinity;
        for (let i = start; i < end; i++) { const c = centers[this.items[i] * 3 + a]; if (c < min) min = c; if (c > max) max = c; }
        if (max - min > best) { best = max - min; axis = a; }
      }
      const slice = Array.from(this.items.subarray(start, end)).sort((x, y) => centers[x * 3 + axis] - centers[y * 3 + axis]);
      this.items.set(slice, start);
      const mid = (start + end) >> 1;
      this.counts[node] = 0;
      this.nodeLeft[node] = build(start, mid, node);
      this.nodeRight[node] = build(mid, end, node);
      this.fit(node);
      return node;
    };
    if (n) build(0, n, -1);
    this.dirty.clear();
  }
  private fit(node: number): void {
    const b = this.nodeBoxes; const o = node * 6;
    b[o] = b[o + 1] = b[o + 2] = Infinity; b[o + 3] = b[o + 4] = b[o + 5] = -Infinity;
    const merge = (source: Float32Array, at: number) => {
      if (source[at] === Infinity) return;
      for (let a = 0; a < 3; a++) { if (source[at + a] < b[o + a]) b[o + a] = source[at + a]; if (source[at + 3 + a] > b[o + 3 + a]) b[o + 3 + a] = source[at + 3 + a]; }
    };
    const left = this.nodeLeft[node];
    if (left < 0) { const first = -left - 1; for (let i = first; i < first + this.counts[node]; i++) merge(this.boxes, this.items[i] * 6); }
    else { merge(b, left * 6); merge(b, this.nodeRight[node] * 6); }
  }
  /** Marks an object whose world bounds may have changed; refitted lazily before the next query. */
  invalidate(index: number): void { this.dirty.add(index); }
  private refit(): void {
    if (!this.dirty.size) return;
    if (this.dirty.size > this.objects.length / 4) { this.rebuild(); return; }
    const box = new THREE.Box3();
    const nodes = new Set<number>();
    for (const index of this.dirty) { this.readBox(index, box); nodes.add(this.leafOf[index]); }
    this.dirty.clear();
    // Refit leaves, then their ancestors (parents always have smaller indices than children).
    const ordered = new Set<number>();
    for (let node of nodes) while (node >= 0) { ordered.add(node); node = this.parents[node]; }
    for (const node of [...ordered].sort((a, b) => b - a)) this.fit(node);
  }
  /** Objects whose world box the ray crosses within [near, far]. */
  query(ray: THREE.Ray, near: number, far: number, out: THREE.Object3D[]): THREE.Object3D[] {
    this.refit();
    if (!this.nodeCount) return out;
    const ox = ray.origin.x; const oy = ray.origin.y; const oz = ray.origin.z;
    const ix = 1 / ray.direction.x; const iy = 1 / ray.direction.y; const iz = 1 / ray.direction.z;
    const hits = (b: Float32Array, o: number): boolean => {
      if (b[o] === Infinity) return false;
      let t1 = (b[o] - ox) * ix; let t2 = (b[o + 3] - ox) * ix;
      let tmin = Math.min(t1, t2); let tmax = Math.max(t1, t2);
      t1 = (b[o + 1] - oy) * iy; t2 = (b[o + 4] - oy) * iy;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      t1 = (b[o + 2] - oz) * iz; t2 = (b[o + 5] - oz) * iz;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      // NaN (ray inside a slab with zero direction) counts as a hit: never drop a candidate.
      return !(tmax < Math.max(tmin, near) || tmin > far || tmax < 0);
    };
    let top = 0;
    this.stack[top++] = 0;
    while (top) {
      const node = this.stack[--top];
      if (!hits(this.nodeBoxes, node * 6)) continue;
      const left = this.nodeLeft[node];
      if (left < 0) {
        const first = -left - 1;
        for (let i = first; i < first + this.counts[node]; i++) if (hits(this.boxes, this.items[i] * 6)) out.push(this.objects[this.items[i]]);
        continue;
      }
      if (top + 2 > this.stack.length) { const grown = new Int32Array(this.stack.length * 2); grown.set(this.stack); this.stack = grown; }
      this.stack[top++] = left; this.stack[top++] = this.nodeRight[node];
    }
    return out;
  }
}

const COMPOSED_PARENT = Symbol('twinComposedParent');
const composed = new THREE.Matrix4();
type Lazy = THREE.Object3D & { [COMPOSED_PARENT]?: THREE.Object3D | null };
/** Incremented whenever a lazily updated object's local matrix (or parent) changes. */
export const transforms = { epoch: 0 };
/**
 * Object3D.updateMatrix that only requests a world update when the local matrix (or the parent) changed.
 * three.js flags every auto-updated object each frame, which forces world-matrix recomputation of whole
 * static subtrees; with this, only moved subtrees are recomputed.
 */
function updateMatrixIfChanged(this: Lazy): void {
  composed.compose(this.position, this.quaternion, this.scale);
  if (this[COMPOSED_PARENT] === this.parent && composed.equals(this.matrix)) return;
  this.matrix.copy(composed);
  this.matrixWorldNeedsUpdate = true;
  this[COMPOSED_PARENT] = this.parent;
  transforms.epoch++;
}
export function lazyMatrix(object: THREE.Object3D): void {
  if (object.matrixAutoUpdate) object.updateMatrix = updateMatrixIfChanged;
}

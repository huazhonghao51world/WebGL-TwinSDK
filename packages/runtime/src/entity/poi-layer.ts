import * as THREE from 'three';
import { TwinError } from '@twin/contracts';

/**
 * Batched POI drawing: every POI bitmap lives in one sRGB texture array and all visible POIs are drawn with two
 * instanced draw calls (normal / topmost), sorted exactly like three.js sorts transparent sprites
 * (renderOrder ascending, then depth back-to-front). The per-POI THREE.Sprite stays in the scene as an undrawn proxy
 * for picking, bounds and state.
 *
 * Pixel parity with the original per-sprite CanvasTexture: each bitmap is uploaded once to a scratch NPOT texture
 * exactly like that texture (flipY, sRGB, driver-generated mips) and its mip levels are copied GPU-side into the atlas.
 * The shader addresses every level like the NPOT texture (size floor(size / 2^L), clamp-to-edge per level).
 * Levels below `base` are never sampled (2D POIs have a constant screen size: at pixel ratio 1 the 2x bitmap is
 * always minified at least 2x), so they are not stored.
 */

const PAGE = 2048;
/** Atlas mip levels stored per bitmap (relative to its base level). */
const STORED_LEVELS = 5;
/** Slot alignment so every stored level starts on a whole texel; sampling clamps per level, so no padding. */
const ALIGN = 1 << (STORED_LEVELS - 1);
/** Upper bound on texture arrays (each one more sampler); normally a single array is used. */
const MAX_CHUNKS = 8;
const FLOATS = 14;
/** Per visible POI scratch: the FLOATS instance record, then ndc xy and view z. */
const SCRATCH = 17;
const DEPTH_FLOAT = new Float32Array(1);
/** Bit pattern of a non-negative float32 sorts like the float itself. */
const DEPTH_BITS = new Uint32Array(DEPTH_FLOAT.buffer);
const COUNTS = new Uint32Array(256);
function radixPass(keys: Uint32Array, values: Uint32Array, outKeys: Uint32Array, outValues: Uint32Array, count: number, shift: number): void {
  COUNTS.fill(0);
  for (let i = 0; i < count; i++) COUNTS[(keys[i] >>> shift) & 0xff]++;
  let sum = 0;
  for (let b = 0; b < 256; b++) { const c = COUNTS[b]; COUNTS[b] = sum; sum += c; }
  for (let i = 0; i < count; i++) {
    const at = COUNTS[(keys[i] >>> shift) & 0xff]++;
    outKeys[at] = keys[i]; outValues[at] = values[i];
  }
}
/** Matches the renderOrder of measurement/tool overlays: topmost POIs draw after them, normal ones before. */
const TOP_ORDER = 999;

/** x/y: slot origin in stored base-level texels; w/h: original bitmap size; base: first stored mip level. */
export interface PoiSlot { layer: number; x: number; y: number; w: number; h: number; base: number; shelf: Shelf; span: number; gapX: number }
interface Shelf { layer: number; y: number; h: number; next: number; gaps: Array<{ x: number; w: number }> }

/**
 * Per-POI render record, kept in one Float64Array so the per-frame pass never touches POI objects:
 * position, CSS pixel height, aspect, sprite center, hide distance, renderOrder, 3D scale mode, shown, slot.
 */
export const REC = 17;
export const R = { x: 0, y: 1, z: 2, pixelHeight: 3, aspect: 4, cx: 5, cy: 6, hide: 7, order: 8, atten: 9, shown: 10, slotX: 11, slotY: 12, slotW: 13, slotH: 14, layer: 15, base: 16 } as const;

/** Implemented by PoiRenderer. */
export interface PoiItem {
  /** Undrawn picking proxy; its scale/matrix are only computed for pick candidates. */
  readonly object: THREE.Sprite;
  /** Writes the render record (see REC). */
  fill(out: Float64Array, offset: number): void;
  /** Re-uploads the bitmaps (base level changed with the pixel ratio). */
  rebake(): void;
}

const VERTEX = /* glsl */`
#include <common>
#include <fog_pars_vertex>
#include <clipping_planes_pars_vertex>
attribute vec3 aPos; attribute vec2 aScale; attribute vec2 aCenter; attribute vec4 aRect; attribute float aLayer; attribute float aAtten; attribute float aBase;
varying vec2 vUv; flat varying vec4 vRect; flat varying float vLayer; flat varying float vBase;
void main() {
  vec4 mvPosition = viewMatrix * vec4(aPos, 1.0);
  vec2 scale = aScale;
  if (aAtten < 0.5 && isPerspectiveMatrix(projectionMatrix)) scale *= - mvPosition.z;
  mvPosition.xy += (position.xy - (aCenter - vec2(0.5))) * scale;
  gl_Position = projectionMatrix * mvPosition;
  vUv = uv;
  vRect = aRect; vLayer = aLayer; vBase = aBase;
  #include <clipping_planes_vertex>
  #include <fog_vertex>
}`;
const fragmentShader = (chunks: number, chunkLayers: number) => /* glsl */`
#include <common>
#include <fog_pars_fragment>
#include <clipping_planes_pars_fragment>
${Array.from({ length: chunks }, (_, i) => `uniform highp sampler2DArray uAtlas${i};`).join('\n')}
varying vec2 vUv; flat varying vec4 vRect; flat varying float vLayer; flat varying float vBase;
vec4 sampleAtlas(int chunk, vec3 uvw, float lod) {
${chunks === 1 ? '  return textureLod(uAtlas0, uvw, lod);' : `  vec4 result = vec4(0.0);
${Array.from({ length: chunks }, (_, i) => `  ${i ? 'else ' : ''}if (chunk == ${i}) result = textureLod(uAtlas${i}, uvw, lod);`).join('\n')}
  return result;`}
}
/* Original mip level L of the bitmap: size max(1, floor(size / 2^L)), stored at atlas level L - base, clamp-to-edge. */
vec4 sampleLevel(int chunk, float slice, float level) {
  float stored = level - vBase;
  float scale = exp2(stored);
  vec2 size = max(floor(vRect.zw / exp2(level)), vec2(1.0));
  vec2 origin = vRect.xy / scale;
  vec2 texel = clamp(origin + vUv * size, origin + 0.5, origin + size - 0.5);
  return sampleAtlas(chunk, vec3(texel * scale / ${PAGE.toFixed(1)}, slice), stored);
}
void main() {
  #include <clipping_planes_fragment>
  vec2 texel = vUv * vRect.zw;
  vec2 dx = dFdx(texel); vec2 dy = dFdy(texel);
  float top = vBase + ${(STORED_LEVELS - 1).toFixed(1)};
  float lod = clamp(0.5 * log2(max(dot(dx, dx), dot(dy, dy))), vBase, top);
  int layer = int(vLayer + 0.5);
  int chunk = layer / ${chunkLayers};
  float slice = float(layer - chunk * ${chunkLayers});
  float level0 = floor(lod);
  vec4 diffuseColor = mix(sampleLevel(chunk, slice, level0), sampleLevel(chunk, slice, min(level0 + 1.0, top)), lod - level0);
  vec3 outgoingLight = diffuseColor.rgb;
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

const align = (value: number) => Math.ceil(value / ALIGN) * ALIGN;
/**
 * Layers per texture array. A single D3D11 resource is capped at min(max(128 MB, VRAM / 4), 2 GB); 2048^2 RGBA with
 * mips is ~21 MB per layer. Integrated/software GPUs get small arrays; discrete GPUs ~680 MB (fits >= 3 GB VRAM).
 */
function chunkCapacity(renderer: THREE.WebGLRenderer): number {
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  // A full 32-layer 2048² sRGB array with mips is ~680 MB: integrated / domestic GPUs get 4 layers (~85 MB).
  return /Intel|Iris|UHD|HD Graphics|Radeon\(TM\)|Radeon Graphics|Vega \d+ Graphics|Microsoft Basic|SwiftShader|llvmpipe|Mali|Adreno|PowerVR|Apple/i.test(name) || lowEndGpu(name) ? 4 : 32;
}
/** Domestic / Mesa-driven GPUs that mishandle GPU-side framebuffer copies into texture arrays. */
export function lowEndGpu(name: string): boolean {
  return /moore ?threads|\bmtt\b|jingjia|\bjm\d{4}|glenfly|arise|zhaoxin|innosilicon|fantasy|loongson|phytium|iluvatar|metax|biren|mesa|llvmpipe|softpipe|swiftshader/i.test(name);
}

class Atlas {
  readonly chunks: THREE.DataArrayTexture[] = [];
  private shelves: Shelf[] = [];
  private used: number[] = [];
  private scratchTexture: WebGLTexture | null = null;
  private readFramebuffer: WebGLFramebuffer | null = null;
  private mipCanvas: HTMLCanvasElement | null = null;
  /** Build mip levels on the CPU and upload them directly (no framebuffer copies); set for low-end GPUs. */
  cpuMips = false;
  constructor(private readonly renderer: THREE.WebGLRenderer, readonly capacity: number, private readonly onChunk: (index: number, texture: THREE.DataArrayTexture) => void) {}
  private create(depth: number): THREE.DataArrayTexture {
    const texture = new THREE.DataArrayTexture(null, PAGE, PAGE, depth);
    texture.format = THREE.RGBAFormat;
    texture.type = THREE.UnsignedByteType;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    // Allocates the mip chain (texStorage3D); levels are filled by copies, never regenerated.
    texture.generateMipmaps = true;
    texture.flipY = false;
    texture.premultiplyAlpha = false;
    texture.source.dataReady = false;
    texture.needsUpdate = true;
    this.renderer.initTexture(texture);
    return texture;
  }
  private handle(texture: THREE.Texture): WebGLTexture | undefined {
    return (this.renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture;
  }
  /** Grows the last array (GPU copy into a larger one) or starts a new array; false when out of room. */
  private grow(): boolean {
    const last = this.chunks[this.chunks.length - 1];
    const lastDepth = last?.image.depth ?? 0;
    if (last && lastDepth < this.capacity && !this.cpuMips) {
      const next = this.create(Math.min(this.capacity, lastDepth * 2));
      const gl = this.renderer.getContext() as WebGL2RenderingContext;
      const state = this.renderer.state;
      const from = this.handle(last); const to = this.handle(next);
      if (from && to) {
        this.readFramebuffer ||= gl.createFramebuffer();
        state.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFramebuffer);
        state.bindTexture(gl.TEXTURE_2D_ARRAY, to);
        for (let layer = 0; layer < lastDepth; layer++) {
          for (let level = 0; level < STORED_LEVELS; level++) {
            gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, from, level, layer);
            gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, 0, 0, PAGE >> level, PAGE >> level);
          }
        }
        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
        state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        state.unbindTexture();
      }
      last.dispose();
      this.chunks[this.chunks.length - 1] = next;
      this.onChunk(this.chunks.length - 1, next);
    } else {
      if (this.chunks.length >= MAX_CHUNKS) return false;
      // CPU mode never grows an array by GPU copy: start each one at full depth.
      this.chunks.push(this.create(this.cpuMips ? this.capacity : Math.min(this.capacity, 2)));
      this.onChunk(this.chunks.length - 1, this.chunks[this.chunks.length - 1]);
    }
    const total = (this.chunks.length - 1) * this.capacity + this.chunks[this.chunks.length - 1].image.depth;
    while (this.used.length < total) this.used.push(0);
    return true;
  }
  private place(w: number, h: number): Omit<PoiSlot, 'w' | 'h' | 'base'> | null {
    const span = align(w);
    const rows = align(h);
    if (span > PAGE || rows > PAGE) return null;
    for (const shelf of this.shelves) {
      if (shelf.h !== rows) continue;
      const gap = shelf.gaps.find(item => item.w >= span);
      if (gap) {
        const slot = { layer: shelf.layer, x: gap.x, y: shelf.y, shelf, span, gapX: gap.x };
        gap.x += span; gap.w -= span;
        if (!gap.w) shelf.gaps.splice(shelf.gaps.indexOf(gap), 1);
        return slot;
      }
      if (shelf.next + span <= PAGE) {
        const slot = { layer: shelf.layer, x: shelf.next, y: shelf.y, shelf, span, gapX: shelf.next };
        shelf.next += span;
        return slot;
      }
    }
    const tops = new Array<number>(this.used.length).fill(0);
    for (const shelf of this.shelves) tops[shelf.layer] = Math.max(tops[shelf.layer], shelf.y + shelf.h);
    for (let layer = 0; layer < tops.length; layer++) {
      if (tops[layer] + rows > PAGE) continue;
      const shelf: Shelf = { layer, y: tops[layer], h: rows, next: span, gaps: [] };
      this.shelves.push(shelf);
      return { layer, x: 0, y: shelf.y, shelf, span, gapX: 0 };
    }
    return null;
  }
  /** Largest bitmap (in base-level texels) that fits one atlas page. */
  static readonly maxSize = PAGE;
  /**
   * Uploads the canvas like the original CanvasTexture and copies mip levels base.. into a free slot;
   * null when the atlas is full.
   */
  upload(canvas: HTMLCanvasElement, base: number): PoiSlot | null {
    const storedW = Math.max(1, Math.floor(canvas.width / 2 ** base));
    const storedH = Math.max(1, Math.floor(canvas.height / 2 ** base));
    let placed = this.place(storedW, storedH);
    if (!placed && this.grow()) placed = this.place(storedW, storedH);
    if (!placed) return null;
    const slot: PoiSlot = { ...placed, w: canvas.width, h: canvas.height, base };
    this.used[slot.layer]++;
    const chunk = Math.floor(slot.layer / this.capacity);
    const handle = this.handle(this.chunks[chunk]);
    if (!handle) return slot;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const state = this.renderer.state;
    if (this.cpuMips) {
      this.uploadFromCanvas(gl, handle, canvas, slot, base);
      return slot;
    }
    this.scratchTexture ||= gl.createTexture();
    this.readFramebuffer ||= gl.createFramebuffer();
    state.bindTexture(gl.TEXTURE_2D, this.scratchTexture);
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    state.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFramebuffer);
    state.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    for (let stored = 0; stored < STORED_LEVELS; stored++) {
      const level = base + stored;
      const w = Math.max(1, Math.floor(canvas.width / 2 ** level));
      const h = Math.max(1, Math.floor(canvas.height / 2 ** level));
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.scratchTexture, level);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, stored, slot.x >> stored, slot.y >> stored, slot.layer % this.capacity, 0, 0, w, h);
      if (w === 1 && h === 1) break;
    }
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    state.unbindTexture();
    return slot;
  }
  /**
   * Low-end / domestic GPUs (Mesa / ANGLE GL drivers): the GPU-side path renders a scratch NPOT texture's mip levels
   * through a read framebuffer into an sRGB texture array, which these drivers mishandle (incomplete framebuffer
   * "attachments are not all the same size", corrupted state, context loss). Here every level is downscaled on a
   * 2D canvas and uploaded with texSubImage3D: no framebuffers, no generateMipmap.
   */
  private uploadFromCanvas(gl: WebGL2RenderingContext, handle: WebGLTexture, canvas: HTMLCanvasElement, slot: PoiSlot, base: number): void {
    const state = this.renderer.state;
    const scratch = this.mipCanvas ||= document.createElement('canvas');
    const context = scratch.getContext('2d', { willReadFrequently: false })!;
    state.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    state.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    for (let stored = 0; stored < STORED_LEVELS; stored++) {
      const level = base + stored;
      const w = Math.max(1, Math.floor(canvas.width / 2 ** level));
      const h = Math.max(1, Math.floor(canvas.height / 2 ** level));
      scratch.width = w; scratch.height = h;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.clearRect(0, 0, w, h);
      context.drawImage(canvas, 0, 0, w, h);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, stored, slot.x >> stored, slot.y >> stored, slot.layer % this.capacity, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
      if (w === 1 && h === 1) break;
    }
    state.unbindTexture();
  }
  free(slot: PoiSlot): void {
    const shelf = slot.shelf;
    if (!this.shelves.includes(shelf)) return;
    shelf.gaps.push({ x: slot.gapX, w: slot.span });
    shelf.gaps.sort((a, b) => a.x - b.x);
    for (let index = shelf.gaps.length - 1; index > 0; index--) {
      const left = shelf.gaps[index - 1]; const right = shelf.gaps[index];
      if (left.x + left.w === right.x) { left.w += right.w; shelf.gaps.splice(index, 1); }
    }
    const tail = shelf.gaps[shelf.gaps.length - 1];
    if (tail && tail.x + tail.w === shelf.next) { shelf.next = tail.x; shelf.gaps.pop(); }
    if (--this.used[slot.layer] === 0) this.shelves = this.shelves.filter(item => item.layer !== slot.layer);
  }
  /** After a WebGL context restore: old GL handles are gone and atlas contents (GPU-only) were lost. */
  reset(): void {
    this.scratchTexture = null; this.readFramebuffer = null;
    for (const texture of this.chunks) texture.dispose();
    this.chunks.length = 0; this.shelves = []; this.used = [];
  }
  dispose(): void {
    const gl = this.renderer.getContext();
    if (this.scratchTexture) gl.deleteTexture(this.scratchTexture);
    if (this.readFramebuffer) gl.deleteFramebuffer(this.readFramebuffer);
    this.scratchTexture = null; this.readFramebuffer = null;
    for (const texture of this.chunks) texture.dispose();
    this.chunks.length = 0; this.shelves = []; this.used = [];
  }
}

class Batch {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(0), FLOATS);
  constructor(material: THREE.ShaderMaterial, renderOrder: number, name: string) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
    this.mesh.raycast = () => undefined;
    this.reserve(64);
  }
  private reserve(count: number): void {
    if (this.buffer.count >= count) return;
    const capacity = Math.max(count, this.buffer.count * 2);
    this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * FLOATS), FLOATS);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    const geometry = this.mesh.geometry;
    geometry.setAttribute('aPos', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    geometry.setAttribute('aScale', new THREE.InterleavedBufferAttribute(this.buffer, 2, 3));
    geometry.setAttribute('aCenter', new THREE.InterleavedBufferAttribute(this.buffer, 2, 5));
    geometry.setAttribute('aRect', new THREE.InterleavedBufferAttribute(this.buffer, 4, 7));
    geometry.setAttribute('aLayer', new THREE.InterleavedBufferAttribute(this.buffer, 1, 11));
    geometry.setAttribute('aAtten', new THREE.InterleavedBufferAttribute(this.buffer, 1, 12));
    geometry.setAttribute('aBase', new THREE.InterleavedBufferAttribute(this.buffer, 1, 13));
  }
  write(data: Float32Array, count: number): void {
    this.mesh.visible = count > 0;
    this.mesh.geometry.instanceCount = count;
    if (!count) return;
    this.reserve(count);
    this.buffer.array.set(data.subarray(0, count * FLOATS));
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, count * FLOATS);
    this.buffer.needsUpdate = true;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.removeFromParent(); }
}

export class PoiLayer {
  private list: PoiItem[] = [];
  private readonly index = new Map<PoiItem, number>();
  private records = new Float64Array(0);
  /** World units per CSS pixel at unit distance for the last prepared camera (2D sprite scale). */
  private unitScale = 0;
  private readonly atlas: Atlas;
  private readonly material: THREE.ShaderMaterial;
  private readonly normal: Batch;
  private readonly top: Batch;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly point = new THREE.Vector3();
  private readonly size = new THREE.Vector2();
  private staging = new Float32Array(0);
  private scratch = new Float32Array(0);
  private depthKeys = new Uint32Array(0);
  private orderKeys = new Uint32Array(0);
  private indices = new Uint32Array(0);
  private swapKeys = new Uint32Array(0);
  private swapIndices = new Uint32Array(0);
  private visible: PoiItem[] = [];
  /** NDC rect per drawn POI (minX, minY, maxX, maxY), parallel to `drawn`; used to pre-filter picking. */
  private rects = new Float32Array(0);
  private drawn: PoiItem[] = [];
  private pickCamera: THREE.Camera | null = null;

  private chunkCount = 1;
  private pixelRatio: number;
  constructor(private readonly renderer: THREE.WebGLRenderer, parent: THREE.Object3D) {
    this.pixelRatio = renderer.getPixelRatio();
    const capacity = chunkCapacity(renderer);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: fragmentShader(1, capacity),
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, Object.fromEntries(Array.from({ length: MAX_CHUNKS }, (_, i) => [`uAtlas${i}`, { value: null }]))]),
      transparent: true, depthTest: false, depthWrite: false, fog: true, clipping: true,
    });
    this.atlas = new Atlas(renderer, capacity, (index, texture) => {
      this.material.uniforms[`uAtlas${index}`].value = texture;
      // The shader only declares the arrays in use: a single array means a single texture fetch path.
      if (index + 1 > this.chunkCount) {
        this.chunkCount = index + 1;
        this.material.fragmentShader = fragmentShader(this.chunkCount, capacity);
        this.material.needsUpdate = true;
      }
    });
    this.normal = new Batch(this.material, 10, 'twin-poi-batch');
    this.top = new Batch(this.material, 1000, 'twin-poi-batch-top');
    parent.add(this.normal.mesh, this.top.mesh);
    this.atlas.cpuMips = PoiLayer.forceCpuMips;
  }
  /** Set by the viewer in compact (low GPU memory) mode before any POI layer is created. */
  static forceCpuMips = false;
  static readonly maxBitmapSize = Atlas.maxSize;
  add(item: PoiItem): void {
    if (this.index.has(item)) return;
    const i = this.list.length;
    this.list.push(item);
    this.index.set(item, i);
    if (this.records.length < this.list.length * REC) {
      const grown = new Float64Array(Math.max(64, this.list.length * 2) * REC);
      grown.set(this.records);
      this.records = grown;
    }
    this.records.fill(0, i * REC, (i + 1) * REC);
  }
  remove(item: PoiItem): void {
    const i = this.index.get(item);
    if (i === undefined) return;
    this.index.delete(item);
    const last = this.list.pop()!;
    if (last !== item) {
      this.list[i] = last;
      this.index.set(last, i);
      this.records.copyWithin(i * REC, this.list.length * REC, (this.list.length + 1) * REC);
    }
  }
  /** Refreshes an item's render record after it changed (style, position, visibility, hover). */
  sync(item: PoiItem): void {
    const i = this.index.get(item);
    if (i !== undefined) item.fill(this.records, i * REC);
  }
  /**
   * First mip level ever sampled for a bitmap drawn at `scale` (texels per CSS px): 2D POIs keep their CSS size on
   * screen, so lod >= log2(scale / pixelRatio); 3D POIs can be magnified and keep level 0.
   */
  baseLevel(attenuated: boolean, scale: number): number {
    if (attenuated) return 0;
    return Math.max(0, Math.min(STORED_LEVELS - 1, Math.floor(Math.log2(scale / this.pixelRatio) + 1e-6)));
  }
  upload(canvas: HTMLCanvasElement, base: number): PoiSlot | null { return this.atlas.upload(canvas, base); }
  free(slot: PoiSlot | null): void { if (slot) this.atlas.free(slot); }

  /** Rebuilds the sorted instance lists for this camera; call after world matrices and POI frame state are current. */
  prepare(camera: THREE.PerspectiveCamera, parentVisible: boolean): void {
    const ratio = this.renderer.getPixelRatio();
    if (ratio !== this.pixelRatio) {
      // Finer screen pixels may need mip levels that were not stored: re-upload every bitmap.
      const finer = ratio > this.pixelRatio;
      this.pixelRatio = ratio;
      if (finer) for (const item of [...this.list]) item.rebake();
    }
    camera.updateMatrixWorld();
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const planes = this.frustum.planes;
    const e = this.projScreen.elements;
    const view = camera.matrixWorldInverse.elements;
    const p00 = camera.projectionMatrix.elements[0];
    const p11 = camera.projectionMatrix.elements[5];
    // Sprite world size per CSS pixel: 2D = at unit view depth (times depth in the shader), 3D = at 20 m.
    this.unitScale = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / this.renderer.getSize(this.size).y;
    const camX = camera.position.x; const camY = camera.position.y; const camZ = camera.position.z;
    const visible = this.visible;
    visible.length = 0;
    let count = 0;
    const capacity = this.list.length;
    if (this.depthKeys.length < capacity) {
      const size = capacity * 2;
      this.depthKeys = new Uint32Array(size); this.orderKeys = new Uint32Array(size);
      this.indices = new Uint32Array(size); this.swapKeys = new Uint32Array(size); this.swapIndices = new Uint32Array(size);
      this.scratch = new Float32Array(size * SCRATCH);
      this.staging = new Float32Array(size * FLOATS);
      this.rects = new Float32Array(size * 4);
    }
    const t = this.scratch; const rec = this.records;
    if (parentVisible) {
      for (let item = 0; item < capacity; item++) {
        const r = item * REC;
        if (!rec[r + R.shown]) continue;
        const x = rec[r]; const y = rec[r + 1]; const z = rec[r + 2];
        const dx = x - camX; const dy = y - camY; const dz = z - camZ;
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) > rec[r + R.hide]) continue;
        const atten = rec[r + R.atten];
        const sy = rec[r + R.pixelHeight] * this.unitScale * (atten ? 20 : 1);
        const sx = sy * rec[r + R.aspect];
        const cx = rec[r + R.cx]; const cy = rec[r + R.cy];
        // Frustum.intersectsSprite, inlined (the sprite matrix scale is (sx, sy, 1)).
        const radius = (0.7071067811865476 + Math.sqrt((cx - 0.5) * (cx - 0.5) + (cy - 0.5) * (cy - 0.5))) * Math.max(sx, sy, 1);
        let inside = true;
        for (let i = 0; i < 6; i++) {
          const plane = planes[i];
          if (plane.normal.x * x + plane.normal.y * y + plane.normal.z * z + plane.constant < -radius) { inside = false; break; }
        }
        if (!inside) continue;
        const w = e[3] * x + e[7] * y + e[11] * z + e[15];
        const viewZ = view[2] * x + view[6] * y + view[10] * z + view[14];
        const o = count * SCRATCH;
        t[o] = x; t[o + 1] = y; t[o + 2] = z;
        t[o + 3] = sx; t[o + 4] = sy;
        t[o + 5] = cx; t[o + 6] = cy;
        t[o + 7] = rec[r + R.slotX]; t[o + 8] = rec[r + R.slotY]; t[o + 9] = rec[r + R.slotW]; t[o + 10] = rec[r + R.slotH];
        t[o + 11] = rec[r + R.layer]; t[o + 12] = atten; t[o + 13] = rec[r + R.base];
        t[o + 14] = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
        t[o + 15] = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
        t[o + 16] = viewZ;
        // three.js sorts transparent objects by renderOrder asc, then NDC z desc (= view distance desc), then id.
        DEPTH_FLOAT[0] = Math.max(0, -viewZ);
        this.depthKeys[count] = 0xffffffff - DEPTH_BITS[0];
        this.orderKeys[count] = Math.min(0xffff, Math.max(0, rec[r + R.order]));
        this.indices[count] = count;
        visible.push(this.list[item]);
        count++;
      }
    }
    // Stable LSD radix sort: depth (4 byte passes), then renderOrder (2 byte passes) as the major key.
    let keys = this.depthKeys; let values = this.indices; let swapKeys = this.swapKeys; let swapValues = this.swapIndices;
    for (let shift = 0; shift < 32; shift += 8) {
      radixPass(keys, values, swapKeys, swapValues, count, shift);
      [keys, swapKeys] = [swapKeys, keys]; [values, swapValues] = [swapValues, values];
    }
    for (let i = 0; i < count; i++) swapKeys[i] = this.orderKeys[values[i]];
    keys = swapKeys; swapKeys = this.depthKeys === keys ? this.swapKeys : this.depthKeys;
    for (let shift = 0; shift < 16; shift += 8) {
      radixPass(keys, values, swapKeys, swapValues, count, shift);
      [keys, swapKeys] = [swapKeys, keys]; [values, swapValues] = [swapValues, values];
    }
    const s = this.staging; const rects = this.rects;
    let split = count;
    this.drawn.length = 0;
    for (let rank = 0; rank < count; rank++) {
      const index = values[rank];
      if (split === count && this.orderKeys[index] >= TOP_ORDER) split = rank;
      const i = index * SCRATCH;
      const o = rank * FLOATS;
      for (let k = 0; k < FLOATS; k++) s[o + k] = t[i + k];
      // Screen rect for picking (same maths as the vertex shader).
      const sx = t[i + 3]; const sy = t[i + 4]; const cx = t[i + 5]; const cy = t[i + 6];
      const k = t[i + 12] ? 1 / Math.max(1e-6, -t[i + 16]) : 1;
      const r = rank * 4;
      rects[r] = t[i + 14] - p00 * sx * k * cx;
      rects[r + 1] = t[i + 15] - p11 * sy * k * cy;
      rects[r + 2] = t[i + 14] + p00 * sx * k * (1 - cx);
      rects[r + 3] = t[i + 15] + p11 * sy * k * (1 - cy);
      this.drawn.push(visible[index]);
    }
    this.normal.write(s, split);
    this.top.write(s.subarray(split * FLOATS), count - split);
    this.pickCamera = camera;
  }
  /**
   * Sprites whose last drawn screen rect contains the ray, with their proxy scale/matrix brought up to date;
   * the caller still runs the exact Sprite raycast.
   */
  candidates(raycaster: THREE.Raycaster): THREE.Sprite[] {
    const camera = this.pickCamera;
    if (!camera || !this.drawn.length) return [];
    const ndc = this.point.copy(raycaster.ray.origin).addScaledVector(raycaster.ray.direction, 1).applyMatrix4(this.projScreen);
    const result: THREE.Sprite[] = [];
    const epsilon = 1e-4;
    for (let index = 0; index < this.drawn.length; index++) {
      const r = index * 4;
      if (ndc.x < this.rects[r] - epsilon || ndc.x > this.rects[r + 2] + epsilon || ndc.y < this.rects[r + 1] - epsilon || ndc.y > this.rects[r + 3] + epsilon) continue;
      const item = this.drawn[index];
      const at = this.index.get(item);
      if (at === undefined) continue;
      const o = at * REC;
      const sy = this.records[o + R.pixelHeight] * this.unitScale * (this.records[o + R.atten] ? 20 : 1);
      const sprite = item.object;
      sprite.visible = true;
      sprite.scale.set(sy * this.records[o + R.aspect], sy, 1);
      sprite.updateMatrix();
      sprite.updateMatrixWorld();
      result.push(sprite);
    }
    return result;
  }
  /** Rebuilds the atlas after a WebGL context restore (its contents only ever lived on the GPU). */
  restore(): void {
    this.atlas.reset();
    for (let i = 0; i < MAX_CHUNKS; i++) this.material.uniforms[`uAtlas${i}`].value = null;
    if (this.chunkCount !== 1) {
      this.chunkCount = 1;
      this.material.fragmentShader = fragmentShader(1, this.atlas.capacity);
      this.material.needsUpdate = true;
    }
    for (const item of [...this.list]) item.rebake();
  }
  get drawCount(): number { return this.drawn.length; }
  dispose(): void {
    this.normal.dispose(); this.top.dispose();
    this.material.dispose();
    this.atlas.dispose();
    this.list = []; this.index.clear();
    this.drawn.length = 0;
  }
}

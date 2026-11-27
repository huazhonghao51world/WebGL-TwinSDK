import * as THREE from 'three';
import type { GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

/**
 * GPU memory budget. Delivered GLBs often carry many 2048² textures (one XY case: ~7.5 GB as RGBA8 + mipmaps);
 * integrated / domestic GPUs lock up long before the browser reports an error. Textures are therefore downscaled
 * while decoding (never decoded at full size first) to the budget's longest edge.
 *
 * - `standard`: discrete GPUs, longest edge 1024.
 * - `compact`: low-end / domestic GPUs, or after a WebGL context loss in this tab; longest edge 512, no MSAA, pixel ratio ≤ 1.
 */
export type GpuProfile = 'standard' | 'compact';
export type TextureMaxSize = 'auto' | 256 | 512 | 1024 | 2048 | 4096 | 'original';
export interface GpuBudget { profile: GpuProfile; textureMaxSize: number; reason: string }

/** Set for the browser tab after a context loss; `xybk:compact-webgl` is the flag XY scene profile packages read. */
const COMPACT_KEYS = ['twin:gpu-compact', 'xybk:compact-webgl'];
const TEXTURE_LIMITS: Record<GpuProfile, number> = { standard: 1024, compact: 512 };
/** Renderer strings of domestic, integrated-class and software GPUs that cannot hold a full-resolution industrial scene. */
const LOW_END_GPU = /moore ?threads|\bmtt\b|jingjia|\bjm\d{4}|glenfly|arise|zhaoxin|innosilicon|fantasy|loongson|loongarch|phytium|iluvatar|metax|biren|lingjiu|\bmali\b|powervr|swiftshader|llvmpipe|softpipe|basic render|software|\bmesa\b/i;

function storage(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}
/**
 * Compact mode is decided only by the URL (`?gpu=compact`, in the query or after the hash route); the GPU is never
 * auto-detected. Flags left in this tab by older SDKs are cleared when compact is not requested, so scene profile
 * packages that read `xybk:compact-webgl` follow the URL as well.
 */
export function compactRequested(): boolean {
  let requested = false;
  if (typeof location !== 'undefined') {
    const query = `${location.search}&${location.hash.split('?')[1] || ''}`;
    requested = new URLSearchParams(query.replace(/^\?/, '')).get('gpu') === 'compact';
  }
  const store = storage();
  try { if (store) for (const key of COMPACT_KEYS) if (requested) store.setItem(key, '1'); else store.removeItem(key); } catch { /* storage unavailable */ }
  return requested;
}
/** Remembers compact mode for this tab. Returns false when it was already set (never reload twice). */
export function rememberCompact(): boolean {
  const store = storage();
  if (!store) return false;
  try {
    if (store.getItem(COMPACT_KEYS[0]) === '1') return false;
    for (const key of COMPACT_KEYS) store.setItem(key, '1');
    return true;
  } catch { return false; }
}

export function gpuRendererName(): string {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return '';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch { return ''; }
}

export function resolveGpuBudget(textureMaxSize: TextureMaxSize = 'auto', rendererName = gpuRendererName()): GpuBudget {
  let profile: GpuProfile = 'standard';
  let reason = 'discrete GPU';
  if (compactRequested()) { profile = 'compact'; reason = 'compact mode (URL ?gpu=compact)'; }
  else if (LOW_END_GPU.test(rendererName)) reason = `low-end GPU detected (${rendererName}); standard profile kept, add ?gpu=compact to downgrade`;
  const size = textureMaxSize === 'auto' ? TEXTURE_LIMITS[profile] : textureMaxSize === 'original' ? Infinity : textureMaxSize;
  return { profile, textureMaxSize: size, reason };
}

/** Image size from the encoded header (WebP, PNG, JPEG) without decoding pixels. */
export function encodedImageSize(header: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const ascii = (at: number, length: number) => String.fromCharCode(...header.subarray(at, at + length));
  if (header.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    switch (ascii(12, 4)) {
      case 'VP8X': return { width: 1 + header[24] + (header[25] << 8) + (header[26] << 16), height: 1 + header[27] + (header[28] << 8) + (header[29] << 16) };
      case 'VP8 ': return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
      case 'VP8L': { const bits = view.getUint32(21, true); return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }; }
      default: return null;
    }
  }
  if (header.length >= 24 && view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (header.length >= 4 && header[0] === 0xff && header[1] === 0xd8) {
    for (let at = 2; at + 9 < header.length;) {
      if (header[at] !== 0xff) return null;
      const marker = header[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      at += 2 + view.getUint16(at + 2);
    }
  }
  return null;
}

/** createImageBitmap resize options that bring the longest edge down to `limit` (empty when already within). */
export function fitWithin(size: { width: number; height: number } | null, limit: number): ImageBitmapOptions {
  if (!size || !size.width || !size.height || !Number.isFinite(limit)) return {};
  const scale = limit / Math.max(size.width, size.height);
  if (scale >= 1) return {};
  return { resizeWidth: Math.max(1, Math.round(size.width * scale)), resizeHeight: Math.max(1, Math.round(size.height * scale)), resizeQuality: 'high' };
}

/** Bounds concurrent image decodes across all GLB parsers so loading never holds dozens of full bitmaps at once. */
function queue(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}
const decode = queue(4);
const HEADER_BYTES = 64 * 1024;

class BudgetedBitmapLoader extends THREE.ImageBitmapLoader {
  constructor(manager: THREE.LoadingManager, private readonly limit: number, private readonly signal: AbortSignal) { super(manager); }
  override load(url: string, onLoad?: (image: ImageBitmap) => void, _progress?: unknown, onError?: (error: unknown) => void): void {
    const resolved = this.manager.resolveURL(url);
    this.manager.itemStart(resolved);
    decode(async () => {
      this.signal.throwIfAborted();
      const response = await fetch(resolved, { signal: this.signal });
      if (!response.ok) throw new Error(`Texture read failed (${response.status})`);
      const blob = await response.blob();
      const header = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer());
      const options = { ...this.options, colorSpaceConversion: 'none' as const };
      const known = encodedImageSize(header);
      let image = await createImageBitmap(blob, { ...options, ...fitWithin(known, this.limit) });
      if (!known) {
        const resize = fitWithin({ width: image.width, height: image.height }, this.limit);
        if (resize.resizeWidth) { const full = image; image = await createImageBitmap(full, { ...options, ...resize }); full.close(); }
      }
      if (this.signal.aborted) { image.close(); this.signal.throwIfAborted(); }
      return image;
    }).then(image => onLoad?.(image), error => { this.manager.itemError(resolved); onError?.(error); })
      .finally(() => this.manager.itemEnd(resolved));
  }
}

/** GLTFLoader plugin: decode embedded textures at most `limit` pixels on the longest edge. */
export function textureBudgetPlugin(limit: number, signal: AbortSignal): (parser: GLTFParser) => GLTFLoaderPlugin {
  return parser => {
    const internal = parser as GLTFParser & { textureLoader: THREE.Loader };
    if (Number.isFinite(limit) && internal.textureLoader instanceof THREE.ImageBitmapLoader) {
      internal.textureLoader = new BudgetedBitmapLoader(parser.options.manager, limit, signal).setOptions(internal.textureLoader.options);
    }
    return { name: 'twin_texture_budget' };
  };
}

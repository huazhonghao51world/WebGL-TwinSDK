import * as THREE from 'three';
import { parseHexa, type VTK_COLOR_MAPS } from '../entity/schema.js';

export type VtkColorMapName = typeof VTK_COLOR_MAPS[number];
export type VtkColorStops = Array<[number, string]>;

const PRESETS: Record<VtkColorMapName, VtkColorStops> = {
  jet: [[0, '00007f'], [0.125, '0000ff'], [0.375, '00ffff'], [0.625, 'ffff00'], [0.875, 'ff0000'], [1, '7f0000']],
  rainbow: [[0, '0000ff'], [0.25, '00ffff'], [0.5, '00ff00'], [0.75, 'ffff00'], [1, 'ff0000']],
  turbo: [[0, '30123b'], [0.1, '4662d7'], [0.2, '36aaf9'], [0.3, '1ae4b6'], [0.4, '72fe5e'], [0.5, 'c8ef34'], [0.6, 'faba39'], [0.7, 'f66b19'], [0.8, 'ca2a04'], [0.9, '900c00'], [1, '7a0403']],
  viridis: [[0, '440154'], [0.25, '3b528b'], [0.5, '21918c'], [0.75, '5ec962'], [1, 'fde725']],
  coolwarm: [[0, '3b4cc0'], [0.25, '7b9ff9'], [0.5, 'dddddd'], [0.75, 'f49a7b'], [1, 'b40426']],
  grayscale: [[0, '000000'], [1, 'ffffff']],
};

export function colorStops(map: VtkColorMapName | VtkColorStops): VtkColorStops {
  return typeof map === 'string' ? PRESETS[map] : [...map].sort((a, b) => a[0] - b[0]);
}

/** 256×1 RGBA lookup table sampled by the field shader. */
export function colorTexture(map: VtkColorMapName | VtkColorStops): THREE.DataTexture {
  const stops = colorStops(map).map(([t, hex]) => ({ t, color: new THREE.Color(parseHexa(hex).rgb), alpha: parseHexa(hex).alpha }));
  const size = 256; const data = new Uint8Array(size * 4); const color = new THREE.Color();
  for (let i = 0; i < size; i++) {
    const t = i / (size - 1);
    let k = 0; while (k < stops.length - 2 && t > stops[k + 1].t) k++;
    const a = stops[k], b = stops[Math.min(k + 1, stops.length - 1)];
    const f = b.t > a.t ? THREE.MathUtils.clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
    color.copy(a.color).lerp(b.color, f);
    data.set([color.r * 255, color.g * 255, color.b * 255, (a.alpha + (b.alpha - a.alpha) * f) * 255], i * 4);
  }
  const texture = new THREE.DataTexture(data, size, 1, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping; texture.needsUpdate = true;
  return texture;
}

/** CSS linear-gradient (bottom → top) for the legend. */
export function cssGradient(map: VtkColorMapName | VtkColorStops): string {
  return `linear-gradient(to top, ${colorStops(map).map(([t, hex]) => `#${hex.replace('#', '').slice(0, 6)} ${(t * 100).toFixed(1)}%`).join(', ')})`;
}

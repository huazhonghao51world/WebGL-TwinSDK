/** Repairs material values that glTF requires to be in [0, 1]; returns which fixes were applied. */
export interface MaterialRangeFixes { emissiveRemoved: boolean; colorClamped: boolean; opacityClamped: boolean }

interface RgbLike { r: number; g: number; b: number; setRGB(r: number, g: number, b: number): unknown }
interface MaterialLike { color?: RgbLike; emissive?: RgbLike; emissiveIntensity?: number; opacity?: number }

const clamp01 = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
const outOfRange = (color: RgbLike) => [color.r, color.g, color.b].some(value => !Number.isFinite(value) || value < 0 || value > 1);

export function sanitizeMaterialRanges(material: MaterialLike): MaterialRangeFixes {
  const fixes: MaterialRangeFixes = { emissiveRemoved: false, colorClamped: false, opacityClamped: false };
  // Out-of-range emissive is treated as exporter garbage: keeping it would make the surface glow white.
  if (material.emissive && outOfRange(material.emissive)) {
    material.emissive.setRGB(0, 0, 0);
    if (material.emissiveIntensity !== undefined) material.emissiveIntensity = 1;
    fixes.emissiveRemoved = true;
  }
  if (material.color && outOfRange(material.color)) {
    material.color.setRGB(clamp01(material.color.r), clamp01(material.color.g), clamp01(material.color.b));
    fixes.colorClamped = true;
  }
  if (material.opacity !== undefined && clamp01(material.opacity) !== material.opacity) {
    material.opacity = clamp01(material.opacity);
    fixes.opacityClamped = true;
  }
  return fixes;
}

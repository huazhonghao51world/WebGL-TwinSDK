import { describe, expect, it } from 'vitest';
import { Color, MeshStandardMaterial } from 'three';
import { sanitizeMaterialRanges } from '../packages/sdk/src/material-sanitize.js';

describe('FBX material range repair', () => {
  it('removes out-of-range emissive instead of producing a white-glowing surface', () => {
    const material = new MeshStandardMaterial({ color: new Color(0.46, 0.46, 0.46), emissive: new Color(1815.88, 1815.88, 1815.88), emissiveIntensity: 24 });
    expect(sanitizeMaterialRanges(material)).toEqual({ emissiveRemoved: true, colorClamped: false, opacityClamped: false });
    expect(material.emissive.toArray()).toEqual([0, 0, 0]);
    expect(material.emissiveIntensity).toBe(1);
    expect(material.color.r).toBeCloseTo(0.46);
  });
  it('keeps valid emissive, clamps base color and opacity', () => {
    const material = new MeshStandardMaterial({ color: new Color(1.5, -0.2, 0.5), emissive: new Color(1, 0.5, 0), emissiveIntensity: 3 });
    material.opacity = 1.4;
    expect(sanitizeMaterialRanges(material)).toEqual({ emissiveRemoved: false, colorClamped: true, opacityClamped: true });
    expect(material.emissive.toArray()).toEqual([1, 0.5, 0]);
    expect(material.emissiveIntensity).toBe(3);
    expect(material.color.toArray()).toEqual([1, 0, 0.5]);
    expect(material.opacity).toBe(1);
  });
});

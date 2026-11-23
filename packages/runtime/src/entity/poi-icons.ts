/**
 * Industrial control-room style POI marker icons (SVG data URLs).
 * viewBox 0 0 64 92, anchor = bottom-center (32, 88).
 */

export const POI_ICON_PRESETS = ['industrial', 'device', 'alarm', 'warning', 'energy', 'safety', 'camera', 'sensor', 'logistics', 'fire'] as const;
export type PoiIconPreset = typeof POI_ICON_PRESETS[number];

export interface PoiIconTheme {
  accent: string;
  accentActive: string;
}

export const POI_ICON_THEMES: Record<PoiIconPreset, PoiIconTheme> = {
  industrial: { accent: '#19c3ff', accentActive: '#7fe0ff' },
  device: { accent: '#2de0c2', accentActive: '#8ff5e3' },
  alarm: { accent: '#ff3b4f', accentActive: '#ff7a87' },
  warning: { accent: '#ffb020', accentActive: '#ffd36b' },
  energy: { accent: '#c6ff3d', accentActive: '#e4ff8f' },
  safety: { accent: '#33d17a', accentActive: '#7ff0ad' },
  camera: { accent: '#8b7bff', accentActive: '#bdb3ff' },
  sensor: { accent: '#4fa8ff', accentActive: '#9acdff' },
  logistics: { accent: '#ff8a2a', accentActive: '#ffb878' },
  fire: { accent: '#ff5a1f', accentActive: '#ff9a5c' },
};

// Head shapes, centered at (32,30).
const HEX = 'M32 6L52.8 18V42L32 54L11.2 42V18Z';
const SHAPES: Record<PoiIconPreset, string> = {
  industrial: HEX,
  device: 'M16 8H48Q56 8 56 16V44Q56 52 48 52H16Q8 52 8 44V16Q8 8 16 8Z',
  alarm: 'M32 6A24 24 0 1 1 31.99 6Z',
  warning: 'M32 5Q35 5 36.6 7.8L57 45Q58.6 50 54 51H10Q5.4 50 7 45L27.4 7.8Q29 5 32 5Z',
  energy: 'M32 4L56 28Q58 30 56 32L32 56L8 32Q6 30 8 28Z',
  safety: 'M32 5L54 13V30Q54 46 32 55Q10 46 10 30V13Z',
  camera: 'M22 7H42L55 20V40L42 53H22L9 40V20Z',
  sensor: 'M32 6A24 24 0 1 1 31.99 6Z',
  logistics: 'M20 8H44L56 30L44 52H20L8 30Z',
  fire: 'M32 6A24 24 0 1 1 31.99 6Z',
};

// Pictograms drawn in head-center coordinates (32,30). F = filled, S = stroked.
const GLYPHS: Record<PoiIconPreset, { f?: string; s?: string }> = {
  industrial: {
    f: 'M29.6 16h4.8l.8 3.6 2.6 1.1 3.1-2 3.4 3.4-2 3.1 1.1 2.6 3.6.8v4.8l-3.6.8-1.1 2.6 2 3.1-3.4 3.4-3.1-2-2.6 1.1-.8 3.6h-4.8l-.8-3.6-2.6-1.1-3.1 2-3.4-3.4 2-3.1-1.1-2.6-3.6-.8v-4.8l3.6-.8 1.1-2.6-2-3.1 3.4-3.4 3.1 2 2.6-1.1zM32 25a5 5 0 1 0 .01 0z',
  },
  device: {
    f: 'M24 22h16v16H24zM28.5 26.5v7h7v-7z',
    s: 'M27 18v4M32 18v4M37 18v4M27 38v4M32 38v4M37 38v4M20 25h4M20 30h4M20 35h4M40 25h4M40 30h4M40 35h4',
  },
  alarm: {
    f: 'M32 16.5q1.6 0 1.8 1.7Q41 20 41 28v6l3 4H20l3-4v-6q0-8 7.2-9.8 .2-1.7 1.8-1.7zM28.6 40h6.8a3.4 3.4 0 0 1-6.8 0z',
  },
  warning: {
    f: 'M29.6 19h4.8l-.9 15h-3zM32 37.2a2.6 2.6 0 1 1-.01 0z',
  },
  energy: { f: 'M35 14L22 32h8l-3 14 13-18h-8z' },
  safety: { s: 'M23.5 30.5l6 6 11-12' },
  camera: {
    f: 'M18 22.5l19-4.5 2 8-19 4.5zM39.5 23l4.5-1.5 1.5 6-4.5 1z',
    s: 'M28 29.5l2 6H22M22 32v7',
  },
  sensor: {
    f: 'M32 31.5a3 3 0 1 1-.01 0z',
    s: 'M26.3 28.8a8 8 0 0 1 11.4 0M22 24.8a14 14 0 0 1 20 0M30.5 36L32 34.5 33.5 36',
  },
  logistics: {
    f: 'M21 23.5l11-5.5 11 5.5-11 5.5zM20 25.5l11 5.5v12l-11-5.5zM44 25.5l-11 5.5v12l11-5.5z',
  },
  fire: {
    f: 'M32 15q2 6 7 10.5t4.5 10.5q-1.5 9-11.5 9t-11.5-9q-.5-6 4-10 .5 4 3.5 5-1-9 4-16zM32 44q-4.5 0-5-4.5 0-3 3.5-6 0 2.5 2 3 1-2.5 1-5.5 4 3 4 7.5-.5 5.5-5.5 5.5z',
  },
};

const cache = new Map<string, string>();

function buildSvg(preset: PoiIconPreset, active: boolean): string {
  const theme = POI_ICON_THEMES[preset];
  const a = active ? theme.accentActive : theme.accent;
  const id = `${preset}${active ? 'A' : 'N'}`;
  const shape = SHAPES[preset];
  const g = GLYPHS[preset];
  const glyphFill = active ? '#ffffff' : a;
  const fireInner = preset === 'fire' ? (active ? '#ffe28a' : '#ffc04a') : null;
  let glyph = '';
  if (g.f) {
    if (fireInner) {
      const [outer, inner] = g.f.split('zM');
      glyph += `<path d="${outer}z" fill="${glyphFill}"/><path d="M${inner}" fill="${fireInner}"/>`;
    } else {
      glyph += `<path d="${g.f}" fill="${glyphFill}" fill-rule="evenodd"/>`;
    }
  }
  if (g.s) glyph += `<path d="${g.s}" fill="none" stroke="${glyphFill}" stroke-width="${preset === 'safety' ? 4.2 : 2.6}" stroke-linecap="round" stroke-linejoin="round"/>`;

  const pulse = active
    ? `<path d="${shape}" fill="none" stroke="${a}" stroke-width="1.5" opacity=".45" transform="translate(32 30) scale(1.13) translate(-32 -30)"/>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="92" viewBox="0 0 64 92">`
    + `<defs>`
    + `<linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a4552"/><stop offset=".55" stop-color="#1b222b"/><stop offset="1" stop-color="#0d1117"/></linearGradient>`
    + `<linearGradient id="${id}r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${a}" stop-opacity=".55"/></linearGradient>`
    + `<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${a}" stop-opacity=".2"/></linearGradient>`
    + `<radialGradient id="${id}c" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="${a}" stop-opacity="${active ? 0.45 : 0.22}"/><stop offset="1" stop-color="${a}" stop-opacity="0"/></radialGradient>`
    + `<radialGradient id="${id}g" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="${a}" stop-opacity=".9"/><stop offset="1" stop-color="${a}" stop-opacity="0"/></radialGradient>`
    + `<filter id="${id}f" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${active ? 2.6 : 1.4}"/></filter>`
    + `</defs>`
    + `<ellipse cx="32" cy="88" rx="${active ? 13 : 10}" ry="3.2" fill="url(#${id}g)"/>`
    + `<path d="M30.4 52H33.6L32.9 86H31.1Z" fill="url(#${id}s)"/>`
    + `<circle cx="32" cy="87" r="2" fill="${a}"/>`
    + `<path d="${shape}" fill="${a}" opacity="${active ? 0.85 : 0.5}" filter="url(#${id}f)"/>`
    + pulse
    + `<path d="${shape}" fill="url(#${id}b)" stroke="#05080c" stroke-width="3.5" stroke-linejoin="round"/>`
    + `<path d="${shape}" fill="url(#${id}c)" stroke="url(#${id}r)" stroke-width="2.2" stroke-linejoin="round"/>`
    + `<path d="${shape}" fill="none" stroke="#fff" stroke-opacity=".12" stroke-width="1" transform="translate(32 30) scale(.84) translate(-32 -30)"/>`
    + `<g transform="translate(32 ${preset === 'warning' ? 32 : 30}) scale(${preset === 'warning' ? 0.85 : 1}) translate(-32 -30)">${glyph}</g>`
    + `</svg>`;
}

/** Returns an SVG data URL ('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)). */
export function poiIconUrl(preset: PoiIconPreset, active: boolean): string {
  const key = `${preset}|${active ? 1 : 0}`;
  let url = cache.get(key);
  if (!url) {
    url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(buildSvg(preset, active));
    cache.set(key, url);
  }
  return url;
}

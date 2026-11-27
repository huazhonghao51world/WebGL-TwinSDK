import * as THREE from 'three';
import { TwinError, type Vec3 } from '@twin/contracts';
import { parseHexa, type EntityDataMap, type CoveringType, type PATH_PRESETS, type RANGE_PRESETS } from './schema.js';
import { poiIconUrl, POI_ICON_THEMES } from './poi-icons.js';
type PathPreset = keyof typeof PATH_PRESETS; type RangePreset = keyof typeof RANGE_PRESETS;
import { PoiLayer, R, type PoiItem, type PoiSlot } from './poi-layer.js';
import { PROXY_LAYER } from '../picking.js';
import { VtkRenderer } from '../vtk/renderer.js';

export interface FrameContext { seconds: number; camera: THREE.PerspectiveCamera; viewport: { width: number; height: number } }
export interface CoveringRenderer<T extends CoveringType = CoveringType> {
  readonly object: THREE.Object3D;
  update(data: EntityDataMap[T]): Promise<void> | void;
  frame?(context: FrameContext): void;
  pickables(): THREE.Object3D[];
  bounds(): THREE.Box3;
  setActive?(active: boolean): void;
  /** Called after the manager or motion changed `object` (visibility, transform) outside of update(). */
  sync?(): void;
  dispose(): void;
}

/* --------------------------------------------------------------- shared pattern shader */

const PATTERN_VERTEX = /* glsl */`
uniform int uTube;
varying vec2 vUv; varying vec3 vWorld; varying vec3 vNormal;
void main() {
  vUv = uv; vec4 world = modelMatrix * vec4(position, 1.0); vWorld = world.xyz;
  vNormal = uTube == 1 ? normalize(mat3(modelMatrix) * normal) : vec3(0.0, 1.0, 0.0);
  gl_Position = projectionMatrix * viewMatrix * world;
}`;
/*
 * uSurface: 0 = line (u along length in metres/width units, v across), 1 = wall (u along perimeter, v up 0..1),
 * 2 = ground fill (world XZ). uMode selects the pattern for that surface.
 */
const PATTERN_FRAGMENT = /* glsl */`
uniform vec3 uColor; uniform vec3 uColor2; uniform float uOpacity; uniform float uTime; uniform float uSpeed;
uniform float uRepeat; uniform int uSurface; uniform int uMode; uniform vec2 uCenter; uniform float uScale; uniform float uProgress; uniform float uUvLength;
uniform int uTube;
varying vec2 vUv; varying vec3 vWorld; varying vec3 vNormal;
float band(float x, float a, float b) { return smoothstep(a - 0.02, a, x) * (1.0 - smoothstep(b, b + 0.02, x)); }
/* Pixel-width anti-aliased band edge, stable at any distance / DPR. */
float aaEdge(float x) { float w = max(fwidth(x), 1e-4) * 1.25; return smoothstep(0.0, w, x); }
const vec3 STEEL = vec3(0.07, 0.085, 0.10);
void main() {
  float t = uTime * uSpeed; float a = 1.0;
  vec3 tint = uSurface == 0 && uProgress >= 0.0 && vUv.x / max(uUvLength, 0.0001) <= uProgress ? uColor2 : uColor;
  vec3 c = tint;
  if (uSurface == 0) {
    float u = vUv.x * uRepeat; float v = vUv.y; float d = abs(v - 0.5);
    if (uMode == 1) { float x = fract(u - t); float k = x + d * 0.9; a = 0.35 + 0.65 * band(k, 0.15, 0.45); }
    else if (uMode == 2) { a = step(fract(u - t), 0.5); }
    else if (uMode == 3) { vec2 p = vec2(fract(u - t) - 0.5, v - 0.5); a = 1.0 - smoothstep(0.18, 0.24, length(p)); }
    else if (uMode == 4) { float x = fract(u * 0.08 - t * 0.25); a = 0.25 + 0.75 * exp(-pow((x - 0.5) * 9.0, 2.0)); }
    else if (uMode == 5) { float x = fract(u * 0.05 - t * 0.2); a = 0.3 + 0.7 * smoothstep(0.9, 1.0, x); c = mix(tint, vec3(1.0), smoothstep(0.95, 1.0, x)); }
    else if (uMode == 6) { float rail = band(d, 0.32, 0.4); float sleeper = step(fract(u * 2.0), 0.3) * step(d, 0.45); a = max(rail, sleeper * 0.8); }
    else if (uMode == 7) { float x = fract(u - t); a = band(x + d * 0.9, 0.2, 0.42) ; }
    else if (uMode == 8) { float x = fract(u - t); a = (0.4 + 0.6 * band(x + d * 0.9, 0.12, 0.35)) * step(fract(u * 0.5 - t * 0.5), 0.7); }
    else if (uMode == 9) { float x = fract(u * 0.5 - t); a = step(x, 0.6) * (0.5 + 0.5 * step(fract(u * 2.0 - t * 4.0), 0.5)); }
    else if (uMode == 10) {
      // Conveyor: rubber belt with moving slats between two steel side rails.
      float slat = band(fract(u * 1.5 - t), 0.0, 0.1);
      float rail = smoothstep(0.36, 0.4, d);
      float railLine = band(d, 0.44, 0.47);
      vec3 belt = vec3(0.09, 0.1, 0.11) + slat * 0.1;
      c = mix(belt, tint * 0.7, rail) + tint * railLine * 0.6;
      a = 0.97;
    } else if (uMode == 11) {
      // Energy beam: white-hot core, soft halo and travelling pulses.
      float core = exp(-d * d * 90.0); float glow = exp(-d * d * 10.0);
      float pulse = pow(fract(u * 0.12 - t * 0.6), 10.0);
      c = mix(tint, vec3(1.0), clamp(core * 0.85 + pulse * core, 0.0, 1.0));
      a = clamp(glow * 0.55 + core + pulse * glow * 0.6, 0.0, 1.0);
    } else if (uMode == 12) {
      // Hazard route: black/yellow chevrons marching forward, steel trim.
      float chevron = step(fract(u * 0.6 - t * 0.6 + d * 1.2), 0.5);
      c = mix(vec3(0.06, 0.065, 0.07), tint, chevron);
      float trim = smoothstep(0.42, 0.46, d);
      c = mix(c, vec3(0.85), trim * 0.8);
      a = 0.95;
    } else if (uMode == 13) {
      // AGV lane: translucent lane, solid edge lines, running centre dashes.
      float edges = band(d, 0.4, 0.47);
      float dash = step(fract(u * 0.2 - t * 0.4), 0.55) * (1.0 - smoothstep(0.03, 0.05, d));
      a = max(0.14, max(edges, dash));
      c = mix(tint * 0.6, tint, max(edges, dash));
    } else if (uMode == 14) {
      // Evacuation: glowing green lane, white edge lines and bright chevrons running toward the exit (tip at the centre line, pointing along travel).
      float edges = band(d, 0.42, 0.48);
      float chev = fract(u * 0.5 - t * 0.9 + d * 0.9);
      float arrow = smoothstep(0.0, 0.05, chev) * (1.0 - smoothstep(0.28, 0.36, chev)) * (1.0 - smoothstep(0.34, 0.4, d));
      float lane = 0.28 + 0.12 * exp(-d * d * 8.0);
      c = mix(tint * 0.55, vec3(1.0), edges * 0.85);
      c = mix(c, mix(tint, vec3(1.0), 0.45), arrow);
      a = max(lane, max(edges, arrow));
    } else if (uMode == 15) {
      // Flow light: near-transparent lane, thin luminous core and soft comets sliding toward the end (minimal, see-through).
      float core = exp(-d * d * 70.0);
      float halo = exp(-d * d * 7.0);
      float x = fract(u * 0.07 - t * 0.32);
      float comet = pow(x, 5.0) * (1.0 - smoothstep(0.965, 1.0, x));
      c = mix(tint, vec3(1.0), clamp(core * 0.45 + comet * core * 0.9, 0.0, 1.0));
      a = clamp(halo * 0.1 + core * 0.3 + comet * (0.25 * halo + 0.6 * core), 0.0, 0.92);
    }
    if (uTube == 1) {
      // Brushed-metal pipe: lambert-ish wrap + rim + specular streak relative to the camera.
      vec3 n = normalize(vNormal); vec3 view = normalize(cameraPosition - vWorld);
      float ndv = clamp(dot(n, view), 0.0, 1.0);
      float lit = 0.38 + 0.62 * clamp(dot(n, normalize(vec3(0.35, 1.0, 0.25))) * 0.5 + 0.5, 0.0, 1.0);
      float spec = pow(ndv, 24.0) * 0.55;
      float rim = pow(1.0 - ndv, 3.0) * 0.35;
      float seam = band(fract(u * 0.25), 0.0, 0.025) * 0.35;
      c = c * lit * (1.0 - seam) + vec3(spec) + tint * rim;
      a = max(a, 0.55);
    } else if (uMode < 10) {
      // Engineered strip: dark steel border, bright centre line, crisp AA edges.
      float edge = aaEdge(v) * aaEdge(1.0 - v);
      float border = smoothstep(0.36, 0.44, d);
      float core = 1.0 - smoothstep(0.0, 0.07, d);
      c = mix(c, mix(STEEL, c, 0.35), border * 0.75) + c * core * 0.45;
      a = max(a, border * 0.85) * edge;
    }
  } else if (uSurface == 1) {
    float u = vUv.x; float v = vUv.y; float fade = 1.0 - v;
    if (uMode == 0) a = 0.0;
    else if (uMode == 1) a = fade * (0.55 + 0.45 * sin((v * 4.0 - t) * 6.2831));
    else if (uMode == 2) a = fade * 0.25 + band(fract(v * 3.0 - t), 0.0, 0.08);
    else if (uMode == 3) a = max(band(fract(u * 0.5), 0.0, 0.04), band(fract(v * 5.0), 0.0, 0.05)) * (0.4 + 0.6 * fade) + fade * 0.15;
    else if (uMode == 4) a = fade * (0.2 + 0.8 * step(fract(u * 0.5 - t * 0.5), 0.5));
    else if (uMode == 5) a = fade * (0.2 + 0.8 * step(fract((u + v * 2.0) * 0.5 - t * 0.5), 0.5));
    else if (uMode == 6) a = fade * 0.6 + band(v, 0.94, 1.0);
    else if (uMode == 8) {
      // Industrial safety barrier: hazard stripes between two steel rails.
      float stripe = step(fract((u + v * 1.2) * 0.6 - t * 0.15), 0.5);
      float rails = max(band(v, 0.0, 0.1), band(v, 0.9, 1.0));
      c = mix(STEEL, uColor, stripe);
      c = mix(c, mix(STEEL, uColor, 0.25), rails);
      a = mix(0.82 - 0.25 * v, 0.95, rails);
    }
    else if (uMode == 9) {
      // Restricted: breathing red curtain with rising scan lines.
      float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
      a = fade * (0.18 + 0.4 * pulse) + band(fract(v * 5.0 - t * 0.8), 0.0, 0.04) * fade * 0.8;
    } else if (uMode == 10) {
      // Glass curtain wall: tinted pane, mullions, transom and a slow light sweep.
      float mullion = band(fract(u * 0.33), 0.0, 0.02);
      float transom = band(v, 0.48, 0.5);
      float sweep = exp(-pow((fract(u * 0.04 - t * 0.08) - 0.5) * 30.0, 2.0));
      a = 0.1 + 0.16 * fade + mullion * 0.75 + transom * 0.45 + sweep * 0.35;
      c = mix(tint, vec3(1.0), sweep * 0.5 + mullion * 0.2);
    } else if (uMode == 11) {
      // Equipment fence: diagonal wire mesh between steel posts.
      float wire = max(band(fract((u + v * 2.0) * 1.6), 0.0, 0.06), band(fract((u - v * 2.0) * 1.6), 0.0, 0.06));
      float post = band(fract(u * 0.4), 0.0, 0.035);
      a = max(wire * 0.7, post);
      c = mix(tint, vec3(0.82, 0.86, 0.9), post * 0.6);
    }
    else a = pow(fade, 1.6) * 0.9 + band(v, 0.96, 1.0) * 0.8;
    if (uMode != 0 && uMode != 8) {
      // Glowing cap rail and base line give every wall a finished, machined edge.
      float cap = 1.0 - smoothstep(0.0, max(fwidth(v), 1e-4) * 2.5, 1.0 - v);
      float base = (1.0 - smoothstep(0.0, 0.06, v)) * 0.6;
      float vertical = band(fract(u * 0.2), 0.0, 0.015) * fade * 0.35;
      a = max(a, max(cap, max(base, vertical)));
      c = mix(c, min(c * 1.6 + 0.15, vec3(1.0)), cap);
    }
  } else {
    vec2 p = vWorld.xz / max(uScale, 0.001);
    if (uMode == 0) a = 0.0;
    else if (uMode == 1) a = 1.0;
    else if (uMode == 2) a = 0.35 + 0.65 * mod(floor(p.x) + floor(p.y), 2.0);
    else if (uMode == 3) a = 0.35 + 0.65 * mod(floor(p.x * 0.5) + floor(p.y * 0.5), 2.0);
    else if (uMode >= 4 && uMode <= 6) { float r = uMode == 4 ? 0.25 : uMode == 5 ? 0.15 : 0.35; a = 1.0 - smoothstep(r - 0.04, r, length(fract(p) - 0.5)); }
    else if (uMode == 7) a = step(fract((p.x + p.y) * 0.7 - t), 0.35);
    else if (uMode == 8) { vec2 q = vWorld.xz - uCenter; float ang = atan(q.y, q.x); float sweep = fract((ang / 6.2831) - t * 0.25); a = 0.15 + 0.85 * pow(1.0 - sweep, 6.0); }
    else if (uMode == 9) a = 0.3 + 0.6 * step(fract((p.x - p.y) * 0.5), 0.5);
    if (uMode != 0) {
      // Faint 1 m survey grid gives fills a precise, engineered texture.
      vec2 g = abs(fract(vWorld.xz + 0.5) - 0.5) / max(fwidth(vWorld.xz), vec2(1e-4));
      float grid = (1.0 - clamp(min(g.x, g.y), 0.0, 1.0)) * 0.22;
      a = max(a, grid);
    }
  }
  if (a <= 0.003) discard;
  gl_FragColor = vec4(c, a * uOpacity);
}`;
function patternMaterial(surface: 0 | 1 | 2, mode: number, color: string, opacity: number, options: { speed?: number; repeat?: number; side?: THREE.Side; depthTest?: boolean; tube?: boolean } = {}): THREE.ShaderMaterial {
  const parsed = parseHexa(color);
  return new THREE.ShaderMaterial({
    vertexShader: PATTERN_VERTEX, fragmentShader: PATTERN_FRAGMENT, transparent: true, depthWrite: false,
    side: options.side ?? THREE.DoubleSide, depthTest: options.depthTest ?? true,
    polygonOffset: surface === 2, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    uniforms: {
      uColor: { value: new THREE.Color(parsed.rgb) }, uColor2: { value: new THREE.Color('#ffffff') },
      uOpacity: { value: parsed.alpha * opacity }, uTime: { value: 0 }, uSpeed: { value: options.speed ?? 1 },
      uRepeat: { value: options.repeat ?? 1 }, uSurface: { value: surface }, uMode: { value: mode },
      uCenter: { value: new THREE.Vector2() }, uScale: { value: 1 }, uProgress: { value: -1 }, uUvLength: { value: 1 },
      uTube: { value: options.tube ? 1 : 0 },
    },
  });
}
function disposeObject(object: THREE.Object3D): void {
  object.traverse(child => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
    for (const material of materials) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
      if (material instanceof THREE.ShaderMaterial) for (const uniform of Object.values(material.uniforms)) if (uniform.value instanceof THREE.Texture) uniform.value.dispose();
      material.dispose();
    }
  });
  object.removeFromParent();
}
function tickPatterns(object: THREE.Object3D, seconds: number): void {
  object.traverse(child => {
    const material = (child as THREE.Mesh).material;
    if (material instanceof THREE.ShaderMaterial && material.uniforms.uTime) material.uniforms.uTime.value = seconds;
  });
}
abstract class MeshCovering<T extends CoveringType> implements CoveringRenderer<T> {
  readonly object = new THREE.Group();
  abstract update(data: EntityDataMap[T]): void | Promise<void>;
  frame(context: FrameContext): void { tickPatterns(this.object, context.seconds); }
  pickables(): THREE.Object3D[] { const list: THREE.Object3D[] = []; this.object.traverse(child => { if ((child as THREE.Mesh).isMesh) list.push(child); }); return list; }
  bounds(): THREE.Box3 { return new THREE.Box3().setFromObject(this.object); }
  protected reset(): void { for (const child of [...this.object.children]) disposeObject(child); }
  dispose(): void { this.reset(); this.object.removeFromParent(); }
}

/* ------------------------------------------------------------------ geometry helpers */

/** Flat ribbon along a polyline, facing +Y; uv.x is the distance along the line divided by `width`. */
function ribbon(points: THREE.Vector3[], width: number, closed: boolean): THREE.BufferGeometry {
  const list = closed ? [...points, points[0]] : points;
  const positions: number[] = []; const uvs: number[] = []; const index: number[] = [];
  let distance = 0;
  for (let i = 0; i < list.length; i++) {
    const prev = list[Math.max(0, i - 1)]; const next = list[Math.min(list.length - 1, i + 1)];
    const dir = next.clone().sub(prev).setY(0);
    if (dir.lengthSq() < 1e-10) dir.set(1, 0, 0);
    dir.normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(width / 2);
    if (i > 0) distance += list[i].distanceTo(list[i - 1]);
    const p = list[i];
    positions.push(p.x + side.x, p.y, p.z + side.z, p.x - side.x, p.y, p.z - side.z);
    uvs.push(distance / width, 0, distance / width, 1);
    if (i > 0) { const a = (i - 1) * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}
function polylineLength(points: THREE.Vector3[]): number { let total = 0; for (let i = 1; i < points.length; i++) total += points[i].distanceTo(points[i - 1]); return total; }
function tube(points: THREE.Vector3[], radius: number, radial: number, closed: boolean): { geometry: THREE.BufferGeometry; length: number } {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const list = closed ? [...points, points[0]] : points;
  for (let i = 1; i < list.length; i++) path.add(new THREE.LineCurve3(list[i - 1], list[i]));
  const length = polylineLength(list);
  return { geometry: new THREE.TubeGeometry(path as unknown as THREE.Curve<THREE.Vector3>, Math.max(8, Math.min(4000, (list.length - 1) * 12)), radius, radial, false), length };
}
function ringToShape(ring: number[][]): THREE.Vector2[] { return ring.map(([x, z]) => new THREE.Vector2(x, -z)); }
function shapeFrom(rings: number[][][]): THREE.Shape {
  const shape = new THREE.Shape(ringToShape(rings[0]));
  for (const hole of rings.slice(1)) shape.holes.push(new THREE.Path(ringToShape(hole)));
  return shape;
}
/** ShapeGeometry lives in XY; rotate onto the XZ ground plane (shape y = -z). */
function groundShape(shape: THREE.Shape, y: number): THREE.BufferGeometry {
  const geometry = new THREE.ShapeGeometry(shape);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, y, 0);
  return geometry;
}
function wall(ring: THREE.Vector3[], height: number): THREE.BufferGeometry {
  const list = [...ring, ring[0]];
  const positions: number[] = []; const uvs: number[] = []; const index: number[] = [];
  let distance = 0;
  for (let i = 0; i < list.length; i++) {
    if (i > 0) distance += list[i].distanceTo(list[i - 1]);
    const p = list[i];
    positions.push(p.x, p.y, p.z, p.x, p.y + height, p.z);
    uvs.push(distance, 0, distance, 1);
    if (i > 0) { const a = (i - 1) * 2; index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  return geometry;
}

/* ----------------------------------------------------------------------------- Path */

const PATH_MODES: Record<string, { mode: number; pipe?: 'round' | 'square'; hidden?: boolean }> = {
  fit_solid: { mode: 0 }, adaptive_solid: { mode: 0 }, solid: { mode: 0 }, none: { mode: 0, hidden: true }, arrow: { mode: 1 },
  arrow_dot: { mode: 3 }, dashed_dot: { mode: 9 }, arrow_dashed: { mode: 8 }, flash: { mode: 4 }, scan_line: { mode: 5 },
  brimless_arrow: { mode: 7 }, railway: { mode: 6 }, dashed_line: { mode: 2 },
  round_pipe: { mode: 0, pipe: 'round' }, square_pipe: { mode: 0, pipe: 'square' }, pipe1: { mode: 1, pipe: 'round' }, pipe2: { mode: 4, pipe: 'round' },
};
/** Preset-only looks that have no wdpapi 	ype equivalent. */
const PATH_PRESET_MODES: Partial<Record<PathPreset, { mode: number; pipe?: 'round' | 'square'; hidden?: boolean }>> = {
  conveyor: { mode: 10 }, energy_beam: { mode: 11 }, hazard_route: { mode: 12 }, agv_lane: { mode: 13 }, evacuation: { mode: 14 }, flow_light: { mode: 15 },
};
export class PathRenderer extends MeshCovering<'Path'> {
  private progress: number | null = null;
  points: THREE.Vector3[] = [];
  /** Colours the travelled part of the path with passColor (used by MoveAlongPath); null clears it. */
  setProgress(fraction: number | null): void {
    this.progress = fraction;
    this.object.traverse(child => {
      const material = (child as THREE.Mesh).material;
      if (material instanceof THREE.ShaderMaterial && material.uniforms.uProgress) material.uniforms.uProgress.value = fraction ?? -1;
    });
  }
  update(data: EntityDataMap['Path']): void {
    this.reset();
    this.points = data.polyline.coordinates.map(point => new THREE.Vector3(...point));
    if (data.polyline.bClosed) this.points.push(this.points[0].clone());
    const style = data.pathStyle;
    const spec = (style.preset && PATH_PRESET_MODES[style.preset]) || PATH_MODES[style.type];
    if (spec.hidden) return;
    const points = data.polyline.coordinates.map(point => new THREE.Vector3(...point));
    const speed = style.speedupFactor;
    if (spec.pipe) {
      const { geometry, length } = tube(points, style.width / 2, spec.pipe === 'square' ? 4 : 16, data.polyline.bClosed);
      const material = patternMaterial(0, spec.mode, style.color, Math.max(style.opacity, 0.15), { speed, repeat: length / Math.max(style.width * 2, 0.01), side: THREE.FrontSide, tube: true });
      material.uniforms.uColor2.value.set(parseHexa(style.passColor).rgb);
      this.object.add(new THREE.Mesh(geometry, material));
    } else {
      const lifted = points.map(point => point.clone().add(new THREE.Vector3(0, 0.03, 0)));
      const material = patternMaterial(0, spec.mode, style.color, Math.max(style.opacity, 0.15), { speed });
      material.uniforms.uColor2.value.set(parseHexa(style.passColor).rgb);
      material.uniforms.uUvLength.value = polylineLength(data.polyline.bClosed ? [...lifted, lifted[0]] : lifted) / style.width;
      this.object.add(new THREE.Mesh(ribbon(lifted, style.width, data.polyline.bClosed), material));
    }
    if (this.progress !== null) this.setProgress(this.progress);
  }
}

/* ------------------------------------------------------------------------- Parabola */

export class ParabolaRenderer extends MeshCovering<'Parabola'> {
  update(data: EntityDataMap['Parabola']): void {
    this.reset();
    const style = data.parabolaStyle;
    const mode = style.type === 'arrow' ? 1 : style.type === 'scanline' ? 5 : 0;
    const coordinates = data.polyline.coordinates;
    for (let i = 1; i < coordinates.length; i++) {
      const start = new THREE.Vector3(...coordinates[i - 1]);
      const end = new THREE.Vector3(...coordinates[i]);
      const t = Math.min(0.95, Math.max(0.05, style.topScale));
      const apex = start.clone().lerp(end, t);
      apex.y = Math.max(start.y, end.y) + style.topHeight;
      const control = apex.clone().sub(start.clone().multiplyScalar((1 - t) ** 2)).sub(end.clone().multiplyScalar(t * t)).divideScalar(2 * t * (1 - t));
      const curve = style.gather ? new THREE.QuadraticBezierCurve3(end, control, start) : new THREE.QuadraticBezierCurve3(start, control, end);
      const length = curve.getLength();
      const geometry = new THREE.TubeGeometry(curve, 96, style.width / 2, 10, false);
      this.object.add(new THREE.Mesh(geometry, patternMaterial(0, mode, style.color, 1, { repeat: length / Math.max(style.width * 3, 0.01), side: THREE.FrontSide, tube: true })));
    }
  }
}

/* ---------------------------------------------------------------------------- Range */

const RANGE_WALL_MODE: Record<string, number> = {
  none: 0, wave: 1, loop_line: 2, grid: 3, stripe: 4, bias: 5, box_wave_line: 1, box_wave: 1, box_solid_line: 6, box_solid: 6,
  technology_01: 2, technology_02: 3, classic_01: 7, classic_02: 6, minimalist_01: 7, minimalist_02: 2, industrial_01: 8,
};
const RANGE_FILL_MODE: Record<string, number> = { none: 0, solid: 1, block: 2, block2: 3, dot: 4, dot2: 5, dot3: 6, dash_line: 7, radar: 8 };
const RANGE_PRESET_MODES: Record<RangePreset, { wall?: number; fill?: number }> = {
  hazard_zone: { fill: 9 }, restricted_area: { wall: 9, fill: 9 }, work_area: { wall: 10 }, equipment_fence: { wall: 11 },
  cleanroom: { wall: 10 }, scan_zone: {}, storage_zone: {}, safe_zone: { wall: 10 },
};
export class RangeRenderer extends MeshCovering<'Range'> {
  update(data: EntityDataMap['Range']): void {
    this.reset();
    const style = data.rangeStyle;
    let rings: number[][][]; let y: number; let center: [number, number];
    if (data.circlePolygon2D) {
      const { center: c, radius, coordZ } = data.circlePolygon2D;
      rings = [Array.from({ length: 96 }, (_, i) => [c[0] + Math.cos(i / 96 * Math.PI * 2) * radius, c[1] + Math.sin(i / 96 * Math.PI * 2) * radius])];
      y = coordZ; center = [c[0], c[1]];
    } else {
      rings = data.polygon2D!.coordinates; y = data.polygon2D!.coordZ;
      const outer = rings[0];
      center = [outer.reduce((s, p) => s + p[0], 0) / outer.length, outer.reduce((s, p) => s + p[1], 0) / outer.length];
    }
    const look = style.preset ? RANGE_PRESET_MODES[style.preset] : undefined;
    const wallMode = look?.wall ?? RANGE_WALL_MODE[style.type];
    if (wallMode && style.height > 0) {
      for (const ring of rings) {
        const points = ring.map(([x, z]) => new THREE.Vector3(x, y, z));
        const material = patternMaterial(1, wallMode, style.color, 1, { speed: 0.6 });
        this.object.add(new THREE.Mesh(wall(points, style.height), material));
      }
    }
    if (style.strokeWeight > 0 && rings.length === 1) {
      const points = rings[0].map(([x, z]) => new THREE.Vector3(x, y + 0.02, z));
      this.object.add(new THREE.Mesh(ribbon(points, style.strokeWeight, true), patternMaterial(0, 0, style.color, 1)));
    }
    const fillMode = style.fillAreaType === 'none' ? 0 : look?.fill ?? RANGE_FILL_MODE[style.fillAreaType];
    if (fillMode) {
      const material = patternMaterial(2, fillMode, style.fillAreaColor, 1, { speed: 0.5 });
      material.uniforms.uCenter.value.set(center[0], center[1]);
      material.uniforms.uScale.value = 1;
      this.object.add(new THREE.Mesh(groundShape(shapeFrom(rings), y + 0.015), material));
    }
  }
}

/* -------------------------------------------------------------------- HighlightArea */

export class HighlightAreaRenderer extends MeshCovering<'HighlightArea'> {
  update(data: EntityDataMap['HighlightArea']): void {
    this.reset();
    const style = data.highlightAreaStyle;
    const rings = data.polygon2D.coordinates;
    const y = data.polygon2D.coordZ;
    const shape = shapeFrom(rings);
    const interior = parseHexa(style.interiorColor);
    this.object.add(new THREE.Mesh(groundShape(shape, y + 0.02), new THREE.MeshBasicMaterial({
      color: interior.rgb, transparent: true, opacity: interior.alpha, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2,
    })));
    const exterior = parseHexa(style.exteriorColor);
    if (exterior.alpha > 0) {
      const outer = new THREE.Shape([new THREE.Vector2(-5000, -5000), new THREE.Vector2(5000, -5000), new THREE.Vector2(5000, 5000), new THREE.Vector2(-5000, 5000)]);
      outer.holes.push(new THREE.Path(ringToShape(rings[0])));
      this.object.add(new THREE.Mesh(groundShape(outer, y + 0.01), new THREE.MeshBasicMaterial({
        color: exterior.rgb, transparent: true, opacity: exterior.alpha, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1,
      })));
    }
    const line = parseHexa(style.exteriorOutlineColor);
    const points = rings[0].map(([x, z]) => new THREE.Vector3(x, y + 0.03, z));
    const width = style.bFeathering ? 0.6 : 0.15;
    this.object.add(new THREE.Mesh(ribbon(points, width, true), new THREE.MeshBasicMaterial({ color: line.rgb, transparent: true, opacity: line.alpha, depthWrite: false, side: THREE.DoubleSide })));
  }
  pickables(): THREE.Object3D[] { return this.object.children.slice(0, 1); }
  bounds(): THREE.Box3 { return new THREE.Box3().setFromObject(this.object.children[0] || this.object); }
}

/* -------------------------------------------------------------------------- HeatMap */

function gradientSampler(colors: string[]): (t: number) => [number, number, number, number] {
  const stops = colors.map(value => { const parsed = parseHexa(value); const c = new THREE.Color(parsed.rgb); return [c.r, c.g, c.b, parsed.alpha] as const; });
  return t => {
    const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x)); const f = x - i;
    return [0, 1, 2, 3].map(k => stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f) as [number, number, number, number];
  };
}
export class HeatMapRenderer extends MeshCovering<'HeatMap'> {
  update(data: EntityDataMap['HeatMap']): void {
    this.reset();
    const features = data.points.features;
    const style = data.heatMapStyle;
    if (!features.length) return;
    const radius = style.brushDiameter / 2;
    let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity; let sumY = 0; let minY = Infinity;
    for (const { point } of features) {
      minX = Math.min(minX, point[0]); maxX = Math.max(maxX, point[0]); minZ = Math.min(minZ, point[2]); maxZ = Math.max(maxZ, point[2]);
      sumY += point[1]; minY = Math.min(minY, point[1]);
    }
    minX -= radius; maxX += radius; minZ -= radius; maxZ += radius;
    const width = maxX - minX; const depth = maxZ - minZ;
    const cells = 384;
    const nx = Math.max(8, Math.round(width >= depth ? cells : cells * width / depth));
    const nz = Math.max(8, Math.round(depth >= width ? cells : cells * depth / width));
    const field = new Float32Array(nx * nz);
    const [low, high] = style.mappingValueRange;
    const rx = radius / width * nx; const rz = radius / depth * nz;
    for (const { point, value } of features) {
      const weight = Math.min(1, Math.max(0, (value - low) / (high - low)));
      const cx = (point[0] - minX) / width * nx; const cz = (point[2] - minZ) / depth * nz;
      for (let z = Math.max(0, Math.floor(cz - rz)); z < Math.min(nz, Math.ceil(cz + rz)); z++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(nx, Math.ceil(cx + rx)); x++) {
          const d = Math.hypot((x + 0.5 - cx) / rx, (z + 0.5 - cz) / rz);
          if (d >= 1) continue;
          const contribution = weight * (1 - d * d) ** 2;
          const index = z * nx + x;
          field[index] = style.blendMode === 'max' ? Math.max(field[index], contribution) : field[index] + contribution;
        }
      }
    }
    const pixels = new Uint8Array(nx * nz * 4);
    // Additive overlap can exceed the mapped range; rescale so density differences stay visible instead of saturating.
    let peak = 0;
    for (let i = 0; i < field.length; i++) peak = Math.max(peak, field[i]);
    if (style.blendMode === 'additive' && peak > 1) for (let i = 0; i < field.length; i++) field[i] /= peak;
    const sample = gradientSampler(style.gradientSetting);
    const mapping = style.colorMapping && style.colorMapping.valueArray.length && style.colorMapping.colorArray.length ? style.colorMapping : null;
    const mapped = mapping ? mapping.valueArray.slice(0, Math.min(mapping.valueArray.length, mapping.colorArray.length)).map((value, i) => {
      const parsed = parseHexa(mapping.colorArray[i]); const c = new THREE.Color(parsed.rgb); return { value, rgba: [c.r, c.g, c.b, parsed.alpha] };
    }) : null;
    for (let i = 0; i < field.length; i++) {
      const intensity = Math.min(1, field[i]);
      let rgba = sample(intensity);
      if (mapped && intensity > 0) {
        const value = low + intensity * (high - low);
        const step = [...mapped].reverse().find(entry => value >= entry.value) || mapped[0];
        rgba = [step.rgba[0], step.rgba[1], step.rgba[2], Math.min(1, intensity * 1.5) * step.rgba[3]];
      }
      const alpha = intensity <= 0 ? 0 : rgba[3] * Math.min(1, intensity * 2.5);
      pixels.set([rgba[0] * 255, rgba[1] * 255, rgba[2] * 255, alpha * 255], i * 4);
    }
    const texture = new THREE.DataTexture(pixels, nx, nz, THREE.RGBAFormat);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    const geometry = new THREE.PlaneGeometry(width, depth);
    geometry.rotateX(-Math.PI / 2);
    const planeY = style.type === 'plane' ? sumY / features.length : Math.max(style.mappingHeightRange[0], Math.min(style.mappingHeightRange[1], minY));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 }));
    // Row 0 of the field is minZ while the rotated plane maps v=0 to +Z, so sample the texture with v flipped.
    texture.repeat.set(1, -1); texture.offset.set(0, 1);
    mesh.position.set(minX + width / 2, planeY + 0.03, minZ + depth / 2);
    this.object.add(mesh);
  }
}

/* --------------------------------------------------------------------------- Text3D */

const TEXT_FONT_PX = 96;
function drawText(style: EntityDataMap['Text3D']['text3DStyle']): { canvas: HTMLCanvasElement; aspect: number } {
  const chars = [...style.text];
  const family = style.type === 'classic' ? '"Songti SC", "SimSun", serif' : '"Microsoft YaHei", "PingFang SC", sans-serif';
  const weight = style.type === 'minimalist' ? 300 : style.type === 'industrial' || style.type === 'technology' ? 800 : 600;
  const font = `${weight} ${TEXT_FONT_PX}px ${family}`;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = font;
  const spacing = style.space * TEXT_FONT_PX;
  const pad = TEXT_FONT_PX * (0.2 + style.outline * 0.3);
  const glyphs = chars.map(char => probe.measureText(char).width);
  const width = style.portrait ? TEXT_FONT_PX * 1.1 + pad * 2 : glyphs.reduce((s, w) => s + w, 0) + spacing * Math.max(0, chars.length - 1) + pad * 2;
  const height = style.portrait ? chars.length * (TEXT_FONT_PX * 1.1 + spacing) + pad * 2 : TEXT_FONT_PX * 1.25 + pad * 2;
  const reflect = style.type === 'reflection';
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width); canvas.height = Math.ceil(height * (reflect ? 1.6 : 1));
  const ctx = canvas.getContext('2d')!;
  ctx.font = font; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.lineJoin = 'round';
  const parsed = parseHexa(style.color);
  const base = new THREE.Color(parsed.rgb);
  let fill: string | CanvasGradient = parsed.rgb;
  if (style.type === 'metal' || style.type === 'classic') {
    const gradient = ctx.createLinearGradient(0, pad, 0, height - pad);
    gradient.addColorStop(0, `#${base.clone().lerp(new THREE.Color('#ffffff'), 0.7).getHexString()}`);
    gradient.addColorStop(0.5, parsed.rgb);
    gradient.addColorStop(1, `#${base.clone().multiplyScalar(0.45).getHexString()}`);
    fill = gradient;
  }
  if (style.type === 'technology') { ctx.shadowColor = parsed.rgb; ctx.shadowBlur = TEXT_FONT_PX * 0.35; }
  const positions: Array<[string, number, number]> = [];
  if (style.portrait) chars.forEach((char, i) => positions.push([char, width / 2, pad + (i + 0.5) * (TEXT_FONT_PX * 1.1 + spacing)]));
  else { let x = pad; chars.forEach((char, i) => { positions.push([char, x + glyphs[i] / 2, height / 2]); x += glyphs[i] + spacing; }); }
  const stroke = style.outline > 0 || style.type === 'industrial';
  for (const [char, x, y] of positions) {
    if (stroke) {
      ctx.lineWidth = TEXT_FONT_PX * Math.max(0.06, style.outline * 0.25);
      ctx.strokeStyle = style.type === 'industrial' ? '#1b1f24' : '#ffffff';
      ctx.strokeText(char, x, y);
    }
    ctx.fillStyle = fill; ctx.fillText(char, x, y);
  }
  if (reflect) {
    ctx.save(); ctx.globalAlpha = 0.28; ctx.translate(0, height * 2); ctx.scale(1, -1);
    ctx.drawImage(canvas, 0, 0, canvas.width, height, 0, 0, canvas.width, height);
    ctx.restore();
    const fade = ctx.createLinearGradient(0, height, 0, canvas.height);
    fade.addColorStop(0, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = fade; ctx.fillRect(0, height, canvas.width, canvas.height - height);
  }
  return { canvas, aspect: canvas.width / canvas.height };
}
export class Text3DRenderer extends MeshCovering<'Text3D'> {
  private faceToCamera = false;
  update(data: EntityDataMap['Text3D']): void {
    this.reset();
    const { canvas, aspect } = drawText(data.text3DStyle);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    const height = canvas.height / (TEXT_FONT_PX * 1.25);
    const geometry = new THREE.PlaneGeometry(height * aspect, height);
    geometry.translate(0, height / 2, 0);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    this.object.add(mesh);
    this.object.position.set(...data.location);
    const r = data.rotator;
    this.object.rotation.set(THREE.MathUtils.degToRad(r.pitch), THREE.MathUtils.degToRad(r.yaw), THREE.MathUtils.degToRad(r.roll), 'XYZ');
    this.object.scale.set(...data.scale3d);
    this.faceToCamera = data.text3DStyle.faceToCamera;
  }
  frame(context: FrameContext): void {
    if (this.faceToCamera) this.object.quaternion.copy(context.camera.quaternion);
  }
}

/* ------------------------------------------------------------------------------ Poi */

const imageCache = new Map<string, Promise<HTMLImageElement>>();
function loadImage(url: string): Promise<HTMLImageElement> {
  let cached = imageCache.get(url);
  if (!cached) {
    cached = new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new TwinError('E_ASSET_LOAD_FAILED', `Image failed to load: ${url}`));
      image.src = url;
    });
    imageCache.set(url, cached);
    cached.catch(() => imageCache.delete(url));
  }
  return cached;
}
function wrapText(ctx: CanvasRenderingContext2D, text: string, width: number, wrap: boolean): string[] {
  if (!wrap) return [text];
  const lines: string[] = []; let line = '';
  for (const char of [...text]) {
    if (char === '\n') { lines.push(line); line = ''; continue; }
    if (ctx.measureText(line + char).width > width && line) { lines.push(line); line = char; } else line += char;
  }
  lines.push(line);
  return lines;
}
let probe: CanvasRenderingContext2D | null = null;
function probeContext(): CanvasRenderingContext2D { return (probe ||= document.createElement('canvas').getContext('2d')!); }
let scratch: HTMLCanvasElement | null = null;
/** One reusable CPU-backed canvas: bitmaps are uploaded to the POI atlas right after composing. */
function scratchCanvas(): HTMLCanvasElement {
  if (!scratch) {
    scratch = document.createElement('canvas');
    scratch.getContext('2d', { willReadFrequently: true });
  }
  return scratch;
}

/* Default (no custom image) POI look: industrial control-room palette. */
const POI_FONT = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const POI_ACCENT = { normal: '#19c3ff', active: '#ffb020' };
/** Axis-aligned polygon with chamfered corners [tl, tr, br, bl]; avoids ctx.roundRect (missing in older engines). */
function chamferPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: [number, number, number, number]): void {
  const k = c.map(value => Math.max(0, Math.min(value, w / 2, h / 2)));
  ctx.beginPath();
  ctx.moveTo(x + k[0], y); ctx.lineTo(x + w - k[1], y); ctx.lineTo(x + w, y + k[1]);
  ctx.lineTo(x + w, y + h - k[2]); ctx.lineTo(x + w - k[2], y + h); ctx.lineTo(x + k[3], y + h);
  ctx.lineTo(x, y + h - k[3]); ctx.lineTo(x, y + k[0]); ctx.closePath();
}
function drawIndustrialPanel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, active: boolean, preset?: keyof typeof POI_ICON_THEMES): void {
  const theme = preset ? POI_ICON_THEMES[preset] : undefined;
  const accent = theme ? (active ? theme.accentActive : theme.accent) : active ? POI_ACCENT.active : POI_ACCENT.normal;
  const cut = Math.min(8, h * 0.35);
  ctx.save();
  chamferPath(ctx, x + 0.75, y + 0.75, w - 1.5, h - 1.5, [0, cut, 0, cut * 0.5]);
  const body = ctx.createLinearGradient(0, y, 0, y + h);
  body.addColorStop(0, 'rgba(38,46,56,0.94)'); body.addColorStop(0.5, 'rgba(20,26,33,0.92)'); body.addColorStop(1, 'rgba(12,16,21,0.94)');
  ctx.fillStyle = body; ctx.fill();
  ctx.clip();
  // Brushed-metal grain.
  ctx.globalAlpha = 0.05; ctx.fillStyle = '#ffffff';
  for (let gy = y + 2; gy < y + h; gy += 3) ctx.fillRect(x, gy, w, 1);
  ctx.globalAlpha = 1;
  // Top bevel highlight and accent bar.
  ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fillRect(x, y + 0.75, w, 1);
  ctx.fillStyle = accent; ctx.fillRect(x + 0.75, y + 0.75, 3, h - 1.5);
  ctx.globalAlpha = 0.35; ctx.fillRect(x + 4, y + 0.75, 1, h - 1.5); ctx.globalAlpha = 1;
  ctx.restore();
  ctx.save();
  chamferPath(ctx, x + 0.75, y + 0.75, w - 1.5, h - 1.5, [0, cut, 0, cut * 0.5]);
  ctx.lineWidth = 1; ctx.strokeStyle = active ? accent : 'rgba(140,160,180,0.55)'; ctx.stroke();
  // Corner registration ticks.
  ctx.strokeStyle = accent; ctx.lineWidth = 1.5;
  const tick = Math.min(6, w * 0.15);
  ctx.beginPath();
  ctx.moveTo(x + w - cut - tick, y + 0.75); ctx.lineTo(x + w - cut, y + 0.75); ctx.lineTo(x + w - 0.75, y + cut);
  ctx.moveTo(x + w - 0.75, y + h - tick); ctx.lineTo(x + w - 0.75, y + h - 0.75); ctx.lineTo(x + w - tick, y + h - 0.75);
  ctx.stroke();
  ctx.restore();
}
function drawIndustrialMarker(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, active: boolean): void {
  const accent = active ? POI_ACCENT.active : POI_ACCENT.normal;
  const cx = x + w / 2;
  const r = Math.max(2, Math.min(w / 2 - 1.5, h * 0.36));
  const cy = y + r + 1.5;
  const hex = (radius: number) => {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = Math.PI / 6 + i * Math.PI / 3;
      const px = cx + Math.cos(angle) * radius; const py = cy + Math.sin(angle) * radius;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
  };
  ctx.save();
  // Ground contact shadow + anchor stem.
  const base = y + h - 1.5;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(cx, base, r * 0.55, Math.max(1, r * 0.16), 0, 0, Math.PI * 2); ctx.fill();
  const stem = ctx.createLinearGradient(0, cy + r, 0, base);
  stem.addColorStop(0, accent); stem.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.strokeStyle = stem; ctx.lineWidth = Math.max(1.5, w * 0.07);
  ctx.beginPath(); ctx.moveTo(cx, cy + r * 0.8); ctx.lineTo(cx, base); ctx.stroke();
  ctx.fillStyle = accent;
  ctx.beginPath(); ctx.arc(cx, base, Math.max(1.5, w * 0.06), 0, Math.PI * 2); ctx.fill();
  // Hex body: gunmetal with bevel.
  hex(r);
  const body = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  body.addColorStop(0, '#3a4552'); body.addColorStop(0.55, '#1b222b'); body.addColorStop(1, '#0e1318');
  ctx.fillStyle = body; ctx.fill();
  ctx.lineWidth = Math.max(1.5, r * 0.14); ctx.strokeStyle = accent; ctx.stroke();
  hex(r * 0.78); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.stroke();
  // Glowing core.
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.42);
  core.addColorStop(0, '#ffffff'); core.addColorStop(0.35, accent); core.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = core;
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.42, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

export class PoiRenderer implements CoveringRenderer<'Poi'>, PoiItem {
  /** Undrawn proxy for picking, bounds and state; the shared PoiLayer draws the bitmap. */
  readonly object = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, sizeAttenuation: false }));
  private slots: { normal: PoiSlot | null; active: PoiSlot | null } = { normal: null, active: null };
  private source: { data: EntityDataMap['Poi']; normal: HTMLImageElement | null; active: HTMLImageElement | null; labelBg: HTMLImageElement | null } | null = null;
  private pixelHeight = 1; private aspect = 1; private hideDistance = Infinity; private scaleMode: '2D' | '3D' = '2D';
  private baseOrder = 10; private interaction = { clickTop: false, hoverTop: false }; private active = false;
  private revision = 0;
  constructor(private readonly layer: PoiLayer) {
    this.object.layers.set(PROXY_LAYER);
    this.object.matrixAutoUpdate = false;
    layer.add(this);
  }
  private slot(): PoiSlot | null { return this.active && this.slots.active ? this.slots.active : this.slots.normal; }
  fill(out: Float64Array, o: number): void {
    const slot = this.slot();
    const p = this.object.position;
    out[o + R.x] = p.x; out[o + R.y] = p.y; out[o + R.z] = p.z;
    out[o + R.pixelHeight] = this.pixelHeight; out[o + R.aspect] = this.aspect;
    out[o + R.cx] = this.object.center.x; out[o + R.cy] = this.object.center.y;
    out[o + R.hide] = this.hideDistance; out[o + R.order] = this.object.renderOrder;
    out[o + R.atten] = this.scaleMode === '3D' ? 1 : 0;
    out[o + R.shown] = slot && this.object.userData.entityVisible !== false ? 1 : 0;
    out[o + R.slotX] = slot?.x ?? 0; out[o + R.slotY] = slot?.y ?? 0; out[o + R.slotW] = slot?.w ?? 0; out[o + R.slotH] = slot?.h ?? 0;
    out[o + R.layer] = slot?.layer ?? 0; out[o + R.base] = slot?.base ?? 0;
  }
  sync(): void { this.layer.sync(this); }
  async update(data: EntityDataMap['Poi']): Promise<void> {
    const revision = ++this.revision;
    const style = data.poiStyle;
    const [normalMarker, activeMarker, labelBg] = await Promise.all([
      style.markerNormalUrl ? loadImage(style.markerNormalUrl) : style.preset ? loadImage(poiIconUrl(style.preset, false)) : null,
      style.markerActivateUrl ? loadImage(style.markerActivateUrl) : style.preset && !style.markerNormalUrl ? loadImage(poiIconUrl(style.preset, true)) : null,
      style.labelBgImageUrl ? loadImage(style.labelBgImageUrl) : null,
    ]);
    if (revision !== this.revision) return;
    this.layer.free(this.slots.normal); this.layer.free(this.slots.active);
    this.slots = { normal: null, active: null };
    const normal = this.bake(data, normalMarker, labelBg, false);
    this.slots.normal = normal.slot;
    this.source = { data, normal: normalMarker, active: activeMarker, labelBg };
    // The hover bitmap is composed on first activation.
    if (this.active) this.ensureActive();
    this.object.center.set(normal.center[0], normal.center[1]);
    this.pixelHeight = normal.height; this.aspect = normal.width / normal.height;
    this.object.position.set(...data.location);
    this.hideDistance = data.visible2D.camera.hideType === 'none' ? Infinity : data.visible2D.camera.hideDistance ?? Infinity;
    this.scaleMode = data.visible2D.camera.scaleMode;
    this.object.material.sizeAttenuation = this.scaleMode === '3D';
    this.interaction = data.visible2D.interaction;
    this.baseOrder = 10 + data.visible2D.entity.overlapOrder + (style.labelTop ? 1 : 0);
    this.object.renderOrder = this.baseOrder;
    this.object.material.depthTest = false;
    this.sync();
  }
  rebake(): void {
    if (!this.source) return;
    const hadActive = this.slots.active !== null;
    this.layer.free(this.slots.normal); this.layer.free(this.slots.active);
    this.slots = { normal: null, active: null };
    const source = this.source;
    this.slots.normal = this.bake(source.data, source.normal, source.labelBg, false).slot;
    if (hadActive) this.ensureActive();
    this.sync();
  }
  private ensureActive(): void {
    if (this.slots.active || !this.source) return;
    const source = this.source;
    this.slots.active = this.bake(source.data, source.active || source.normal, source.labelBg, true).slot;
  }
  /** Same 2x supersampling as the original per-sprite CanvasTexture. */
  private bitmapScale(): number { return 2; }
  private bake(data: EntityDataMap['Poi'], marker: HTMLImageElement | null, labelBg: HTMLImageElement | null, active: boolean) {
    const attenuated = data.visible2D.camera.scaleMode === '3D';
    // Only when the atlas is full, fall back to 1x instead of failing.
    for (let scale = this.bitmapScale(); ; scale = 1) {
      const bitmap = this.compose(data, marker, labelBg, active, scale);
      const slot = this.layer.upload(bitmap.canvas, this.layer.baseLevel(attenuated, scale));
      if (slot) return { ...bitmap, slot };
      if (scale <= 1) throw new TwinError('E_QUEUE_LIMIT', 'POI bitmap atlas is full');
    }
  }
  private compose(data: EntityDataMap['Poi'], marker: HTMLImageElement | null, labelBg: HTMLImageElement | null, active: boolean, bitmapScale: number) {
    const style = data.poiStyle;
    const [mw, mh] = style.markerSize;
    const [text, color, sizeValue] = style.labelContent;
    const fontSize = Number(sizeValue);
    const probe = probeContext();
    probe.font = `${fontSize}px ${POI_FONT}`;
    const lines = style.labelVisible && text ? wrapText(probe, text, style.textBoxWidth, style.labelContentAutoWrap) : [];
    const textWidth = lines.length ? Math.min(style.labelContentAutoWrap ? style.textBoxWidth : Infinity, Math.max(...lines.map(line => probe.measureText(line).width))) : 0;
    const lineHeight = fontSize * 1.35;
    const [ox, oy] = style.labelBgOffset;
    const [cx, cy] = style.labelContentOffset;
    const lw = lines.length ? (style.labelBgSize[0] || Math.ceil(textWidth + cx * 2)) : 0;
    const lh = lines.length ? (style.labelBgSize[1] || Math.ceil(lines.length * lineHeight + cy * 2)) : 0;
    // Layout in CSS px with the anchor at (0,0), +y up (wdpapi offsets: x>0 right, y>0 up).
    const rects = [{ x: -mw / 2, y: 0, w: style.markerVisible ? mw : 0, h: style.markerVisible ? mh : 0 }, { x: ox, y: oy, w: lw, h: lh }];
    const minX = Math.min(...rects.map(r => r.x)); const maxX = Math.max(...rects.map(r => r.x + r.w));
    const minY = Math.min(...rects.map(r => r.y)); const maxY = Math.max(...rects.map(r => r.y + r.h));
    const width = Math.max(1, maxX - minX); const height = Math.max(1, maxY - minY);
    // Only bitmaps larger than an atlas page are drawn smaller.
    const scale = Math.min(bitmapScale, PoiLayer.maxBitmapSize / Math.ceil(width), PoiLayer.maxBitmapSize / Math.ceil(height));
    const canvas = scratchCanvas();
    canvas.width = Math.max(1, Math.ceil(width * scale)); canvas.height = Math.max(1, Math.ceil(height * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const toCanvas = (x: number, y: number, h: number) => [x - minX, maxY - (y + h)] as const;
    const drawMarker = () => {
      if (!style.markerVisible) return;
      const [x, y] = toCanvas(-mw / 2, 0, mh);
      if (marker) ctx.drawImage(marker, x, y, mw, mh);
      else drawIndustrialMarker(ctx, x, y, mw, mh, active);
    };
    const drawLabel = () => {
      if (!lines.length) return;
      const [x, y] = toCanvas(ox, oy, lh);
      if (labelBg) ctx.drawImage(labelBg, x, y, lw, lh);
      else drawIndustrialPanel(ctx, x, y, lw, lh, active, style.preset);
      const parsed = parseHexa(color);
      ctx.fillStyle = parsed.rgb; ctx.globalAlpha = parsed.alpha;
      ctx.font = probe.font; ctx.textBaseline = 'alphabetic';
      if (!labelBg) { ctx.shadowColor = 'rgba(0,0,0,0.65)'; ctx.shadowBlur = 2; ctx.shadowOffsetY = 1; }
      const align = style.labelContentJustification;
      ctx.textAlign = align === 'Left' ? 'left' : align === 'Center' ? 'center' : 'right';
      const tx = align === 'Left' ? x + cx : align === 'Center' ? x + lw / 2 : x + lw - cx;
      // The text block is always centred vertically in the label (automatic or fixed height); each line is
      // centred on its visible glyph bounds, so CJK and Latin text both look optically centred.
      const top = y + (lh - lines.length * lineHeight) / 2;
      lines.forEach((line, i) => {
        const m = probe.measureText(line);
        const ascent = m.actualBoundingBoxAscent || fontSize * 0.8;
        const descent = m.actualBoundingBoxDescent || fontSize * 0.2;
        ctx.fillText(line, tx, top + (i + 0.5) * lineHeight + (ascent - descent) / 2, Math.max(1, lw - cx * 2));
      });
      ctx.globalAlpha = 1; ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    };
    if (style.labelTop) { drawMarker(); drawLabel(); } else { drawLabel(); drawMarker(); }
    return { canvas, width, height, center: [(0 - minX) / width, (0 - minY) / height] as [number, number] };
  }
  setActive(active: boolean): void {
    this.active = active;
    if (active) this.ensureActive();
    const top = active && (this.interaction.hoverTop || this.interaction.clickTop);
    this.object.renderOrder = top ? 1000 : this.baseOrder;
    this.sync();
  }
  // No per-frame work: visibility, size (2D: constant pixel size; 3D: pixel size at 20 m, attenuating with distance
  // like the wdpapi 3D scale mode) and culling are evaluated by the PoiLayer from the render record.
  /** Only valid for sprites returned by PoiLayer.candidates (their proxy is prepared there). */
  pickables(): THREE.Object3D[] { return this.object.visible ? [this.object] : []; }
  bounds(): THREE.Box3 { return new THREE.Box3().setFromCenterAndSize(this.object.position, new THREE.Vector3(2, 2, 2)); }
  dispose(): void {
    this.revision++;
    this.layer.free(this.slots.normal); this.layer.free(this.slots.active);
    this.slots = { normal: null, active: null };
    this.source = null;
    this.layer.remove(this);
    this.object.material.dispose();
    this.object.removeFromParent();
  }
}

/* --------------------------------------------------------------------------- Window */

export class WindowRenderer implements CoveringRenderer<'Window'> {
  readonly object = new THREE.Object3D();
  readonly element: HTMLDivElement;
  private frameElement: HTMLIFrameElement;
  private data: EntityDataMap['Window'] | null = null;
  constructor(layer: HTMLElement) {
    this.element = document.createElement('div');
    this.element.className = 'twin-window';
    this.element.style.cssText = 'position:absolute;left:0;top:0;pointer-events:auto;will-change:transform';
    this.frameElement = document.createElement('iframe');
    this.frameElement.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
    this.frameElement.setAttribute('referrerpolicy', 'no-referrer');
    this.frameElement.style.cssText = 'display:block;border:0;background:transparent';
    this.frameElement.setAttribute('allowtransparency', 'true');
    this.element.append(this.frameElement);
    layer.append(this.element);
  }
  update(data: EntityDataMap['Window']): void {
    const previous = this.data;
    this.data = data;
    const style = data.windowStyle;
    if (!previous || previous.windowStyle.url !== style.url) this.frameElement.src = style.url || 'about:blank';
    this.frameElement.style.width = `${style.size[0]}px`;
    this.frameElement.style.height = `${style.size[1]}px`;
    this.element.dataset.eid = data.eid;
    this.element.style.zIndex = String(data.visible2D.entity.overlapOrder);
    this.object.position.set(...data.location);
  }
  frame(context: FrameContext): void {
    const data = this.data;
    if (!data) return;
    const camera = context.camera;
    const distance = camera.position.distanceTo(this.object.position);
    const hide = data.visible2D.camera.hideType !== 'none' && distance > (data.visible2D.camera.hideDistance ?? Infinity);
    const projected = this.object.position.clone().project(camera);
    const inView = projected.z >= -1 && projected.z <= 1 && Math.abs(projected.x) <= 1.2 && Math.abs(projected.y) <= 1.2;
    const visible = this.object.userData.entityVisible !== false && !hide && inView;
    this.element.style.display = visible ? '' : 'none';
    if (!visible) return;
    const x = (projected.x + 1) * context.viewport.width / 2 + data.windowStyle.offset[0];
    const y = (1 - projected.y) * context.viewport.height / 2 - data.windowStyle.offset[1];
    const scale = data.visible2D.camera.scaleMode === '3D' ? Math.min(2, Math.max(0.2, 20 / Math.max(distance, 0.01))) : 1;
    this.element.style.transformOrigin = '50% 100%';
    this.element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%) scale(${scale})`;
  }
  pickables(): THREE.Object3D[] { return []; }
  bounds(): THREE.Box3 { return new THREE.Box3().setFromCenterAndSize(this.object.position, new THREE.Vector3(2, 2, 2)); }
  dispose(): void { this.frameElement.src = 'about:blank'; this.element.remove(); this.object.removeFromParent(); }
}

/* ----------------------------------------------------------------------------- Fire */

const FIRE_VERTEX = /* glsl */`
attribute vec4 aSeed;            // x: phase 0..1, y: angle, z: radial 0..1, w: size jitter
uniform float uTime; uniform float uLife; uniform float uHeight; uniform float uRadius; uniform float uSize;
uniform vec2 uWind; uniform float uRise; uniform int uKind; uniform float uPixel;
varying float vAge; varying float vSeed;
void main() {
  float age = fract(aSeed.x + uTime / uLife);
  vAge = age; vSeed = aSeed.w;
  float r = uRadius * sqrt(aSeed.z);
  vec3 p;
  if (uKind == 0) {
    // Flame: tongues converge toward the axis as they rise, with turbulent sway.
    float shrink = 1.0 - age * 0.85;
    float sway = sin(uTime * 7.0 + aSeed.y * 5.0 + age * 9.0) * 0.12 * uHeight * age;
    p = vec3(cos(aSeed.y) * r * shrink + sway, age * uHeight * (0.7 + 0.3 * aSeed.w), sin(aSeed.y) * r * shrink + cos(uTime * 6.0 + aSeed.y * 3.0) * 0.08 * uHeight * age);
  } else if (uKind == 1) {
    // Embers: fast sparks climbing and drifting with the wind.
    p = vec3(cos(aSeed.y) * r * 0.6, age * uHeight * 2.2, sin(aSeed.y) * r * 0.6);
    p.x += sin(uTime * 3.0 + aSeed.y * 11.0) * 0.4 * age;
  } else {
    // Smoke: billows widening with height.
    float spread = 1.0 + age * 1.6;
    p = vec3(cos(aSeed.y) * r * 0.5 * spread, uHeight * 0.6 + age * uRise, sin(aSeed.y) * r * 0.5 * spread);
    p.x += sin(uTime * 0.7 + aSeed.y * 4.0) * age * uRadius;
  }
  p.xz += uWind * age * age * (uKind == 2 ? uRise * 0.12 : uHeight * 0.25);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float grow = uKind == 0 ? (1.0 - age * 0.75) : uKind == 1 ? 0.18 : (0.5 + age * 1.3);
  // Cap sprite size in pixels: close-up views would otherwise fill the screen and explode overdraw.
  gl_PointSize = min(uSize * grow * (0.6 + 0.8 * aSeed.w) * uPixel / max(-mv.z, 0.5), uKind == 2 ? 140.0 : 90.0);
  gl_Position = projectionMatrix * mv;
}`;
const FIRE_FRAGMENT = /* glsl */`
uniform vec3 uColor; uniform vec3 uCore; uniform float uOpacity; uniform int uKind;
varying float vAge; varying float vSeed;
void main() {
  vec2 q = gl_PointCoord - 0.5; float d = length(q) * 2.0;
  if (d > 1.0) discard;
  float soft = 1.0 - smoothstep(0.2, 1.0, d);
  vec3 c; float a;
  if (uKind == 0) {
    float heat = 1.0 - vAge;
    c = mix(uColor * 0.6, mix(uColor, uCore, heat * heat), smoothstep(0.0, 0.5, heat));
    c = mix(c, vec3(0.25, 0.04, 0.0), smoothstep(0.75, 1.0, vAge));
    a = soft * smoothstep(0.0, 0.08, vAge) * (1.0 - smoothstep(0.55, 1.0, vAge));
  } else if (uKind == 1) {
    c = mix(uCore, uColor, vAge); a = (1.0 - smoothstep(0.3, 1.0, d)) * (1.0 - vAge) * step(0.55, vSeed);
  } else {
    c = uColor * (0.8 + 0.3 * vSeed);
    a = soft * soft * 0.35 * smoothstep(0.0, 0.2, vAge) * (1.0 - smoothstep(0.45, 1.0, vAge));
  }
  gl_FragColor = vec4(c, a * uOpacity);
}`;
const FIRE_HEIGHT = { small: 1, medium: 2.5, large: 5 } as const;
export class FireRenderer implements CoveringRenderer<'Fire'> {
  readonly object = new THREE.Group();
  private materials: THREE.ShaderMaterial[] = [];
  private light: THREE.PointLight | null = null;
  private glow: THREE.Mesh | null = null;
  private lightBase = 0;
  private speed = 1;
  private systems(count: number, kind: 0 | 1 | 2, params: { life: number; height: number; radius: number; size: number; rise: number; wind: [number, number]; color: string; core: string; additive: boolean; opacity: number }): THREE.Points {
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) { seeds[i * 4] = Math.random(); seeds[i * 4 + 1] = Math.random() * Math.PI * 2; seeds[i * 4 + 2] = Math.random(); seeds[i * 4 + 3] = Math.random(); }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 4));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, params.height + params.rise / 2, 0), params.height + params.rise + params.radius * 4);
    const color = parseHexa(params.color); const core = parseHexa(params.core);
    const material = new THREE.ShaderMaterial({
      vertexShader: FIRE_VERTEX, fragmentShader: FIRE_FRAGMENT, transparent: true, depthWrite: false,
      blending: params.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 }, uLife: { value: params.life }, uHeight: { value: params.height }, uRadius: { value: params.radius }, uSize: { value: params.size },
        uWind: { value: new THREE.Vector2(...params.wind) }, uRise: { value: params.rise }, uKind: { value: kind }, uPixel: { value: 600 },
        uColor: { value: new THREE.Color(color.rgb) }, uCore: { value: new THREE.Color(core.rgb) }, uOpacity: { value: color.alpha * params.opacity },
      },
    });
    this.materials.push(material);
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = true;
    points.renderOrder = kind === 2 ? 3 : 4;
    return points;
  }
  update(data: EntityDataMap['Fire']): void {
    this.reset();
    const s = data.fireStyle;
    const height = FIRE_HEIGHT[s.intensity] * s.scale;
    const radius = s.radius * s.scale;
    const rise = s.smokeHeight ?? height * 6;
    const wind: [number, number] = [s.wind[0], s.wind[1]];
    this.speed = s.speed;
    const density = s.intensity === 'large' ? 1.3 : s.intensity === 'small' ? 0.6 : 1;
    const flameSize = height * 0.55;
    if (s.smoke) this.object.add(this.systems(Math.round(48 * density), 2, { life: 6, height, radius, size: height * 1.1, rise, wind, color: s.smokeColor, core: s.smokeColor, additive: false, opacity: 1 }));
    this.object.add(this.systems(Math.round(180 * density), 0, { life: 0.9, height, radius, size: flameSize, rise, wind, color: s.flameColor, core: s.coreColor, additive: true, opacity: 0.9 }));
    this.object.add(this.systems(Math.round(40 * density), 1, { life: 1.6, height, radius, size: flameSize * 0.6, rise, wind, color: s.flameColor, core: s.coreColor, additive: true, opacity: 1 }));
    if (s.glow) {
      const glow = new THREE.Mesh(new THREE.CircleGeometry(radius * 1.8, 32), new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        uniforms: { uColor: { value: new THREE.Color(parseHexa(s.flameColor).rgb) }, uTime: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform vec3 uColor; uniform float uTime; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; float f = 0.8 + 0.2 * sin(uTime * 13.0) * sin(uTime * 7.3); gl_FragColor = vec4(uColor, pow(1.0 - clamp(d, 0.0, 1.0), 2.6) * 0.5 * f); }',
      }));
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = 0.04;
      this.materials.push(glow.material as THREE.ShaderMaterial);
      this.glow = glow;
      this.object.add(glow);
    }
    if (s.light) {
      this.lightBase = 6 * height;
      this.light = new THREE.PointLight(new THREE.Color(parseHexa(s.flameColor).rgb), this.lightBase, height * 8, 1.6);
      this.light.position.set(0, height * 0.5, 0);
      this.object.add(this.light);
    }
    this.object.position.set(...data.location);
  }
  frame(context: FrameContext): void {
    const t = context.seconds * this.speed;
    // Point size in pixels at 1 m distance: viewport height / (2 tan(fov/2)).
    const pixel = context.viewport.height / (2 * Math.tan(THREE.MathUtils.degToRad(context.camera.fov) / 2));
    for (const material of this.materials) {
      if (material.uniforms.uTime) material.uniforms.uTime.value = t;
      if (material.uniforms.uPixel) material.uniforms.uPixel.value = pixel;
    }
    if (this.light) this.light.intensity = this.lightBase * (0.75 + 0.15 * Math.sin(t * 17) + 0.1 * Math.sin(t * 7.7));
  }
  pickables(): THREE.Object3D[] { return this.glow ? [this.glow] : []; }
  bounds(): THREE.Box3 { return new THREE.Box3().setFromObject(this.object); }
  private reset(): void {
    for (const child of [...this.object.children]) disposeObject(child);
    this.materials = []; this.light = null; this.glow = null;
  }
  dispose(): void { this.reset(); this.object.removeFromParent(); }
}

export function createRenderer(type: CoveringType, layer: HTMLElement, pois: PoiLayer): CoveringRenderer {
  switch (type) {
    case 'Poi': return new PoiRenderer(pois);
    case 'Window': return new WindowRenderer(layer);
    case 'Range': return new RangeRenderer();
    case 'Path': return new PathRenderer();
    case 'Parabola': return new ParabolaRenderer();
    case 'Text3D': return new Text3DRenderer();
    case 'HeatMap': return new HeatMapRenderer();
    case 'HighlightArea': return new HighlightAreaRenderer();
    case 'Vtk': return new VtkRenderer(layer);
    case 'Fire': return new FireRenderer();
  }
}
export type { Vec3 };

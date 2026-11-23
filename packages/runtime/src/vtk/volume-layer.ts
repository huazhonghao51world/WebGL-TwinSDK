import * as THREE from 'three';
import type { EntityDataMap } from '../entity/schema.js';
import { parseHexa } from '../entity/schema.js';
import type { VtkVolume } from './volume.js';

type VolumeStyle = EntityDataMap['Vtk']['vtkVolume'];

const POINT_VERTEX = /* glsl */`
attribute float aValue;
uniform float uSize;
varying float vValue;
void main() {
  vValue = aValue;
  gl_PointSize = uSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const POINT_FRAGMENT = /* glsl */`
uniform sampler2D uMap; uniform float uMin; uniform float uMax; uniform float uOpacity; uniform vec4 uNan;
varying float vValue;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  if (dot(d, d) > 0.25) discard;
  vec4 c = vValue != vValue ? uNan : texture2D(uMap, vec2(clamp((vValue - uMin) / max(uMax - uMin, 1e-30), 0.0, 1.0), 0.5));
  gl_FragColor = vec4(c.rgb, c.a * uOpacity);
}`;
const LINE_VERTEX = /* glsl */`
attribute float aValue; attribute float aFade;
varying float vValue; varying float vFade;
void main() { vValue = aValue; vFade = aFade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const LINE_FRAGMENT = /* glsl */`
uniform sampler2D uMap; uniform float uMax; uniform float uOpacity; uniform vec3 uColor; uniform float uFixed;
varying float vValue; varying float vFade;
void main() {
  vec3 c = uFixed > 0.5 ? uColor : texture2D(uMap, vec2(clamp(vValue / max(uMax, 1e-30), 0.0, 1.0), 0.5)).rgb;
  gl_FragColor = vec4(c, uOpacity * vFade);
}`;

/** Seconds for the fastest flow to cross the largest domain extent at speed multiplier 1. */
const CROSSING_SECONDS = 10;

/**
 * Point cloud of a voxelized volume plus particles advected through its velocity grid (CPU, trilinear sampling),
 * drawn as fading streaks. Lives in the Vtk data space (inside the renderer's placement group).
 */
export class VolumeLayer {
  readonly object = new THREE.Group();
  private volume: VtkVolume | null = null;
  private style: VolumeStyle | null = null;
  private points: THREE.Points | null = null;
  private lines: THREE.LineSegments | null = null;
  private readonly pointMaterial = new THREE.ShaderMaterial({
    vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT, transparent: true, depthWrite: false,
    uniforms: { uMap: { value: null as THREE.Texture | null }, uMin: { value: 0 }, uMax: { value: 1 }, uOpacity: { value: 0.35 }, uSize: { value: 2 }, uNan: { value: new THREE.Vector4(0.5, 0.5, 0.5, 1) } },
  });
  private readonly lineMaterial = new THREE.ShaderMaterial({
    vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT, transparent: true, depthWrite: false,
    uniforms: { uMap: { value: null as THREE.Texture | null }, uMax: { value: 1 }, uOpacity: { value: 0.9 }, uColor: { value: new THREE.Color(1, 1, 1) }, uFixed: { value: 0 } },
  });
  // Particle state.
  private px = new Float32Array(0); private py = new Float32Array(0); private pz = new Float32Array(0);
  private age = new Float32Array(0); private life = new Float32Array(0);
  private last = 0;
  private speedScale = 1;
  private readonly v = new Float32Array(3);

  private mirror: THREE.Matrix4 | null = null;
  private readonly twins = new Map<THREE.Object3D, THREE.Object3D>();

  get data(): VtkVolume | null { return this.volume; }
  /** Data-space mirror (symmetry plane) applied to a shared-geometry copy of the points and particles. */
  setMirror(matrix: THREE.Matrix4 | null): void {
    this.mirror = matrix;
    for (const object of [this.points, this.lines]) if (object) { this.detach(object); this.attach(object); }
  }
  private attach(object: THREE.Object3D): void {
    if (!object.parent) this.object.add(object);
    if (!this.mirror) return;
    const twin = object instanceof THREE.Points ? new THREE.Points(object.geometry, object.material) : new THREE.LineSegments((object as THREE.LineSegments).geometry, (object as THREE.LineSegments).material);
    twin.raycast = () => {}; twin.frustumCulled = object.frustumCulled;
    twin.matrixAutoUpdate = false; twin.matrix.copy(this.mirror);
    twin.visible = object.visible;
    this.object.add(twin); this.twins.set(object, twin);
  }
  private detach(object: THREE.Object3D): void { this.twins.get(object)?.removeFromParent(); this.twins.delete(object); }

  setVolume(volume: VtkVolume): void {
    this.clear();
    this.volume = volume;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(volume.positions, 3));
    geometry.setAttribute('aValue', new THREE.BufferAttribute(new Float32Array(volume.count), 1));
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    this.points = new THREE.Points(geometry, this.pointMaterial);
    this.points.raycast = () => {};
    this.attach(this.points);
    const extent = Math.max(...[0, 1, 2].map(c => volume.bounds.max[c] - volume.bounds.min[c]), 1e-9);
    this.speedScale = volume.velocity && volume.velocity.maxSpeed > 0 ? extent / (volume.velocity.maxSpeed * CROSSING_SECONDS) : 0;
    this.last = 0;
  }

  /** Applies style; `field` / `range` / `colorMap` come from vtkStyle so points and surface share one legend. */
  setStyle(style: VolumeStyle, field: string | null, range: [number, number], map: THREE.Texture, nan: THREE.Vector4): void {
    this.style = style;
    const volume = this.volume;
    if (!volume) return;
    const showPoints = style.mode !== 'particles';
    const showParticles = style.mode !== 'points' && volume.velocity !== null;
    // Point colours.
    const values = (this.points!.geometry.getAttribute('aValue') as THREE.BufferAttribute);
    const array = values.array as Float32Array;
    const source = field ? volume.fields.find(f => f.name === field) : undefined;
    if (!source) array.fill(NaN);
    else if (source.components === 1) array.set(source.data);
    else for (let i = 0; i < volume.count; i++) { let s = 0; for (let c = 0; c < source.components; c++) s += source.data[i * source.components + c] ** 2; array[i] = Math.sqrt(s); }
    values.needsUpdate = true;
    const pu = this.pointMaterial.uniforms;
    pu.uMap.value = map; pu.uMin.value = range[0]; pu.uMax.value = range[1] > range[0] ? range[1] : range[0] + 1e-30;
    pu.uOpacity.value = style.pointOpacity; pu.uSize.value = style.pointSize * (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    (pu.uNan.value as THREE.Vector4).copy(nan);
    this.points!.visible = showPoints;
    const twin = this.twins.get(this.points!); if (twin) twin.visible = showPoints;
    // Particles.
    const lu = this.lineMaterial.uniforms;
    lu.uMap.value = map; lu.uMax.value = volume.velocity?.maxSpeed || 1; lu.uOpacity.value = style.particles.opacity;
    if (style.particles.color === 'speed') lu.uFixed.value = 0;
    else { const hexa = parseHexa(style.particles.color); (lu.uColor.value as THREE.Color).set(hexa.rgb); lu.uFixed.value = 1; lu.uOpacity.value = style.particles.opacity * hexa.alpha; }
    if (!showParticles) { this.dropParticles(); return; }
    if (this.px.length !== style.particles.count) this.seedParticles(style.particles.count);
  }

  /** Field range over the point cloud (magnitude for vectors). */
  fieldRange(field: string | null): [number, number] | null {
    return (field && this.volume?.fields.find(f => f.name === field)?.range) || null;
  }

  private seedParticles(count: number): void {
    this.dropParticles();
    this.px = new Float32Array(count); this.py = new Float32Array(count); this.pz = new Float32Array(count);
    this.age = new Float32Array(count); this.life = new Float32Array(count);
    for (let i = 0; i < count; i++) { this.respawn(i); this.age[i] = Math.random() * this.life[i]; }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aValue', new THREE.BufferAttribute(new Float32Array(count * 2), 1).setUsage(THREE.DynamicDrawUsage));
    const fade = new Float32Array(count * 2); for (let i = 0; i < count; i++) fade[i * 2] = 1;
    geometry.setAttribute('aFade', new THREE.BufferAttribute(fade, 1));
    const v = this.volume!;
    geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3((v.bounds.min[0] + v.bounds.max[0]) / 2, (v.bounds.min[1] + v.bounds.max[1]) / 2, (v.bounds.min[2] + v.bounds.max[2]) / 2),
      Math.hypot(v.bounds.max[0] - v.bounds.min[0], v.bounds.max[1] - v.bounds.min[1], v.bounds.max[2] - v.bounds.min[2]) / 2,
    );
    this.lines = new THREE.LineSegments(geometry, this.lineMaterial);
    this.lines.raycast = () => {};
    this.lines.frustumCulled = false;
    this.attach(this.lines);
    this.write(0);
  }
  private dropParticles(): void {
    if (this.lines) { this.detach(this.lines); this.lines.geometry.dispose(); this.lines.removeFromParent(); this.lines = null; }
    this.px = new Float32Array(0); this.py = this.px; this.pz = this.px;
  }
  private respawn(i: number): void {
    const v = this.volume!; const k = Math.floor(Math.random() * v.count); const h = v.grid.cell;
    this.px[i] = v.positions[k * 3] + (Math.random() - 0.5) * h;
    this.py[i] = v.positions[k * 3 + 1] + (Math.random() - 0.5) * h;
    this.pz[i] = v.positions[k * 3 + 2] + (Math.random() - 0.5) * h;
    this.age[i] = 0; this.life[i] = 2 + Math.random() * 4;
  }
  /** Trilinear velocity at a data-space point; returns false outside the grid. */
  private sample(x: number, y: number, z: number): boolean {
    const { dims, min, cell } = this.volume!.grid; const data = this.volume!.velocity!.data;
    const gx = (x - min[0]) / cell - 0.5, gy = (y - min[1]) / cell - 0.5, gz = (z - min[2]) / cell - 0.5;
    if (gx < -0.5 || gy < -0.5 || gz < -0.5 || gx > dims[0] - 0.5 || gy > dims[1] - 0.5 || gz > dims[2] - 0.5) return false;
    const x0 = Math.max(0, Math.min(dims[0] - 1, Math.floor(gx))), y0 = Math.max(0, Math.min(dims[1] - 1, Math.floor(gy))), z0 = Math.max(0, Math.min(dims[2] - 1, Math.floor(gz)));
    const x1 = Math.min(dims[0] - 1, x0 + 1), y1 = Math.min(dims[1] - 1, y0 + 1), z1 = Math.min(dims[2] - 1, z0 + 1);
    const fx = Math.max(0, Math.min(1, gx - x0)), fy = Math.max(0, Math.min(1, gy - y0)), fz = Math.max(0, Math.min(1, gz - z0));
    const v = this.v; v[0] = v[1] = v[2] = 0;
    for (let c = 0; c < 8; c++) {
      const ix = c & 1 ? x1 : x0, iy = c & 2 ? y1 : y0, iz = c & 4 ? z1 : z0;
      const w = (c & 1 ? fx : 1 - fx) * (c & 2 ? fy : 1 - fy) * (c & 4 ? fz : 1 - fz);
      const s = (ix + dims[0] * (iy + dims[1] * iz)) * 3;
      v[0] += data[s] * w; v[1] += data[s + 1] * w; v[2] += data[s + 2] * w;
    }
    return true;
  }

  frame(seconds: number): void {
    if (!this.lines || !this.volume?.velocity || !this.style) return;
    const dt = this.last ? Math.min(0.05, Math.max(0, seconds - this.last)) : 0;
    this.last = seconds;
    this.write(dt);
  }
  private write(dt: number): void {
    const style = this.style!; const scale = this.speedScale * style.particles.speed; const trail = style.particles.trail;
    const positions = this.lines!.geometry.getAttribute('position') as THREE.BufferAttribute;
    const values = this.lines!.geometry.getAttribute('aValue') as THREE.BufferAttribute;
    const pos = positions.array as Float32Array; const val = values.array as Float32Array;
    const still = this.volume!.velocity!.maxSpeed * 0.002; const v = this.v;
    for (let i = 0; i < this.px.length; i++) {
      this.age[i] += dt;
      let inside = this.sample(this.px[i], this.py[i], this.pz[i]);
      let speed = Math.hypot(v[0], v[1], v[2]);
      if (!inside || speed < still || this.age[i] > this.life[i]) {
        this.respawn(i);
        inside = this.sample(this.px[i], this.py[i], this.pz[i]);
        speed = inside ? Math.hypot(v[0], v[1], v[2]) : 0;
        if (!inside) v[0] = v[1] = v[2] = 0;
      }
      this.px[i] += v[0] * scale * dt; this.py[i] += v[1] * scale * dt; this.pz[i] += v[2] * scale * dt;
      const o = i * 6; const back = scale * trail;
      pos[o] = this.px[i]; pos[o + 1] = this.py[i]; pos[o + 2] = this.pz[i];
      pos[o + 3] = this.px[i] - v[0] * back; pos[o + 4] = this.py[i] - v[1] * back; pos[o + 5] = this.pz[i] - v[2] * back;
      val[i * 2] = val[i * 2 + 1] = speed;
    }
    positions.needsUpdate = true; values.needsUpdate = true;
  }

  bounds(): THREE.Box3 | null {
    const box = this.points?.geometry.boundingBox;
    return box ? box.clone().applyMatrix4(this.object.matrixWorld) : null;
  }
  info(): { points: number; samples: number; part: string; maxSpeed: number | null; particles: number; fields: string[] } | null {
    const v = this.volume;
    return v ? { points: v.count, samples: v.samples, part: v.part, maxSpeed: v.velocity?.maxSpeed ?? null, particles: this.px.length, fields: v.fields.map(f => f.name) } : null;
  }
  clear(): void {
    this.dropParticles();
    if (this.points) { this.detach(this.points); this.points.geometry.dispose(); this.points.removeFromParent(); this.points = null; }
    this.volume = null;
  }
  dispose(): void { this.clear(); this.pointMaterial.dispose(); this.lineMaterial.dispose(); this.object.removeFromParent(); }
}

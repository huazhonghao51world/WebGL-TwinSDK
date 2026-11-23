import * as THREE from 'three';
import { TwinError, type Vec3 } from '@twin/contracts';
import type { CoveringRenderer, FrameContext } from '../entity/coverings.js';
import { parseHexa, type EntityDataMap } from '../entity/schema.js';
import { accelerate } from '../picking.js';
import { colorTexture, cssGradient } from './colormap.js';
import { fetchVolumeBytes, openSource, type OpenedSource, type VtkManifest } from './loader.js';
import { decodeVolume } from './volume.js';
import { VolumeLayer } from './volume-layer.js';
import { extractSurface, listFields, surfaceValues, valueRange, type ComponentMode, type VtkSurface } from './surface.js';
import { VtkFormatError, type VtkDataSet, type VtkFieldInfo } from './types.js';

type VtkData = EntityDataMap['Vtk'];

export interface VtkInfo {
  state: 'loading' | 'ready' | 'failed';
  error?: string;
  format: string;
  caseId: string | null;
  cases: Array<{ id: string; label?: string; params?: Record<string, unknown> }>;
  frameCount: number;
  times: number[];
  currentFrame: number;
  field: string | null;
  range: [number, number] | null;
  parts: Array<{ name: string; points: number; triangles: number }>;
  /** Data-space bounds (before unit / axis normalisation). */
  bounds: { min: Vec3; max: Vec3 } | null;
  /** Volume point cloud / particles (vtkVolume.enabled), null when off or not loaded yet. */
  volume: ReturnType<VolumeLayer['info']>;
}
export interface VtkSample {
  part: string;
  pointId: number;
  /** World position of the nearest surface vertex. */
  position: Vec3;
  /** Value of every loaded field (scalars as numbers, vectors as [..components, magnitude]). */
  values: Record<string, number | number[]>;
}

interface Frame {
  dataset: VtkDataSet;
  surfaces: VtkSurface[];
  values: Map<string, Float32Array[]>;
}

const UNITS: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, inch: 0.0254 };
const FRAME_CACHE = 6;
/** Shared topology (EnSight static geometry) only needs one surface extraction. */
const surfaceCache = new WeakMap<Uint32Array, VtkSurface>();

const VERTEX = /* glsl */`
attribute float aValue;
varying float vValue; varying vec3 vNormal;
void main() {
  vValue = aValue;
  vNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const FRAGMENT = /* glsl */`
uniform sampler2D uMap; uniform float uMin; uniform float uMax; uniform float uOpacity; uniform vec4 uNan;
varying float vValue; varying vec3 vNormal;
void main() {
  vec4 base;
  if (vValue != vValue) base = uNan;
  else base = texture2D(uMap, vec2(clamp((vValue - uMin) / max(uMax - uMin, 1e-30), 0.0, 1.0), 0.5));
  float light = 0.45 + 0.55 * abs(normalize(vNormal).z);
  gl_FragColor = vec4(base.rgb * light, base.a * uOpacity);
}`;

function key(data: VtkData): string { return JSON.stringify(data.source); }

export class VtkRenderer implements CoveringRenderer<'Vtk'> {
  readonly object = new THREE.Group();
  /** Unit, up-axis and anchor normalisation of the data space. */
  private readonly frameGroup = new THREE.Group();
  private readonly material = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide,
    uniforms: { uMap: { value: null as THREE.Texture | null }, uMin: { value: 0 }, uMax: { value: 1 }, uOpacity: { value: 1 }, uNan: { value: new THREE.Vector4(0.5, 0.5, 0.5, 1) } },
  });
  private readonly edgeMaterial = new THREE.LineBasicMaterial({ color: 0x202020, transparent: true, opacity: 0.35 });
  private readonly legend: HTMLDivElement;
  private data: VtkData | null = null;
  private sourceKey = '';
  private source: OpenedSource | null = null;
  private manifest: VtkManifest | null = null;
  private frames = new Map<number, Promise<Frame>>();
  private shown: { index: number; frame: Frame } | null = null;
  private fieldName: string | null = null;
  private range: [number, number] | null = null;
  private globalRange: { key: string; value: [number, number] | null } | null = null;
  private colorKey = '';
  private dataBounds: THREE.Box3 | null = null;
  private state: VtkInfo['state'] = 'loading';
  private error = '';
  private generation = 0;
  private playClock = 0;
  private advancing = false;
  private readonly volumeLayer = new VolumeLayer();
  private volumeKey = '';

  constructor(layer: HTMLElement) {
    this.object.add(this.frameGroup);
    this.frameGroup.add(this.volumeLayer.object);
    this.legend = document.createElement('div');
    this.legend.className = 'twin-vtk-legend';
    this.legend.style.cssText = 'position:absolute;top:50%;transform:translateY(-50%);display:none;pointer-events:none;font:12px/1.3 "Microsoft YaHei",sans-serif;color:#fff;text-shadow:0 1px 2px #000;';
    layer.append(this.legend);
  }

  async update(data: VtkData): Promise<void> {
    const previous = this.data;
    this.data = data;
    const generation = ++this.generation;
    if (key(data) !== this.sourceKey) {
      this.sourceKey = key(data);
      this.resetSource();
      this.state = 'loading';
      try {
        this.source = await openSource(data.source);
        this.manifest = this.source.manifest;
      } catch (error) { this.fail(error); }
    }
    if (generation !== this.generation) return;
    const source = this.source!;
    const frameIndex = Math.min(
      !previous || previous.vtkPlayer.frame !== data.vtkPlayer.frame || !this.shown ? data.vtkPlayer.frame : this.shown.index,
      source.frameCount - 1,
    );
    try {
      const frame = await this.loadFrame(frameIndex);
      if (generation !== this.generation) return;
      this.fieldName = this.chooseField(frame);
      if (this.fieldName) await this.ensureField(frameIndex, frame, this.fieldName);
      if (generation !== this.generation) return;
      this.show(frameIndex, frame);
      this.applyMirror();
      this.state = 'ready';
    } catch (error) { this.fail(error); }
    this.applyPlacement();
    this.object.position.set(...data.location);
    const r = data.rotator;
    this.object.rotation.set(THREE.MathUtils.degToRad(r.pitch), THREE.MathUtils.degToRad(r.yaw), THREE.MathUtils.degToRad(r.roll), 'XYZ');
    this.object.scale.set(...data.scale3d);
    if (!data.vtkPlayer.playing) this.playClock = 0;
    await this.updateVolume(data, generation);
  }

  private async updateVolume(data: VtkData, generation: number): Promise<void> {
    const options = data.vtkVolume;
    if (!options.enabled) { if (this.volumeLayer.data) this.volumeLayer.clear(); this.volumeKey = ''; return; }
    const request = {
      url: data.source.url, points: options.points,
      ...(this.source?.caseId ? { caseId: this.source.caseId } : {}),
      ...(options.part ? { part: options.part } : {}), ...(options.velocity ? { velocity: options.velocity } : {}),
    };
    const key = JSON.stringify(request);
    if (key !== this.volumeKey) {
      let bytes: Uint8Array;
      try { bytes = await fetchVolumeBytes(request); } catch (error) { this.fail(error); }
      if (generation !== this.generation) return;
      this.volumeLayer.setVolume(decodeVolume(bytes));
      this.volumeKey = key;
      this.volumeLayer.setMirror(this.mirrorMatrix());
    }
    if (this.shown) this.show(this.shown.index, this.shown.frame);
  }

  /* ----------------------------------------------------------------- loading */

  private resetSource(): void {
    this.frames.clear(); this.shown = null; this.dataBounds = null; this.globalRange = null; this.source = null; this.manifest = null;
    this.volumeLayer.clear(); this.volumeKey = '';
    this.clearMeshes();
  }
  private fail(error: unknown): never {
    this.state = 'failed'; this.error = error instanceof Error ? error.message : String(error);
    if (error instanceof TwinError) throw error;
    if (error instanceof VtkFormatError) throw new TwinError(error.code, error.message);
    if (error instanceof SyntaxError) throw new TwinError('E_UNSUPPORTED_ASSET', `Invalid dataset.json: ${error.message}`);
    throw new TwinError('E_UPSTREAM', `Vtk source failed: ${this.error}`);
  }
  private loadFrame(index: number): Promise<Frame> {
    let cached = this.frames.get(index);
    if (!cached) {
      const source = this.source!;
      const wanted = this.data?.vtkStyle.field || this.manifest?.defaultField;
      cached = source.loadFrame(index, wanted && source.declaredFields.includes(wanted) ? [wanted] : source.declaredFields.slice(0, 1)).then(dataset => ({
        dataset,
        surfaces: dataset.pieces.map(piece => {
          let surface = surfaceCache.get(piece.connectivity);
          if (!surface) { surface = extractSurface(piece); surfaceCache.set(piece.connectivity, surface); }
          return surface;
        }),
        values: new Map(),
      }));
      cached.catch(() => this.frames.delete(index));
      this.frames.set(index, cached);
      while (this.frames.size > FRAME_CACHE) {
        const oldest = [...this.frames.keys()].find(k => k !== index && k !== this.shown?.index);
        if (oldest === undefined) break;
        this.frames.delete(oldest);
      }
    }
    return cached;
  }
  private chooseField(frame: Frame): string | null {
    const names = this.fieldNames(frame);
    const wanted = this.data!.vtkStyle.field || this.manifest?.defaultField;
    if (wanted && names.includes(wanted)) return wanted;
    if (wanted && this.data!.vtkStyle.field) throw new VtkFormatError(`Field ${wanted} not found (available: ${names.join(', ') || 'none'})`, 'E_INVALID_ARGUMENT');
    return names[0] ?? null;
  }
  private fieldNames(frame: Frame): string[] {
    const names = new Set(this.source?.declaredFields || []);
    for (const piece of frame.dataset.pieces) for (const array of [...piece.pointData, ...piece.cellData]) names.add(array.name);
    return [...names];
  }
  private async ensureField(index: number, frame: Frame, field: string): Promise<void> {
    await this.source!.addFields(index, frame.dataset, [field]);
  }
  private values(frame: Frame, field: string, mode: ComponentMode): Float32Array[] {
    const cacheKey = `${field}|${mode}`;
    let list = frame.values.get(cacheKey);
    if (!list) {
      list = frame.dataset.pieces.map((piece, i) => surfaceValues(piece, frame.surfaces[i], field, mode) ?? new Float32Array(frame.surfaces[i].pointIds.length).fill(NaN));
      frame.values.set(cacheKey, list);
    }
    return list;
  }

  /* --------------------------------------------------------------- rendering */

  private clearMeshes(): void {
    for (const child of [...this.frameGroup.children]) {
      if (child === this.volumeLayer.object) continue;
      child.traverse(node => { if ((node as THREE.Mesh).geometry && !node.userData.sharedGeometry) (node as THREE.Mesh).geometry.dispose(); });
      child.removeFromParent();
    }
  }
  private show(index: number, frame: Frame): void {
    const data = this.data!;
    const style = data.vtkStyle;
    const sameTopology = this.shown && this.shown.frame.surfaces.length === frame.surfaces.length && this.shown.frame.surfaces.every((s, i) => s === frame.surfaces[i]);
    if (!sameTopology || this.frameGroup.children.length === 0) this.buildMeshes(frame);
    this.shown = { index, frame };
    if (!this.dataBounds) {
      const box = new THREE.Box3();
      for (const surface of frame.surfaces) for (let i = 0; i < surface.positions.length; i += 3) box.expandByPoint(new THREE.Vector3(surface.positions[i], surface.positions[i + 1], surface.positions[i + 2]));
      this.dataBounds = box;
    }
    const field = this.fieldName;
    const values = field ? this.values(frame, field, style.component) : frame.surfaces.map(s => new Float32Array(s.pointIds.length).fill(NaN));
    const meshes = this.frameGroup.children.filter(child => child.userData.vtkPart !== undefined) as THREE.Mesh[];
    for (const mesh of meshes) {
      const attribute = mesh.geometry.getAttribute('aValue') as THREE.BufferAttribute;
      if (mesh.userData.sharedGeometry) continue;
      attribute.array.set(values[mesh.userData.vtkPart as number]);
      attribute.needsUpdate = true;
    }
    for (const line of this.frameGroup.children) if (line instanceof THREE.LineSegments) line.visible = style.showEdges;
    // Range
    let range: [number, number];
    if (Array.isArray(style.range)) range = style.range;
    else {
      let min = Infinity, max = -Infinity;
      for (const list of values) { const [a, b] = valueRange(list); if (a < min) min = a; if (b > max) max = b; }
      range = Number.isFinite(min) ? [min, max] : [0, 1];
      if (style.range === 'global' && field) range = this.global(field, style.component) ?? range;
      const volumeRange = this.volumeLayer.fieldRange(field);
      if (volumeRange) range = Number.isFinite(min) ? [Math.min(range[0], volumeRange[0]), Math.max(range[1], volumeRange[1])] : volumeRange;
    }
    this.range = range;
    const u = this.material.uniforms;
    u.uMin.value = range[0]; u.uMax.value = range[1] > range[0] ? range[1] : range[0] + 1e-30;
    u.uOpacity.value = style.opacity;
    const nan = parseHexa(style.nanColor); const nanColor = new THREE.Color(nan.rgb);
    (u.uNan.value as THREE.Vector4).set(nanColor.r, nanColor.g, nanColor.b, nan.alpha);
    const colorKey = JSON.stringify(style.colorMap);
    if (colorKey !== this.colorKey) { (u.uMap.value as THREE.Texture | null)?.dispose(); u.uMap.value = colorTexture(style.colorMap); this.colorKey = colorKey; }
    this.material.transparent = style.opacity < 1; this.material.depthWrite = style.opacity >= 1; this.material.needsUpdate = true;
    if (this.volumeLayer.data) this.volumeLayer.setStyle(data.vtkVolume, field, range, u.uMap.value as THREE.Texture, u.uNan.value as THREE.Vector4);
    this.renderLegend();
  }
  private buildMeshes(frame: Frame): void {
    this.clearMeshes();
    frame.surfaces.forEach((surface, part) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(surface.positions, 3));
      geometry.setAttribute('aValue', new THREE.BufferAttribute(new Float32Array(surface.pointIds.length), 1));
      geometry.setIndex(new THREE.BufferAttribute(surface.indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.userData.vtkPart = part;
      accelerate(mesh);
      this.frameGroup.add(mesh);
      const edges = new THREE.LineSegments(new THREE.WireframeGeometry(geometry), this.edgeMaterial);
      edges.visible = false; edges.raycast = () => {};
      this.frameGroup.add(edges);
    });
    this.applyMirror();
  }
  private applyMirror(): void {
    for (const child of [...this.frameGroup.children]) if (child.userData.mirror) child.removeFromParent();
    const matrix = this.mirrorMatrix();
    this.volumeLayer.setMirror(matrix);
    if (!matrix) return;
    for (const child of [...this.frameGroup.children]) {
      if (!(child instanceof THREE.Mesh) || child.userData.vtkPart === undefined) continue;
      const copy = new THREE.Mesh(child.geometry, this.material);
      copy.userData = { mirror: true, sharedGeometry: true, vtkPart: child.userData.vtkPart, vtkMirrorOf: child };
      copy.matrixAutoUpdate = false; copy.matrix.copy(matrix);
      accelerate(copy);
      this.frameGroup.add(copy);
    }
  }
  private mirrorMatrix(): THREE.Matrix4 | null {
    const configured = this.data!.placement.mirror;
    const symmetry = this.manifest?.symmetry;
    const mirror = configured === false ? null : configured ?? (symmetry?.mirror ? { axis: symmetry.plane, value: symmetry.value ?? 0 } : null);
    if (!mirror) return null;
    const axis = { X: 0, Y: 1, Z: 2 }[mirror.axis];
    const scale = new THREE.Vector3(1, 1, 1).setComponent(axis, -1);
    const shift = new THREE.Vector3().setComponent(axis, mirror.value);
    return new THREE.Matrix4().makeTranslation(shift).multiply(new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z)).multiply(new THREE.Matrix4().makeTranslation(shift.clone().negate()));
  }
  private placementMatrix(): THREE.Matrix4 {
    const placement = this.data!.placement;
    const unitSetting = placement.unit ?? this.manifest?.unit ?? 'm';
    const unit = typeof unitSetting === 'number' ? unitSetting : UNITS[unitSetting];
    const up = placement.upAxis ?? this.manifest?.upAxis ?? 'Y';
    const rotation = new THREE.Matrix4();
    if (up === 'Z') rotation.makeRotationX(-Math.PI / 2);
    else if (up === 'X') rotation.makeRotationZ(Math.PI / 2);
    return rotation.multiply(new THREE.Matrix4().makeScale(unit, unit, unit));
  }
  private applyPlacement(): void {
    const matrix = this.placementMatrix();
    const anchor = this.data!.placement.anchor;
    const offset = new THREE.Vector3();
    if (this.dataBounds && !this.dataBounds.isEmpty() && anchor !== 'origin') {
      const box = this.dataBounds.clone().applyMatrix4(matrix);
      box.getCenter(offset);
      if (anchor === 'bottomCenter') offset.y = box.min.y;
      offset.negate();
    }
    this.frameGroup.matrixAutoUpdate = false;
    this.frameGroup.matrix.copy(new THREE.Matrix4().makeTranslation(offset).multiply(matrix));
    this.frameGroup.matrixWorldNeedsUpdate = true;
  }
  private global(field: string, mode: ComponentMode): [number, number] | null {
    const cacheKey = `${field}|${mode}`;
    if (this.globalRange?.key === cacheKey) return this.globalRange.value;
    this.globalRange = { key: cacheKey, value: null };
    const source = this.source!; const generation = this.generation;
    void (async () => {
      let min = Infinity, max = -Infinity;
      for (let i = 0; i < source.frameCount; i++) {
        const frame = await this.loadFrame(i);
        await source.addFields(i, frame.dataset, [field]);
        for (const list of this.values(frame, field, mode)) { const [a, b] = valueRange(list); min = Math.min(min, a); max = Math.max(max, b); }
      }
      if (this.globalRange?.key !== cacheKey || source !== this.source) return;
      this.globalRange.value = Number.isFinite(min) ? [min, max] : null;
      if (generation === this.generation && this.shown) this.show(this.shown.index, this.shown.frame);
    })().catch(error => console.error('Twin Vtk global range failed', error));
    return null;
  }
  private renderLegend(): void {
    const data = this.data!; const legend = data.vtkStyle.legend;
    const visible = legend.visible && data.bVisible && this.object.userData.entityVisible !== false && this.range !== null && this.fieldName !== null;
    this.legend.style.display = visible ? 'flex' : 'none';
    if (!visible) return;
    const info = this.fieldName ? this.manifest?.fields?.[this.fieldName] : undefined;
    const component = data.vtkStyle.component === 'magnitude' ? '' : `[${data.vtkStyle.component}]`;
    const title = legend.title ?? `${info?.label || this.fieldName}${component}${info?.unit && info.unit !== '-' ? ` (${info.unit})` : ''}`;
    const [min, max] = this.range!;
    const ticks = Array.from({ length: 5 }, (_, i) => max - (max - min) * i / 4);
    this.legend.style.left = legend.position === 'left' ? '16px' : '';
    this.legend.style.right = legend.position === 'right' ? '16px' : '';
    this.legend.style.flexDirection = 'column';
    this.legend.style.gap = '4px';
    this.legend.replaceChildren();
    const heading = document.createElement('div'); heading.textContent = title; heading.style.fontWeight = '600';
    const body = document.createElement('div'); body.style.cssText = 'display:flex;gap:6px;height:180px';
    const bar = document.createElement('div'); bar.style.cssText = `width:14px;border:1px solid rgba(255,255,255,.6);background:${cssGradient(data.vtkStyle.colorMap)}`;
    const labels = document.createElement('div'); labels.style.cssText = 'display:flex;flex-direction:column;justify-content:space-between';
    for (const value of ticks) { const label = document.createElement('div'); label.textContent = formatValue(value); labels.append(label); }
    body.append(bar, labels);
    this.legend.append(heading, body);
  }

  /* ---------------------------------------------------------------- playback */

  frame(context: FrameContext): void {
    this.volumeLayer.frame(context.seconds);
    const data = this.data; const source = this.source;
    if (!data || !source || !data.vtkPlayer.playing || source.frameCount < 2 || !this.shown || this.advancing) return;
    if (!this.playClock) { this.playClock = context.seconds; return; }
    if (context.seconds - this.playClock < 1 / data.vtkPlayer.fps) return;
    let next = this.shown.index + 1;
    if (next >= source.frameCount) { if (!data.vtkPlayer.loop) return; next = 0; }
    this.playClock = context.seconds;
    this.advancing = true;
    const generation = this.generation;
    void this.goto(next, generation).finally(() => { this.advancing = false; });
    // Prefetch the following frame while this one is shown.
    const after = next + 1 < source.frameCount ? next + 1 : data.vtkPlayer.loop ? 0 : -1;
    if (after >= 0) void this.loadFrame(after).catch(() => {});
  }
  private async goto(index: number, generation: number): Promise<void> {
    try {
      const frame = await this.loadFrame(index);
      if (this.fieldName) await this.ensureField(index, frame, this.fieldName);
      if (generation !== this.generation) return;
      this.show(index, frame);
    } catch (error) { console.error('Twin Vtk frame failed', error); }
  }

  /* ------------------------------------------------------------------ queries */

  info(): VtkInfo {
    const frame = this.shown?.frame;
    return {
      state: this.state, ...(this.error && this.state === 'failed' ? { error: this.error } : {}),
      format: this.data?.source.format ?? 'auto',
      caseId: this.source?.caseId ?? null,
      cases: this.manifest?.cases.map(({ id, label, params }) => ({ id, ...(label ? { label } : {}), ...(params ? { params } : {}) })) ?? [],
      frameCount: this.source?.frameCount ?? 0,
      times: this.source?.times ?? [],
      currentFrame: this.shown?.index ?? 0,
      field: this.fieldName,
      range: this.range,
      parts: frame ? frame.surfaces.map(surface => ({ name: surface.name, points: surface.pointIds.length, triangles: surface.indices.length / 3 })) : [],
      bounds: this.dataBounds && !this.dataBounds.isEmpty() ? { min: this.dataBounds.min.toArray() as Vec3, max: this.dataBounds.max.toArray() as Vec3 } : null,
      volume: this.volumeLayer.info(),
    };
  }
  /** Fields of the shown frame plus declared-but-not-yet-loaded ones (range [NaN, NaN] until loaded). */
  fields(): Array<VtkFieldInfo & { label?: string; unit?: string }> {
    const frame = this.shown?.frame;
    if (!frame) return [];
    const loaded = listFields(frame.dataset);
    const names = this.fieldNames(frame);
    return names.map(name => {
      const meta = this.manifest?.fields?.[name];
      const info = loaded.find(item => item.name === name) ?? { name, components: meta?.kind === 'vector' ? 3 : 1, association: 'cell' as const, range: [NaN, NaN] as [number, number] };
      return { ...info, ...(meta?.label ? { label: meta.label } : {}), ...(meta?.unit ? { unit: meta.unit } : {}) };
    });
  }
  /** Values at the surface vertex nearest to a world position (e.g. an entity click position). */
  sample(position: Vec3): VtkSample | null {
    const frame = this.shown?.frame;
    if (!frame) return null;
    this.object.updateWorldMatrix(true, true);
    const world = new THREE.Vector3(...position);
    let best: { distance: number; part: number; vertex: number; world: THREE.Vector3 } | null = null;
    const local = new THREE.Vector3(); const inverse = new THREE.Matrix4();
    for (const child of this.frameGroup.children) {
      if (!(child instanceof THREE.Mesh) || child.userData.vtkPart === undefined) continue;
      const part = child.userData.vtkPart as number; const positions = frame.surfaces[part].positions;
      local.copy(world).applyMatrix4(inverse.copy(child.matrixWorld).invert());
      for (let v = 0; v < positions.length / 3; v++) {
        const dx = positions[v * 3] - local.x, dy = positions[v * 3 + 1] - local.y, dz = positions[v * 3 + 2] - local.z;
        const distance = dx * dx + dy * dy + dz * dz;
        if (!best || distance < best.distance) best = { distance, part, vertex: v, world: new THREE.Vector3(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]).applyMatrix4(child.matrixWorld) };
      }
    }
    if (!best) return null;
    const piece = frame.dataset.pieces[best.part]; const surface = frame.surfaces[best.part];
    const values: Record<string, number | number[]> = {};
    for (const array of [...piece.pointData, ...piece.cellData]) {
      if (array.components === 1) values[array.name] = this.values(frame, array.name, 0)[best.part][best.vertex];
      else {
        const components = Array.from({ length: array.components }, (_, c) => this.values(frame, array.name, c)[best!.part][best!.vertex]);
        values[array.name] = [...components, this.values(frame, array.name, 'magnitude')[best.part][best.vertex]];
      }
    }
    return { part: surface.name, pointId: surface.pointIds[best.vertex], position: best.world.toArray() as Vec3, values };
  }

  /* ---------------------------------------------------------------- lifecycle */

  pickables(): THREE.Object3D[] { return this.frameGroup.children.filter(child => child instanceof THREE.Mesh); }
  bounds(): THREE.Box3 {
    const box = new THREE.Box3();
    this.object.updateWorldMatrix(true, true);
    for (const mesh of this.pickables() as THREE.Mesh[]) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld));
    }
    const volume = this.volumeLayer.bounds();
    if (volume) box.union(volume);
    return box;
  }
  sync(): void { if (this.data) this.renderLegend(); }
  dispose(): void {
    this.generation++;
    this.clearMeshes();
    this.material.dispose(); this.edgeMaterial.dispose();
    (this.material.uniforms.uMap.value as THREE.Texture | null)?.dispose();
    this.legend.remove();
    this.volumeLayer.dispose();
    this.object.removeFromParent();
    this.frames.clear();
  }
}

function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '-';
  const abs = Math.abs(value);
  return abs !== 0 && (abs >= 1e5 || abs < 1e-3) ? value.toExponential(2) : Number(value.toPrecision(4)).toString();
}

import { ensightFileName, ensightPartSamples, parseEnsightCase, readEnsightVariable } from './ensight.js';
import { parseVtkLegacy } from './legacy.js';
import { joinUrl, type VtkManifest } from './loader.js';
import { VtkFormatError, type VtkArray } from './types.js';

/*
 * Volume (point cloud + velocity grid) of a simulation: the cells / nodes of a volume part are binned into a uniform
 * voxel grid. Each occupied voxel becomes one point carrying the averaged fields; the averaged velocity of every voxel
 * forms the grid the browser advects particles through. Built on the platform (large files), decoded in the browser.
 */

export interface VtkVolumeField { name: string; components: number; range: [number, number]; data: Float32Array }
export interface VtkVolume {
  part: string;
  /** Source samples (cells or nodes) that were binned. */
  samples: number;
  count: number;
  positions: Float32Array;
  fields: VtkVolumeField[];
  bounds: { min: [number, number, number]; max: [number, number, number] };
  grid: { dims: [number, number, number]; min: [number, number, number]; cell: number };
  /** Averaged velocity per grid voxel (xyz, i fastest), or null when the data has no vector field. */
  velocity: { name: string; maxSpeed: number; data: Float32Array } | null;
}

export interface VolumeOptions {
  points: number;
  part?: string;
  /** Fields to keep; default all. */
  fields?: string[];
  /** Velocity field name; default U / velocity / first 3-component field. */
  velocity?: string;
}

const MAX_GRID = 16_000_000;

function magnitudeRange(array: { components: number; data: Float32Array }): [number, number] {
  let min = Infinity, max = -Infinity; const c = array.components;
  for (let t = 0; t < array.data.length / c; t++) {
    let v: number;
    if (c === 1) v = array.data[t];
    else { let s = 0; for (let k = 0; k < c; k++) s += array.data[t * c + k] ** 2; v = Math.sqrt(s); }
    if (Number.isNaN(v)) continue;
    if (v < min) min = v; if (v > max) max = v;
  }
  return Number.isFinite(min) ? [min, max] : [0, 0];
}

export function pickVelocity(arrays: Array<{ name: string; components: number }>, requested?: string): string | null {
  if (requested) return arrays.some(a => a.name === requested && a.components === 3) ? requested : null;
  for (const name of ['U', 'velocity', 'Velocity', 'VELOCITY', 'V', 'vel']) if (arrays.some(a => a.name === name && a.components === 3)) return name;
  return arrays.find(a => a.components === 3)?.name ?? null;
}

/** Bins `positions` (xyz triplets) and their per-sample `arrays` into ≈`options.points` voxel points. */
export function voxelize(part: string, positions: Float32Array, arrays: VtkArray[], options: VolumeOptions): VtkVolume {
  const n = positions.length / 3;
  const min: [number, number, number] = [Infinity, Infinity, Infinity]; const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = positions[i * 3 + c]; if (v < min[c]) min[c] = v; if (v > max[c]) max[c] = v; }
  if (!n) throw new VtkFormatError(`Part "${part}" has no samples`);
  const extent = [0, 1, 2].map(c => max[c] - min[c]);
  const largest = Math.max(...extent, 1e-9);
  const sized = extent.map(e => Math.max(e, largest / 1000));
  // ~3 voxels per requested point: the volume part rarely fills its bounding box.
  let cell = Math.cbrt(sized[0] * sized[1] * sized[2] / Math.max(options.points * 3, 1));
  let dims = sized.map(e => Math.max(1, Math.ceil(e / cell))) as [number, number, number];
  while (dims[0] * dims[1] * dims[2] > MAX_GRID) { cell *= 1.1; dims = sized.map(e => Math.max(1, Math.ceil(e / cell))) as [number, number, number]; }
  const total = dims[0] * dims[1] * dims[2];
  const voxel = new Int32Array(n);
  const count = new Uint32Array(total);
  for (let i = 0; i < n; i++) {
    const ix = Math.min(dims[0] - 1, Math.floor((positions[i * 3] - min[0]) / cell));
    const iy = Math.min(dims[1] - 1, Math.floor((positions[i * 3 + 1] - min[1]) / cell));
    const iz = Math.min(dims[2] - 1, Math.floor((positions[i * 3 + 2] - min[2]) / cell));
    const v = ix + dims[0] * (iy + dims[1] * iz);
    voxel[i] = v; count[v]++;
  }
  // Occupied voxels → compact point ids, thinned evenly when there are more than requested.
  let occupied = 0; for (let v = 0; v < total; v++) if (count[v]) occupied++;
  const keepRatio = Math.min(1, options.points / occupied);
  const point = new Int32Array(total).fill(-1);
  let kept = 0, carry = 0;
  for (let v = 0; v < total; v++) {
    if (!count[v]) continue;
    carry += keepRatio;
    if (carry >= 1) { carry -= 1; point[v] = kept++; }
  }
  const average = (data: Float32Array, components: number, target: Float32Array, index: Int32Array | null) => {
    const sums = new Float64Array(target.length);
    for (let i = 0; i < n; i++) {
      const slot = index ? index[voxel[i]] : voxel[i];
      if (slot < 0) continue;
      for (let c = 0; c < components; c++) sums[slot * components + c] += data[i * components + c];
    }
    for (let v = 0; v < total; v++) {
      const slot = index ? index[v] : v;
      if (slot < 0 || !count[v]) continue;
      for (let c = 0; c < components; c++) target[slot * components + c] = sums[slot * components + c] / count[v];
    }
  };
  const pointPositions = new Float32Array(kept * 3);
  average(positions, 3, pointPositions, point);
  const wanted = options.fields ? arrays.filter(a => options.fields!.includes(a.name)) : arrays;
  const fields = wanted.map(array => {
    const data = new Float32Array(kept * array.components);
    average(array.data, array.components, data, point);
    return { name: array.name, components: array.components, range: magnitudeRange({ components: array.components, data }), data };
  });
  const velocityName = pickVelocity(arrays, options.velocity);
  let velocity: VtkVolume['velocity'] = null;
  if (velocityName) {
    const source = arrays.find(a => a.name === velocityName)!;
    const data = new Float32Array(total * 3);
    average(source.data, 3, data, null);
    velocity = { name: velocityName, maxSpeed: magnitudeRange({ components: 3, data })[1], data };
  } else if (options.velocity) throw new VtkFormatError(`Velocity field ${options.velocity} not found or not a vector`, 'E_INVALID_ARGUMENT');
  return { part, samples: n, count: kept, positions: pointPositions, fields, bounds: { min, max }, grid: { dims, min, cell }, velocity };
}

/* ----------------------------------------------------------------- encoding */

const MAGIC = 0x4c4f5654; // "TVOL"
export function encodeVolume(volume: VtkVolume): Uint8Array {
  const chunks: Float32Array[] = []; let offset = 0;
  const add = (data: Float32Array) => { const at = offset; chunks.push(data); offset += data.length; return at; };
  const header = {
    part: volume.part, samples: volume.samples, count: volume.count, bounds: volume.bounds, grid: volume.grid,
    positions: add(volume.positions),
    fields: volume.fields.map(f => ({ name: f.name, components: f.components, range: f.range, offset: add(f.data) })),
    velocity: volume.velocity ? { name: volume.velocity.name, maxSpeed: volume.velocity.maxSpeed, offset: add(volume.velocity.data) } : null,
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const headerBytes = 8 + Math.ceil(json.length / 4) * 4;
  const out = new Uint8Array(headerBytes + offset * 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true); view.setUint32(4, json.length, true);
  out.set(json, 8);
  let p = headerBytes;
  for (const chunk of chunks) { out.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), p); p += chunk.byteLength; }
  return out;
}
export function decodeVolume(input: ArrayBuffer | Uint8Array): VtkVolume {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getUint32(0, true) !== MAGIC) throw new VtkFormatError('Not a Twin volume payload');
  const length = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length)));
  const base = 8 + Math.ceil(length / 4) * 4;
  // Copy into an aligned buffer so typed views are valid regardless of the input offset.
  const floats = new Float32Array(bytes.slice(base).buffer);
  const slice = (at: number, size: number) => floats.subarray(at, at + size);
  const total = header.grid.dims[0] * header.grid.dims[1] * header.grid.dims[2];
  return {
    part: header.part, samples: header.samples, count: header.count, bounds: header.bounds, grid: header.grid,
    positions: slice(header.positions, header.count * 3),
    fields: header.fields.map((f: { name: string; components: number; range: [number, number]; offset: number }) => ({ name: f.name, components: f.components, range: f.range, data: slice(f.offset, header.count * f.components) })),
    velocity: header.velocity ? { name: header.velocity.name, maxSpeed: header.velocity.maxSpeed, data: slice(header.velocity.offset, total * 3) } : null,
  };
}

/* ----------------------------------------------------------------- pipeline */

export type ReadBytes = (url: string) => Promise<Uint8Array>;
export interface BuildVolumeRequest extends VolumeOptions {
  url: string;
  caseId?: string;
}

function format(url: string): 'dataset' | 'ensight' | 'vtk' {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.json')) return 'dataset';
  if (path.endsWith('.case') || path.endsWith('.encas')) return 'ensight';
  return 'vtk';
}

/** Resolves dataset.json / .case / .vtk, reads the volume part and voxelizes it. */
export async function buildVolume(request: BuildVolumeRequest, read: ReadBytes): Promise<VtkVolume> {
  let url = request.url; let part = request.part;
  if (format(url) === 'dataset') {
    const manifest = JSON.parse(new TextDecoder().decode(await read(url))) as VtkManifest;
    const caseId = request.caseId || manifest.defaultCase || manifest.cases?.[0]?.id;
    const entry = manifest.cases?.find(item => item.id === caseId);
    if (!entry) throw new VtkFormatError(`Case ${caseId} not found in dataset.json`, 'E_INVALID_ARGUMENT');
    part ??= Object.entries(manifest.parts || {}).find(([, info]) => info.role === 'volume')?.[0];
    url = joinUrl(url, entry.entry);
  }
  if (format(url) === 'ensight') {
    const description = parseEnsightCase(new TextDecoder().decode(await read(url)));
    const geometryBytes = await read(joinUrl(url, ensightFileName(description.geometry.file, undefined)));
    // Probe part names cheaply when none is configured: prefer OpenFOAM's internalMesh, else the first part.
    if (!part) {
      const text = new TextDecoder('latin1').decode(geometryBytes.subarray(0, Math.min(geometryBytes.length, 1 << 20)));
      part = text.includes('internalMesh') ? 'internalMesh' : undefined;
    }
    const samples = ensightPartSamples(geometryBytes, part ?? '');
    const variables = description.variables.filter(v => !request.fields || request.fields.includes(v.name) || v.name === request.velocity || (!request.velocity && v.kind === 'vector'));
    for (const variable of variables) {
      const numbers = description.timeSets.find(set => set.id === variable.timeSet)?.fileNumbers;
      readEnsightVariable(await read(joinUrl(url, ensightFileName(variable.file, numbers?.[0]))), variable, samples.layout);
    }
    const piece = samples.layout.dataset.pieces[0];
    // Bin by element centroids when the variables are per element, otherwise by nodes.
    const byCell = piece.cellData.length >= piece.pointData.length;
    return voxelize(samples.part, byCell ? samples.centers : samples.nodes, byCell ? piece.cellData : piece.pointData, request);
  }
  const dataset = parseVtkLegacy(await read(url));
  const piece = dataset.pieces[0];
  if (piece.pointData.length >= piece.cellData.length) return voxelize(piece.name, piece.points, piece.pointData, request);
  const centers = new Float32Array(piece.cellTypes.length * 3);
  for (let c = 0; c < piece.cellTypes.length; c++) {
    const start = piece.offsets[c], end = piece.offsets[c + 1];
    for (let k = start; k < end; k++) for (let a = 0; a < 3; a++) centers[c * 3 + a] += piece.points[piece.connectivity[k] * 3 + a] / (end - start);
  }
  return voxelize(piece.name, centers, piece.cellData, request);
}

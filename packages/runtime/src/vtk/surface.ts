import { CELL, U32Builder, type VtkArray, type VtkDataSet, type VtkFieldInfo, type VtkPiece } from './types.js';

/** Renderable outer surface of one piece: compact vertices, triangle indices and a map back to source point ids. */
export interface VtkSurface {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  /** Local vertex → source point id. */
  pointIds: Uint32Array;
}

// Local face definitions (VTK node ordering).
const FACES: Record<number, number[][]> = {
  [CELL.TETRA]: [[0, 1, 3], [1, 2, 3], [2, 0, 3], [0, 2, 1]],
  [CELL.HEXAHEDRON]: [[0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2], [0, 3, 2, 1], [4, 5, 6, 7]],
  [CELL.VOXEL]: [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]],
  [CELL.WEDGE]: [[0, 1, 2], [3, 5, 4], [0, 3, 4, 1], [1, 4, 5, 2], [2, 5, 3, 0]],
  [CELL.PYRAMID]: [[0, 3, 2, 1], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]],
};
// Quadratic cells: use the linear corner nodes.
FACES[CELL.QUADRATIC_TETRA] = FACES[CELL.TETRA];
FACES[CELL.QUADRATIC_HEXAHEDRON] = FACES[CELL.HEXAHEDRON];
FACES[CELL.QUADRATIC_WEDGE] = FACES[CELL.WEDGE];
FACES[CELL.QUADRATIC_PYRAMID] = FACES[CELL.PYRAMID];
const CORNERS_2D: Record<number, number[]> = {
  [CELL.TRIANGLE]: [0, 1, 2], [CELL.QUADRATIC_TRIANGLE]: [0, 1, 2],
  [CELL.QUAD]: [0, 1, 2, 3], [CELL.QUADRATIC_QUAD]: [0, 1, 2, 3], [CELL.PIXEL]: [0, 1, 3, 2],
};

/**
 * Boundary of the piece: faces of 3D cells used exactly once, plus every 2D cell. Lines and vertices are ignored.
 */
export function extractSurface(piece: VtkPiece): VtkSurface {
  const { cellTypes, offsets, connectivity: conn } = piece;
  const faceIndex = new Map<string, number>();
  const faceOffsets = new U32Builder(); faceOffsets.push(0);
  const faceVerts = new U32Builder();
  const alive: boolean[] = [];
  const polys = new U32Builder(); const polyOffsets = new U32Builder(); polyOffsets.push(0);
  const scratch: number[] = [];
  const addFace = (ids: number[]) => {
    scratch.length = 0; for (const id of ids) scratch.push(id);
    scratch.sort((a, b) => a - b);
    const key = scratch.join(',');
    const seen = faceIndex.get(key);
    if (seen !== undefined) { alive[seen] = false; return; }
    faceIndex.set(key, alive.length); alive.push(true);
    for (const id of ids) faceVerts.push(id);
    faceOffsets.push(faceVerts.length);
  };
  const addPoly = (ids: ArrayLike<number>) => { for (let i = 0; i < ids.length; i++) polys.push(ids[i]); polyOffsets.push(polys.length); };
  const ids: number[] = [];
  for (let c = 0; c < cellTypes.length; c++) {
    const type = cellTypes[c]; const start = offsets[c]; const end = offsets[c + 1];
    const faces = FACES[type];
    if (faces) {
      for (const face of faces) { ids.length = 0; for (const k of face) ids.push(conn[start + k]); addFace(ids); }
    } else if (type === CELL.POLYHEDRON) {
      let p = start; const nf = conn[p++];
      for (let f = 0; f < nf; f++) { const n = conn[p++]; ids.length = 0; for (let k = 0; k < n; k++) ids.push(conn[p++]); addFace(ids); }
    } else if (CORNERS_2D[type]) {
      addPoly(CORNERS_2D[type].map(k => conn[start + k]));
    } else if (type === CELL.POLYGON) {
      addPoly(conn.subarray(start, end));
    } else if (type === CELL.TRIANGLE_STRIP) {
      for (let k = start; k + 2 < end; k++) addPoly((k - start) % 2 ? [conn[k + 1], conn[k], conn[k + 2]] : [conn[k], conn[k + 1], conn[k + 2]]);
    }
  }
  const fo = faceOffsets.finish(); const fv = faceVerts.finish();
  const po = polyOffsets.finish(); const pv = polys.finish();
  const local = new Int32Array(piece.points.length / 3).fill(-1);
  const pointIds = new U32Builder(); const tris = new U32Builder();
  const vertex = (id: number) => { let v = local[id]; if (v < 0) { v = local[id] = pointIds.length; pointIds.push(id); } return v; };
  const fan = (list: ArrayLike<number>, from: number, to: number) => {
    const a = vertex(list[from]);
    for (let k = from + 1; k + 1 < to; k++) { tris.push(a); tris.push(vertex(list[k])); tris.push(vertex(list[k + 1])); }
  };
  for (let f = 0; f < alive.length; f++) if (alive[f]) fan(fv, fo[f], fo[f + 1]);
  for (let f = 0; f + 1 < po.length; f++) fan(pv, po[f], po[f + 1]);
  const map = pointIds.finish();
  const positions = new Float32Array(map.length * 3);
  for (let i = 0; i < map.length; i++) { const s = map[i] * 3; positions[i * 3] = piece.points[s]; positions[i * 3 + 1] = piece.points[s + 1]; positions[i * 3 + 2] = piece.points[s + 2]; }
  return { name: piece.name, positions, indices: tris.finish(), pointIds: map };
}

export type ComponentMode = 'magnitude' | number;

function pick(data: Float32Array, components: number, tuple: number, mode: ComponentMode): number {
  if (components === 1) return data[tuple];
  if (mode === 'magnitude') { let s = 0; for (let c = 0; c < components; c++) { const v = data[tuple * components + c]; s += v * v; } return Math.sqrt(s); }
  return data[tuple * components + Math.min(mode, components - 1)];
}

/**
 * Per-vertex display values of `field` on a surface. Point data is gathered directly; cell data is averaged onto
 * the surface points over every cell that uses them (VTK CellDataToPointData). Returns null when the piece lacks it.
 */
export function surfaceValues(piece: VtkPiece, surface: VtkSurface, field: string, mode: ComponentMode): Float32Array | null {
  const out = new Float32Array(surface.pointIds.length);
  const point = piece.pointData.find(a => a.name === field);
  if (point) {
    for (let i = 0; i < out.length; i++) out[i] = pick(point.data, point.components, surface.pointIds[i], mode);
    return out;
  }
  const cell = piece.cellData.find(a => a.name === field);
  if (!cell) return null;
  const local = new Int32Array(piece.points.length / 3).fill(-1);
  for (let i = 0; i < surface.pointIds.length; i++) local[surface.pointIds[i]] = i;
  const weight = new Float32Array(out.length);
  const { cellTypes, offsets, connectivity: conn } = piece;
  for (let c = 0; c < cellTypes.length; c++) {
    const value = pick(cell.data, cell.components, c, mode);
    if (Number.isNaN(value)) continue;
    const start = offsets[c], end = offsets[c + 1];
    if (cellTypes[c] === CELL.POLYHEDRON) {
      let p = start + 1;
      while (p < end) { const n = conn[p++]; for (let k = 0; k < n; k++, p++) { const v = local[conn[p]]; if (v >= 0) { out[v] += value; weight[v]++; } } }
    } else {
      for (let p = start; p < end; p++) { const v = local[conn[p]]; if (v >= 0) { out[v] += value; weight[v]++; } }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = weight[i] ? out[i] / weight[i] : NaN;
  return out;
}

export function valueRange(values: ArrayLike<number>): [number, number] {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < values.length; i++) { const v = values[i]; if (Number.isNaN(v)) continue; if (v < min) min = v; if (v > max) max = v; }
  return Number.isFinite(min) ? [min, max] : [0, 0];
}

function arrayRange(array: VtkArray): [number, number] {
  let min = Infinity, max = -Infinity;
  const tuples = array.data.length / array.components;
  for (let t = 0; t < tuples; t++) { const v = pick(array.data, array.components, t, 'magnitude'); if (Number.isNaN(v)) continue; if (v < min) min = v; if (v > max) max = v; }
  return Number.isFinite(min) ? [min, max] : [0, 0];
}

/** Every field across all pieces; ranges cover all source values (vector magnitude). */
export function listFields(dataset: VtkDataSet): VtkFieldInfo[] {
  const fields = new Map<string, VtkFieldInfo>();
  for (const piece of dataset.pieces) {
    for (const [association, arrays] of [['point', piece.pointData], ['cell', piece.cellData]] as const) {
      for (const array of arrays) {
        const range = arrayRange(array);
        const current = fields.get(array.name);
        if (current) current.range = [Math.min(current.range[0], range[0]), Math.max(current.range[1], range[1])];
        else fields.set(array.name, { name: array.name, components: array.components, association, range });
      }
    }
  }
  return [...fields.values()];
}

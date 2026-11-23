import { CELL, U32Builder, VtkFormatError, type VtkArray, type VtkDataSet, type VtkPiece } from './types.js';

/*
 * VTK legacy reader (".vtk", file versions 2.0 – 5.1, ASCII and BINARY). Supported datasets: UNSTRUCTURED_GRID,
 * POLYDATA, STRUCTURED_GRID, STRUCTURED_POINTS, RECTILINEAR_GRID. Attributes: SCALARS, VECTORS, NORMALS, TENSORS,
 * COLOR_SCALARS, TEXTURE_COORDINATES and FIELD arrays under POINT_DATA / CELL_DATA. Binary data is big-endian.
 */

const SIZES: Record<string, number> = {
  bit: 0, unsigned_char: 1, char: 1, unsigned_short: 2, short: 2, unsigned_int: 4, int: 4, unsigned_long: 8, long: 8,
  float: 4, double: 8, vtktypeint64: 8, vtktypeuint64: 8, vtkidtype: 8, vtktypeint32: 4, vtktypeuint32: 4,
};

class Reader {
  pos = 0;
  private readonly view: DataView;
  constructor(readonly bytes: Uint8Array, readonly binary: boolean) { this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  get done(): boolean { this.skipSpace(); return this.pos >= this.bytes.length; }
  private skipSpace(): void { const b = this.bytes; while (this.pos < b.length && b[this.pos] <= 32) this.pos++; }
  /** Next whitespace-delimited token (empty at EOF). */
  token(): string {
    this.skipSpace();
    const b = this.bytes; const start = this.pos;
    while (this.pos < b.length && b[this.pos] > 32) this.pos++;
    let text = '';
    for (let i = start; i < this.pos; i++) text += String.fromCharCode(b[i]);
    return text;
  }
  /** Rest of the current line, trimmed. */
  line(): string {
    const b = this.bytes; let text = '';
    while (this.pos < b.length && b[this.pos] !== 10) text += String.fromCharCode(b[this.pos++]);
    if (this.pos < b.length) this.pos++;
    return text.trim();
  }
  /** Next non-empty line. */
  nextLine(): string { let text = ''; while (!text && this.pos < this.bytes.length) text = this.line(); return text; }
  int(): number { const t = this.token(); const v = Number(t); if (!Number.isFinite(v)) throw new VtkFormatError(`Expected a number, got "${t}"`); return v; }
  /** Positions the cursor at the first byte of a binary block (after the header line's newline). */
  private enterBinary(): void {
    const b = this.bytes;
    if (this.pos > 0 && b[this.pos - 1] === 10) return;
    while (this.pos < b.length && b[this.pos] !== 10) this.pos++;
    this.pos++;
  }
  numbers(count: number, type: string, out: Float32Array | Uint32Array | Float64Array = new Float32Array(count)): typeof out {
    const kind = type.toLowerCase();
    if (!this.binary) {
      for (let i = 0; i < count; i++) {
        const t = this.token();
        if (!t) throw new VtkFormatError('Unexpected end of file');
        out[i] = Number(t);
      }
      return out;
    }
    const size = SIZES[kind];
    if (!size) throw new VtkFormatError(`Unsupported binary data type ${type}`);
    this.enterBinary();
    const v = this.view; let p = this.pos;
    if (p + count * size > this.bytes.length) throw new VtkFormatError('Binary block exceeds file size');
    for (let i = 0; i < count; i++, p += size) {
      switch (kind) {
        case 'float': out[i] = v.getFloat32(p); break;
        case 'double': out[i] = v.getFloat64(p); break;
        case 'int': case 'vtktypeint32': out[i] = v.getInt32(p); break;
        case 'unsigned_int': case 'vtktypeuint32': out[i] = v.getUint32(p); break;
        case 'short': out[i] = v.getInt16(p); break;
        case 'unsigned_short': out[i] = v.getUint16(p); break;
        case 'char': out[i] = v.getInt8(p); break;
        case 'unsigned_char': out[i] = v.getUint8(p); break;
        default: out[i] = Number(v.getBigInt64(p)); break;
      }
    }
    this.pos = p;
    return out;
  }
  /** Raw unsigned bytes (COLOR_SCALARS in binary files). */
  bytesAsUnit(count: number): Float32Array {
    this.enterBinary();
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = this.bytes[this.pos + i] / 255;
    this.pos += count;
    return out;
  }
}

function readCellBlock(r: Reader, version: number, first: number, second: number): { offsets: Uint32Array; connectivity: Uint32Array } {
  if (version >= 5) {
    // CELLS <nOffsets> <nConnectivity> / OFFSETS <type> … / CONNECTIVITY <type> …
    const kw = r.token().toUpperCase();
    if (kw !== 'OFFSETS') throw new VtkFormatError(`Expected OFFSETS, got ${kw}`);
    const offsets = r.numbers(first, r.token(), new Uint32Array(first)) as Uint32Array;
    const kw2 = r.token().toUpperCase();
    if (kw2 !== 'CONNECTIVITY') throw new VtkFormatError(`Expected CONNECTIVITY, got ${kw2}`);
    const connectivity = r.numbers(second, r.token(), new Uint32Array(second)) as Uint32Array;
    return { offsets, connectivity };
  }
  // Legacy layout: <n> <size> followed by size ints of [count, ids…]
  const raw = r.numbers(second, 'int', new Uint32Array(second)) as Uint32Array;
  const offsets = new Uint32Array(first + 1); const connectivity = new Uint32Array(second - first);
  let p = 0; let c = 0;
  for (let i = 0; i < first; i++) {
    const n = raw[p++];
    offsets[i] = c;
    for (let k = 0; k < n; k++) connectivity[c++] = raw[p++];
  }
  offsets[first] = c;
  return { offsets, connectivity };
}

/** Hexahedra (3D) or quads (2D slab) for an i-fastest structured point lattice. */
function structuredCells(dims: [number, number, number]): { cellTypes: Uint8Array; offsets: Uint32Array; connectivity: Uint32Array } {
  const [nx, ny, nz] = dims;
  const id = (p: number[]) => p[0] + nx * (p[1] + ny * p[2]);
  const axes = [0, 1, 2].filter(axis => dims[axis] > 1);
  const types: number[] = []; const conn = new U32Builder(); const offs = new U32Builder(); offs.push(0);
  if (axes.length < 2) return { cellTypes: new Uint8Array(0), offsets: offs.finish(), connectivity: conn.finish() };
  const corners3 = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const corners2 = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let k = 0; k < Math.max(nz - 1, 1); k++) for (let j = 0; j < Math.max(ny - 1, 1); j++) for (let i = 0; i < Math.max(nx - 1, 1); i++) {
    const base = [i, j, k];
    if (axes.length === 3) {
      for (const c of corners3) conn.push(id([i + c[0], j + c[1], k + c[2]]));
      types.push(CELL.HEXAHEDRON);
    } else {
      for (const [u, w] of corners2) { const p = [...base]; p[axes[0]] += u; p[axes[1]] += w; conn.push(id(p)); }
      types.push(CELL.QUAD);
    }
    offs.push(conn.length);
  }
  return { cellTypes: Uint8Array.from(types), offsets: offs.finish(), connectivity: conn.finish() };
}

export function isVtkLegacy(bytes: Uint8Array): boolean {
  let head = '';
  for (let i = 0; i < Math.min(bytes.length, 32); i++) head += String.fromCharCode(bytes[i]);
  return /^#\s*vtk DataFile Version/i.test(head);
}

export function parseVtkLegacy(input: ArrayBuffer | Uint8Array, name = 'vtk'): VtkDataSet {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const probe = new Reader(bytes, false);
  const header = probe.line();
  const match = /^#\s*vtk DataFile Version\s+(\d+)(?:\.(\d+))?/i.exec(header);
  if (!match) throw new VtkFormatError('Not a VTK legacy file (missing "# vtk DataFile Version" header)');
  const version = Number(match[1]) + Number(match[2] || 0) / 10;
  probe.line(); // title
  const encoding = probe.nextLine().toUpperCase();
  if (encoding !== 'ASCII' && encoding !== 'BINARY') throw new VtkFormatError(`Unknown encoding ${encoding}`);
  const r = new Reader(bytes, encoding === 'BINARY');
  r.pos = probe.pos;

  let dataset = '';
  let points: Float32Array | null = null;
  let dims: [number, number, number] | null = null;
  let origin: [number, number, number] = [0, 0, 0]; let spacing: [number, number, number] = [1, 1, 1];
  const rect: Float32Array[] = [];
  let cellTypes: Uint8Array | null = null;
  let cells: { offsets: Uint32Array; connectivity: Uint32Array } | null = null;
  const poly: Array<{ type: number; block: { offsets: Uint32Array; connectivity: Uint32Array } }> = [];
  const pointData: VtkArray[] = []; const cellData: VtkArray[] = [];
  let target: VtkArray[] | null = null; let tuples = 0;

  const push = (array: VtkArray) => { if (target) target.push(array); };
  while (!r.done) {
    const kw = r.token().toUpperCase();
    switch (kw) {
      case 'DATASET': dataset = r.token().toUpperCase(); break;
      case 'POINTS': { const n = r.int(); points = r.numbers(n * 3, r.token()) as Float32Array; break; }
      case 'DIMENSIONS': dims = [r.int(), r.int(), r.int()]; break;
      case 'ORIGIN': origin = [r.int(), r.int(), r.int()]; break;
      case 'SPACING': case 'ASPECT_RATIO': spacing = [r.int(), r.int(), r.int()]; break;
      case 'X_COORDINATES': case 'Y_COORDINATES': case 'Z_COORDINATES': { const n = r.int(); rect.push(r.numbers(n, r.token()) as Float32Array); break; }
      case 'CELLS': { const a = r.int(), b = r.int(); cells = readCellBlock(r, version, a, b); break; }
      case 'CELL_TYPES': { const n = r.int(); cellTypes = Uint8Array.from(r.numbers(n, 'int', new Uint32Array(n))); break; }
      case 'VERTICES': case 'LINES': case 'POLYGONS': case 'TRIANGLE_STRIPS': {
        const a = r.int(), b = r.int();
        const type = { VERTICES: CELL.POLY_VERTEX, LINES: CELL.POLY_LINE, POLYGONS: CELL.POLYGON, TRIANGLE_STRIPS: CELL.TRIANGLE_STRIP }[kw];
        poly.push({ type, block: readCellBlock(r, version, a, b) });
        break;
      }
      case 'POINT_DATA': tuples = r.int(); target = pointData; break;
      case 'CELL_DATA': tuples = r.int(); target = cellData; break;
      case 'SCALARS': {
        const parts = r.line().split(/\s+/);
        const [fieldName, type] = parts; const components = Number(parts[2] || 1);
        const save = r.pos; const maybe = r.token().toUpperCase();
        if (maybe === 'LOOKUP_TABLE') r.token(); else r.pos = save;
        push({ name: fieldName, components, data: r.numbers(tuples * components, type) as Float32Array });
        break;
      }
      case 'VECTORS': case 'NORMALS': { const fieldName = r.token(); push({ name: fieldName, components: 3, data: r.numbers(tuples * 3, r.token()) as Float32Array }); break; }
      case 'TENSORS': case 'TENSORS6': { const fieldName = r.token(); const c = kw === 'TENSORS' ? 9 : 6; push({ name: fieldName, components: c, data: r.numbers(tuples * c, r.token()) as Float32Array }); break; }
      case 'TEXTURE_COORDINATES': { const fieldName = r.token(); const c = r.int(); push({ name: fieldName, components: c, data: r.numbers(tuples * c, r.token()) as Float32Array }); break; }
      case 'COLOR_SCALARS': {
        const fieldName = r.token(); const c = r.int();
        push({ name: fieldName, components: c, data: r.binary ? r.bytesAsUnit(tuples * c) : r.numbers(tuples * c, 'float') as Float32Array });
        break;
      }
      case 'LOOKUP_TABLE': { r.token(); const n = r.int(); r.binary ? r.bytesAsUnit(n * 4) : r.numbers(n * 4, 'float'); break; }
      case 'FIELD': {
        r.token(); const count = r.int();
        for (let i = 0; i < count; i++) {
          const arrayName = r.token(); const components = r.int(); const n = r.int(); const type = r.token();
          if (arrayName.toUpperCase() === 'NULL_ARRAY') continue;
          const data = r.numbers(n * components, type) as Float32Array;
          // Dataset-level field data (time, cycle …) has no POINT_DATA/CELL_DATA owner and is ignored.
          if (target && n === tuples) target.push({ name: arrayName, components, data });
          const save = r.pos; const next = r.token().toUpperCase();
          if (next === 'METADATA') skipMetadata(r); else r.pos = save;
        }
        break;
      }
      case 'METADATA': skipMetadata(r); break;
      case '': break;
      default: throw new VtkFormatError(`Unsupported VTK keyword ${kw}`);
    }
  }

  let piece: VtkPiece;
  if (dataset === 'UNSTRUCTURED_GRID') {
    if (!points || !cells || !cellTypes) throw new VtkFormatError('UNSTRUCTURED_GRID requires POINTS, CELLS and CELL_TYPES');
    const { offsets, connectivity } = cells;
    // VTK 4.x writes polyhedra inline: [nFaces, n0, ids…]; v5 uses the same stream layout in CONNECTIVITY.
    piece = { name, points, cellTypes, offsets: offsets.length === cellTypes.length ? appendEnd(offsets, connectivity.length) : offsets, connectivity, pointData, cellData };
  } else if (dataset === 'POLYDATA') {
    if (!points) throw new VtkFormatError('POLYDATA requires POINTS');
    const types: number[] = []; const offs = new U32Builder(); const conn = new U32Builder(); offs.push(0);
    for (const { type, block } of poly) {
      const count = block.offsets.length - 1;
      for (let i = 0; i < count; i++) {
        for (let k = block.offsets[i]; k < block.offsets[i + 1]; k++) conn.push(block.connectivity[k]);
        offs.push(conn.length); types.push(type);
      }
    }
    piece = { name, points, cellTypes: Uint8Array.from(types), offsets: offs.finish(), connectivity: conn.finish(), pointData, cellData };
  } else if (dataset === 'STRUCTURED_GRID' || dataset === 'STRUCTURED_POINTS' || dataset === 'RECTILINEAR_GRID') {
    if (!dims) throw new VtkFormatError(`${dataset} requires DIMENSIONS`);
    const [nx, ny, nz] = dims;
    if (dataset !== 'STRUCTURED_GRID') {
      points = new Float32Array(nx * ny * nz * 3);
      let p = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        if (dataset === 'RECTILINEAR_GRID') { points[p++] = rect[0][i]; points[p++] = rect[1][j]; points[p++] = rect[2][k]; }
        else { points[p++] = origin[0] + i * spacing[0]; points[p++] = origin[1] + j * spacing[1]; points[p++] = origin[2] + k * spacing[2]; }
      }
    }
    if (!points) throw new VtkFormatError('STRUCTURED_GRID requires POINTS');
    piece = { name, points, ...structuredCells(dims), pointData, cellData };
  } else throw new VtkFormatError(`Unsupported DATASET ${dataset || '(missing)'}`);
  return { pieces: [piece] };
}

function appendEnd(offsets: Uint32Array, end: number): Uint32Array {
  const out = new Uint32Array(offsets.length + 1); out.set(offsets); out[offsets.length] = end; return out;
}
function skipMetadata(r: Reader): void {
  // METADATA blocks end with an empty line.
  r.line();
  while (r.pos < r.bytes.length) { if (!r.line()) break; }
}

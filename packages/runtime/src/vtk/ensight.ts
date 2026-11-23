import { CELL, U32Builder, VtkFormatError, type VtkArray, type VtkDataSet, type VtkPiece } from './types.js';

/*
 * EnSight Gold reader: ASCII ".case" + C-binary geometry / variable files (OpenFOAM foamToEnsight, Fluent,
 * STAR-CCM+ …). Unstructured parts only. Endianness is detected from the first part number.
 */

export interface EnsightVariable {
  kind: 'scalar' | 'vector' | 'tensor' | 'tensor9';
  association: 'node' | 'element';
  name: string;
  file: string;
  timeSet: number | null;
}
export interface EnsightTimeSet { id: number; values: number[]; fileNumbers: number[] }
export interface EnsightCase {
  geometry: { file: string; timeSet: number | null };
  variables: EnsightVariable[];
  timeSets: EnsightTimeSet[];
}

export function parseEnsightCase(text: string): EnsightCase {
  const lines = text.split(/\r?\n/);
  let section = '';
  const out: EnsightCase = { geometry: { file: '', timeSet: null }, variables: [], timeSets: [] };
  let currentSet: EnsightTimeSet | null = null;
  let collecting: 'values' | 'numbers' | null = null; let remaining = 0;
  let start = 0, increment = 1;
  const finishSet = () => {
    if (currentSet && !currentSet.fileNumbers.length && remaining > 0) for (let i = 0; i < remaining; i++) currentSet.fileNumbers.push(start + i * increment);
  };
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (/^(FORMAT|GEOMETRY|VARIABLE|TIME|FILE|MATERIAL|BLOCK_CONTINUATION|SCRIPTS)$/i.test(line)) { section = line.toUpperCase(); collecting = null; continue; }
    if (section === 'GEOMETRY') {
      const m = /^model:\s*(.*)$/i.exec(line);
      if (m) {
        const parts = m[1].trim().split(/\s+/);
        const numeric = parts.filter(p => /^\d+$/.test(p));
        const file = parts.filter(p => !/^\d+$/.test(p) && p !== 'change_coords_only').pop() || '';
        out.geometry = { file, timeSet: numeric.length ? Number(numeric[0]) : null };
      }
    } else if (section === 'VARIABLE') {
      const m = /^(scalar|vector|tensor symm|tensor asym|complex scalar|complex vector)\s+per\s+(node|element|measured node):\s*(.*)$/i.exec(line);
      if (!m || /complex/i.test(m[1]) || /measured/i.test(m[2])) continue;
      const tokens = m[3].trim().split(/\s+/);
      let timeSet: number | null = null;
      // [ts] [fs] description filename — leading integers are set numbers.
      const ints: number[] = [];
      while (tokens.length > 2 && /^\d+$/.test(tokens[0])) ints.push(Number(tokens.shift()));
      if (ints.length) timeSet = ints[0];
      const file = tokens.pop()!; const name = tokens.join(' ');
      const kind = /^scalar/i.test(m[1]) ? 'scalar' : /^vector/i.test(m[1]) ? 'vector' : /symm/i.test(m[1]) ? 'tensor' : 'tensor9';
      out.variables.push({ kind, association: m[2].toLowerCase() === 'node' ? 'node' : 'element', name, file, timeSet });
    } else if (section === 'TIME') {
      let m: RegExpExecArray | null;
      if ((m = /^time set:\s*(\d+)/i.exec(line))) { finishSet(); currentSet = { id: Number(m[1]), values: [], fileNumbers: [] }; out.timeSets.push(currentSet); collecting = null; start = 0; increment = 1; remaining = 0; continue; }
      if (!currentSet) continue;
      if ((m = /^number of steps:\s*(\d+)/i.exec(line))) { remaining = Number(m[1]); continue; }
      if ((m = /^filename start number:\s*(-?\d+)/i.exec(line))) { start = Number(m[1]); continue; }
      if ((m = /^filename increment:\s*(-?\d+)/i.exec(line))) { increment = Number(m[1]); continue; }
      if ((m = /^filename numbers:\s*(.*)$/i.exec(line))) { collecting = 'numbers'; pushNumbers(currentSet.fileNumbers, m[1]); continue; }
      if ((m = /^time values:\s*(.*)$/i.exec(line))) { collecting = 'values'; pushNumbers(currentSet.values, m[1]); continue; }
      if (collecting === 'numbers') pushNumbers(currentSet.fileNumbers, line);
      else if (collecting === 'values') pushNumbers(currentSet.values, line);
    }
  }
  finishSet();
  if (!out.geometry.file) throw new VtkFormatError('EnSight case has no GEOMETRY model');
  return out;
}
function pushNumbers(target: number[], text: string): void { for (const t of text.trim().split(/\s+/)) if (t) target.push(Number(t)); }

/** Replaces the `*` wildcard run in an EnSight file name with the zero-padded file number. */
export function ensightFileName(pattern: string, fileNumber: number | undefined): string {
  if (fileNumber === undefined) return pattern;
  return pattern.replace(/\*+/, stars => String(fileNumber).padStart(stars.length, '0'));
}

/* ------------------------------------------------------------------------- binary */

class BinReader {
  pos = 0;
  little = true;
  private readonly view: DataView;
  constructor(readonly bytes: Uint8Array) { this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  get done(): boolean { return this.pos >= this.bytes.length; }
  str(): string {
    let s = '';
    for (let i = 0; i < 80 && this.pos + i < this.bytes.length; i++) { const c = this.bytes[this.pos + i]; if (c === 0) break; s += String.fromCharCode(c); }
    this.pos += 80;
    return s.trim();
  }
  peekStr(): string { const p = this.pos; const s = this.str(); this.pos = p; return s; }
  int(): number { const v = this.view.getInt32(this.pos, this.little); this.pos += 4; return v; }
  ints(n: number): Uint32Array {
    const out = new Uint32Array(n);
    for (let i = 0; i < n; i++, this.pos += 4) out[i] = this.view.getInt32(this.pos, this.little);
    return out;
  }
  floats(n: number, out = new Float32Array(n), stride = 1, offset = 0): Float32Array {
    for (let i = 0; i < n; i++, this.pos += 4) out[i * stride + offset] = this.view.getFloat32(this.pos, this.little);
    return out;
  }
  skip(bytes: number): void { this.pos += bytes; }
}

const ELEMENTS: Record<string, { nodes: number; vtk: number; corners: number }> = {
  point: { nodes: 1, vtk: CELL.VERTEX, corners: 1 },
  bar2: { nodes: 2, vtk: CELL.LINE, corners: 2 }, bar3: { nodes: 3, vtk: CELL.LINE, corners: 2 },
  tria3: { nodes: 3, vtk: CELL.TRIANGLE, corners: 3 }, tria6: { nodes: 6, vtk: CELL.TRIANGLE, corners: 3 },
  quad4: { nodes: 4, vtk: CELL.QUAD, corners: 4 }, quad8: { nodes: 8, vtk: CELL.QUAD, corners: 4 },
  tetra4: { nodes: 4, vtk: CELL.TETRA, corners: 4 }, tetra10: { nodes: 10, vtk: CELL.TETRA, corners: 4 },
  pyramid5: { nodes: 5, vtk: CELL.PYRAMID, corners: 5 }, pyramid13: { nodes: 13, vtk: CELL.PYRAMID, corners: 5 },
  penta6: { nodes: 6, vtk: CELL.WEDGE, corners: 6 }, penta15: { nodes: 15, vtk: CELL.WEDGE, corners: 6 },
  hexa8: { nodes: 8, vtk: CELL.HEXAHEDRON, corners: 8 }, hexa20: { nodes: 20, vtk: CELL.HEXAHEDRON, corners: 8 },
};
const elementKey = (type: string) => type.replace(/^g_/, '');

export interface EnsightPartLayout {
  id: number;
  name: string;
  nodes: number;
  /** Element blocks in file order; variable files repeat this order. */
  blocks: Array<{ type: string; count: number }>;
}
export interface EnsightGeometry { dataset: VtkDataSet; parts: EnsightPartLayout[]; little: boolean }

function detectEndian(r: BinReader, partOffset: number): void {
  const view = new DataView(r.bytes.buffer, r.bytes.byteOffset + partOffset, 4);
  const le = view.getInt32(0, true);
  r.little = le > 0 && le < 1e8;
}

/**
 * Parses a C-binary EnSight Gold geometry file. `include` limits which part names are materialised; skipped parts
 * are still scanned (their layout is needed to read variable files) but cost no memory.
 */
export function parseEnsightGeometry(bytes: Uint8Array, include?: (name: string) => boolean): EnsightGeometry {
  const r = new BinReader(bytes);
  const format = r.str();
  if (!/binary/i.test(format)) throw new VtkFormatError(`Only C Binary EnSight geometry is supported (found "${format || 'ASCII'}")`);
  if (/fortran/i.test(format)) throw new VtkFormatError('Fortran binary EnSight geometry is not supported');
  r.str(); r.str();
  const nodeIds = r.str().toLowerCase(); const elementIds = r.str().toLowerCase();
  const hasNodeIds = /given|ignore/.test(nodeIds); const hasElementIds = /given|ignore/.test(elementIds);
  if (r.peekStr().toLowerCase().startsWith('extents')) { r.str(); r.skip(24); }
  if (r.peekStr().toLowerCase() === 'part') detectEndian(r, r.pos + 80);
  const pieces: VtkPiece[] = []; const parts: EnsightPartLayout[] = [];
  while (!r.done) {
    const kw = r.str().toLowerCase();
    if (kw !== 'part') throw new VtkFormatError(`Expected "part", found "${kw}"`);
    const id = r.int(); const name = r.str();
    const coordKw = r.str().toLowerCase();
    if (coordKw.startsWith('block')) throw new VtkFormatError(`Structured EnSight part "${name}" is not supported`);
    const keep = !include || include(name);
    const nn = r.int();
    if (hasNodeIds) r.skip(nn * 4);
    let points: Float32Array | null = null;
    if (keep) { points = new Float32Array(nn * 3); for (let c = 0; c < 3; c++) r.floats(nn, points, 3, c); }
    else r.skip(nn * 12);
    const layout: EnsightPartLayout = { id, name, nodes: nn, blocks: [] };
    const types: number[] = []; const offs = new U32Builder(keep ? 1024 : 16); const conn = new U32Builder(keep ? 4096 : 16);
    offs.push(0);
    while (!r.done && r.peekStr().toLowerCase() !== 'part') {
      const type = r.str().toLowerCase(); const key = elementKey(type);
      const ne = r.int();
      layout.blocks.push({ type, count: ne });
      if (hasElementIds) r.skip(ne * 4);
      const fixed = ELEMENTS[key];
      if (fixed) {
        if (!keep) { r.skip(ne * fixed.nodes * 4); continue; }
        const ids = r.ints(ne * fixed.nodes);
        for (let e = 0; e < ne; e++) {
          for (let k = 0; k < fixed.corners; k++) conn.push(ids[e * fixed.nodes + k] - 1);
          offs.push(conn.length); types.push(fixed.vtk);
        }
      } else if (key === 'nsided') {
        const counts = r.ints(ne); let total = 0; for (const c of counts) total += c;
        if (!keep) { r.skip(total * 4); continue; }
        const ids = r.ints(total); let p = 0;
        for (let e = 0; e < ne; e++) { for (let k = 0; k < counts[e]; k++) conn.push(ids[p++] - 1); offs.push(conn.length); types.push(CELL.POLYGON); }
      } else if (key === 'nfaced') {
        const faceCounts = r.ints(ne); let faces = 0; for (const c of faceCounts) faces += c;
        const nodeCounts = r.ints(faces); let total = 0; for (const c of nodeCounts) total += c;
        if (!keep) { r.skip(total * 4); continue; }
        const ids = r.ints(total); let f = 0, p = 0;
        for (let e = 0; e < ne; e++) {
          conn.push(faceCounts[e]);
          for (let j = 0; j < faceCounts[e]; j++, f++) { conn.push(nodeCounts[f]); for (let k = 0; k < nodeCounts[f]; k++) conn.push(ids[p++] - 1); }
          offs.push(conn.length); types.push(CELL.POLYHEDRON);
        }
      } else throw new VtkFormatError(`Unsupported EnSight element type "${type}" in part "${name}"`);
    }
    parts.push(layout);
    if (keep && points) pieces.push({ name, points, cellTypes: Uint8Array.from(types), offsets: offs.finish(), connectivity: conn.finish(), pointData: [], cellData: [] });
  }
  return { dataset: { pieces }, parts, little: r.little };
}

const COMPONENTS = { scalar: 1, vector: 3, tensor: 6, tensor9: 9 } as const;

/**
 * Volume sampling of one part without materialising its topology: node coordinates plus one centroid per element
 * (corner-node average; polyhedra average their face nodes). Element order matches the variable files.
 */
export interface EnsightPartSamples {
  layout: EnsightGeometry;
  part: string;
  /** Interleaved node coordinates (for per-node variables). */
  nodes: Float32Array;
  /** Interleaved element centroids (for per-element variables). */
  centers: Float32Array;
}
export function ensightPartSamples(bytes: Uint8Array, partName: string): EnsightPartSamples {
  const r = new BinReader(bytes);
  const format = r.str();
  if (!/binary/i.test(format) || /fortran/i.test(format)) throw new VtkFormatError(`Only C Binary EnSight geometry is supported (found "${format || 'ASCII'}")`);
  r.str(); r.str();
  const hasNodeIds = /given|ignore/.test(r.str().toLowerCase()); const hasElementIds = /given|ignore/.test(r.str().toLowerCase());
  if (r.peekStr().toLowerCase().startsWith('extents')) { r.str(); r.skip(24); }
  if (r.peekStr().toLowerCase() === 'part') detectEndian(r, r.pos + 80);
  const parts: EnsightPartLayout[] = [];
  let nodes: Float32Array | null = null; let centers: Float32Array | null = null;
  while (!r.done) {
    if (r.str().toLowerCase() !== 'part') throw new VtkFormatError('Expected "part"');
    const id = r.int(); const name = r.str();
    if (r.str().toLowerCase().startsWith('block')) throw new VtkFormatError(`Structured EnSight part "${name}" is not supported`);
    const keep = name === partName;
    const nn = r.int();
    if (hasNodeIds) r.skip(nn * 4);
    let xyz: Float32Array | null = null;
    if (keep) { xyz = new Float32Array(nn * 3); for (let c = 0; c < 3; c++) r.floats(nn, xyz, 3, c); }
    else r.skip(nn * 12);
    const layout: EnsightPartLayout = { id, name, nodes: nn, blocks: [] };
    const chunks: Float32Array[] = [];
    while (!r.done && r.peekStr().toLowerCase() !== 'part') {
      const type = r.str().toLowerCase(); const key = elementKey(type);
      const ne = r.int();
      layout.blocks.push({ type, count: ne });
      if (hasElementIds) r.skip(ne * 4);
      const fixed = ELEMENTS[key];
      const out = keep ? new Float32Array(ne * 3) : null;
      const add = (e: number, node: number, weight: number) => {
        const s = (node - 1) * 3; out![e * 3] += xyz![s] * weight; out![e * 3 + 1] += xyz![s + 1] * weight; out![e * 3 + 2] += xyz![s + 2] * weight;
      };
      if (fixed) {
        if (!keep) { r.skip(ne * fixed.nodes * 4); continue; }
        const ids = r.ints(ne * fixed.nodes); const w = 1 / fixed.corners;
        for (let e = 0; e < ne; e++) for (let k = 0; k < fixed.corners; k++) add(e, ids[e * fixed.nodes + k], w);
      } else if (key === 'nsided') {
        const counts = r.ints(ne); let total = 0; for (const c of counts) total += c;
        if (!keep) { r.skip(total * 4); continue; }
        const ids = r.ints(total); let p = 0;
        for (let e = 0; e < ne; e++) { const w = 1 / counts[e]; for (let k = 0; k < counts[e]; k++) add(e, ids[p++], w); }
      } else if (key === 'nfaced') {
        const faceCounts = r.ints(ne); let faces = 0; for (const c of faceCounts) faces += c;
        const nodeCounts = r.ints(faces); let total = 0; for (const c of nodeCounts) total += c;
        if (!keep) { r.skip(total * 4); continue; }
        const ids = r.ints(total); let f = 0, p = 0;
        for (let e = 0; e < ne; e++) {
          let n = 0; for (let j = 0; j < faceCounts[e]; j++) n += nodeCounts[f + j];
          for (let j = 0; j < faceCounts[e]; j++, f++) for (let k = 0; k < nodeCounts[f]; k++) add(e, ids[p++], 1 / n);
        }
      } else throw new VtkFormatError(`Unsupported EnSight element type "${type}" in part "${name}"`);
      if (out) chunks.push(out);
    }
    parts.push(layout);
    if (keep && xyz) {
      nodes = xyz;
      centers = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let offset = 0; for (const chunk of chunks) { centers.set(chunk, offset); offset += chunk.length; }
    }
  }
  if (!nodes || !centers) throw new VtkFormatError(`Part "${partName}" not found (available: ${parts.map(p => p.name).join(', ')})`, 'E_INVALID_ARGUMENT');
  const piece: VtkPiece = { name: partName, points: new Float32Array(0), cellTypes: new Uint8Array(0), offsets: new Uint32Array(0), connectivity: new Uint32Array(0), pointData: [], cellData: [] };
  return { layout: { dataset: { pieces: [piece] }, parts, little: r.little }, part: partName, nodes, centers };
}

/** Reads one variable file and attaches it to the matching (materialised) pieces. */
export function readEnsightVariable(bytes: Uint8Array, variable: EnsightVariable, geometry: EnsightGeometry): void {
  const r = new BinReader(bytes); r.little = geometry.little;
  r.str();
  const components = COMPONENTS[variable.kind];
  const byId = new Map(geometry.parts.map(part => [part.id, part]));
  const pieces = new Map(geometry.dataset.pieces.map(piece => [piece.name, piece]));
  while (!r.done) {
    const kw = r.str().toLowerCase();
    if (kw !== 'part') throw new VtkFormatError(`Variable ${variable.name}: expected "part", found "${kw}"`);
    const part = byId.get(r.int());
    if (!part) throw new VtkFormatError(`Variable ${variable.name} references an unknown part`);
    const piece = pieces.get(part.name);
    if (variable.association === 'node') {
      r.str(); // coordinates
      if (!piece) { r.skip(part.nodes * components * 4); continue; }
      const data = new Float32Array(part.nodes * components);
      for (let c = 0; c < components; c++) r.floats(part.nodes, data, components, c);
      piece.pointData.push({ name: variable.name, components, data });
      continue;
    }
    const total = part.blocks.reduce((sum, block) => sum + block.count, 0);
    const data = piece ? new Float32Array(total * components).fill(NaN) : null;
    // Blocks may be omitted in a variable file; match them by element type.
    const starts = new Map<string, { start: number; count: number }>();
    let acc = 0; for (const block of part.blocks) { starts.set(block.type, { start: acc, count: block.count }); acc += block.count; }
    while (!r.done && r.peekStr().toLowerCase() !== 'part') {
      const type = r.str().toLowerCase();
      const block = starts.get(type);
      if (!block) throw new VtkFormatError(`Variable ${variable.name}: element type ${type} not in part ${part.name}`);
      if (!data) { r.skip(block.count * components * 4); continue; }
      for (let c = 0; c < components; c++) r.floats(block.count, data, components, block.start * components + c);
    }
    if (piece && data) piece.cellData.push({ name: variable.name, components, data } satisfies VtkArray);
  }
}

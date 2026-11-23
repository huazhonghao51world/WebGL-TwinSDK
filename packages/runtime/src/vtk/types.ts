/**
 * In-memory simulation data model shared by every reader (VTK legacy, EnSight Gold, …). It follows the VTK
 * unstructured-grid layout: one or more pieces (EnSight parts), each with points, cells and attribute arrays.
 */
export interface VtkArray {
  name: string;
  /** 1 = scalar, 3 = vector, 9 = tensor … */
  components: number;
  /** Tuple-major values (`data[tuple * components + component]`). */
  data: Float32Array;
}

export interface VtkPiece {
  name: string;
  /** xyz triplets. */
  points: Float32Array;
  /** VTK cell type ids (5 triangle, 9 quad, 10 tetra, 12 hexahedron, 42 polyhedron …). */
  cellTypes: Uint8Array;
  /** `cellTypes.length + 1` offsets into `connectivity`. */
  offsets: Uint32Array;
  /** Point ids; polyhedra store `[faceCount, n0, ids…, n1, ids…]`. */
  connectivity: Uint32Array;
  pointData: VtkArray[];
  cellData: VtkArray[];
}

export interface VtkDataSet {
  pieces: VtkPiece[];
}

export interface VtkFieldInfo {
  name: string;
  components: number;
  /** Where the values live in the source data. Cell data is averaged to points for display. */
  association: 'point' | 'cell';
  /** Range of the displayed value (magnitude for vectors) over the loaded frame. */
  range: [number, number];
}

export const CELL = {
  VERTEX: 1, POLY_VERTEX: 2, LINE: 3, POLY_LINE: 4, TRIANGLE: 5, TRIANGLE_STRIP: 6, POLYGON: 7, PIXEL: 8, QUAD: 9,
  TETRA: 10, VOXEL: 11, HEXAHEDRON: 12, WEDGE: 13, PYRAMID: 14,
  QUADRATIC_EDGE: 21, QUADRATIC_TRIANGLE: 22, QUADRATIC_QUAD: 23, QUADRATIC_TETRA: 24, QUADRATIC_HEXAHEDRON: 25,
  QUADRATIC_WEDGE: 26, QUADRATIC_PYRAMID: 27, POLYHEDRON: 42,
} as const;

/** Growable typed-array builder used by the readers. */
export class U32Builder {
  private buffer: Uint32Array;
  length = 0;
  constructor(capacity = 1024) { this.buffer = new Uint32Array(Math.max(16, capacity)); }
  push(value: number): void {
    if (this.length === this.buffer.length) { const next = new Uint32Array(this.buffer.length * 2); next.set(this.buffer); this.buffer = next; }
    this.buffer[this.length++] = value;
  }
  finish(): Uint32Array { return this.buffer.slice(0, this.length); }
}

export type VtkErrorCode = 'E_UNSUPPORTED_ASSET' | 'E_NOT_FOUND' | 'E_UPSTREAM' | 'E_INVALID_ARGUMENT' | 'E_PERMISSION_DENIED' | 'E_AUTH_REQUIRED' | 'E_CAPABILITY_UNAVAILABLE';
export class VtkFormatError extends Error {
  constructor(message: string, readonly code: VtkErrorCode = 'E_UNSUPPORTED_ASSET') {
    super(message); this.name = 'VtkFormatError';
  }
}

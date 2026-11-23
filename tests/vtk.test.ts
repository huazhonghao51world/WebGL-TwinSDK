import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseVtkLegacy } from '../packages/runtime/src/vtk/legacy';
import { parseEnsightCase, parseEnsightGeometry, readEnsightVariable, ensightFileName, ensightPartSamples } from '../packages/runtime/src/vtk/ensight';
import { buildVolume, decodeVolume, encodeVolume, voxelize } from '../packages/runtime/src/vtk/volume';
import { extractSurface, listFields, surfaceValues, valueRange } from '../packages/runtime/src/vtk/surface';
import { configureVtkLoader, filePath, joinUrl, openSource, resolveUrl } from '../packages/runtime/src/vtk/loader';
import { EntitySchemas } from '../packages/runtime/src/entity/schema';
import { createEntity, Vtk } from '../packages/runtime/src/entity/entity';

const FIXTURE = path.resolve(__dirname, 'fixtures/vtk/bracket_stress.vtk');
const ENSIGHT_CASE = process.env.TWIN_ENSIGHT_CASE
  || 'E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/nozzle_nointake/cases/ma3/nozzle_ma3_test.case';

const ASCII_HEX = `# vtk DataFile Version 3.0
cube
ASCII
DATASET UNSTRUCTURED_GRID
POINTS 8 float
0 0 0  1 0 0  1 1 0  0 1 0
0 0 1  1 0 1  1 1 1  0 1 1
CELLS 1 9
8 0 1 2 3 4 5 6 7
CELL_TYPES 1
12
POINT_DATA 8
SCALARS temp float 1
LOOKUP_TABLE default
0 1 2 3 4 5 6 7
VECTORS U float
1 0 0 1 0 0 1 0 0 1 0 0 0 3 4 0 3 4 0 3 4 0 3 4
CELL_DATA 1
SCALARS id int
LOOKUP_TABLE default
42
`;

/* ---------------------------------------------------------- EnSight writer */
function str80(text: string): Buffer { const b = Buffer.alloc(80); b.write(text, 'latin1'); return b; }
function ints(values: number[]): Buffer { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeInt32LE(v, i * 4)); return b; }
function floats(values: number[]): Buffer { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; }
/** Part 1: two tetras sharing a face (volume). Part 2: one quad wall. */
function ensightGeometry(): Buffer {
  const xs = [0, 1, 0, 0, 1], ys = [0, 0, 1, 0, 1], zs = [0, 0, 0, 1, 1];
  return Buffer.concat([
    str80('C Binary'), str80('desc 1'), str80('desc 2'), str80('node id assign'), str80('element id assign'),
    str80('part'), ints([1]), str80('internalMesh'), str80('coordinates'), ints([5]), floats(xs), floats(ys), floats(zs),
    str80('tetra4'), ints([2]), ints([1, 2, 3, 4, 2, 3, 4, 5]),
    str80('part'), ints([2]), str80('wall'), str80('coordinates'), ints([4]), floats([0, 1, 1, 0]), floats([0, 0, 1, 1]), floats([0, 0, 0, 0]),
    str80('quad4'), ints([1]), ints([1, 2, 3, 4]),
  ]);
}
function ensightScalar(): Buffer {
  return Buffer.concat([str80('p'), str80('part'), ints([1]), str80('tetra4'), floats([10, 20]), str80('part'), ints([2]), str80('quad4'), floats([7])]);
}
function ensightVector(): Buffer {
  // component-major per block: x[ne], y[ne], z[ne]
  return Buffer.concat([str80('U'), str80('part'), ints([1]), str80('tetra4'), floats([3, 0]), floats([4, 0]), floats([0, 2]), str80('part'), ints([2]), str80('quad4'), floats([1]), floats([0]), floats([0])]);
}
const CASE_TEXT = `FORMAT
type: ensight gold

GEOMETRY
model:          data/constant/geometry

VARIABLE
scalar per element: 1  p               data/********/p
vector per element: 1  U               data/********/U

TIME
time set:               1
number of steps:        2
filename numbers:
 100 200
time values:
 0.5 1.0
# end
`;

describe('VTK legacy reader', () => {
  it('reads the binary 5.1 Abaqus fixture (tetra, POINT_DATA + FIELD arrays)', () => {
    const dataset = parseVtkLegacy(readFileSync(FIXTURE));
    const [piece] = dataset.pieces;
    expect(piece.points.length / 3).toBe(2113);
    expect(piece.cellTypes.length).toBe(9277);
    expect(new Set(piece.cellTypes)).toEqual(new Set([10]));
    expect(piece.offsets.length).toBe(9278);
    expect(piece.pointData.map(a => a.name)).toEqual(['mises', 'max_principal', 'mid_principal', 'min_principal', 'S11', 'S22', 'S33', 'S12', 'S13', 'S23', 'U_magnitude', 'U1', 'U2', 'U3']);
    const fields = listFields(dataset);
    const mises = fields.find(f => f.name === 'mises')!;
    expect(mises.range[0]).toBeGreaterThan(0);
    expect(mises.range[1]).toBeCloseTo(6.3348e-19, 22);
    const surface = extractSurface(piece);
    expect(surface.indices.length % 3).toBe(0);
    expect(surface.indices.length / 3).toBeGreaterThan(100);
    expect(surface.pointIds.length).toBeLessThanOrEqual(2113);
    const values = surfaceValues(piece, surface, 'mises', 'magnitude')!;
    expect(values.length).toBe(surface.pointIds.length);
    const [min, max] = valueRange(values);
    expect(min).toBeGreaterThanOrEqual(mises.range[0]);
    expect(max).toBeLessThanOrEqual(mises.range[1]);
  });

  it('reads ASCII legacy layout with vectors and cell data; a hexahedron surface is 6 quads = 12 triangles', () => {
    const { pieces: [piece] } = parseVtkLegacy(new TextEncoder().encode(ASCII_HEX));
    expect(piece.cellTypes).toEqual(Uint8Array.from([12]));
    const surface = extractSurface(piece);
    expect(surface.indices.length / 3).toBe(12);
    expect(surface.pointIds.length).toBe(8);
    expect(Array.from(surfaceValues(piece, surface, 'U', 'magnitude')!).sort()).toEqual([1, 1, 1, 1, 5, 5, 5, 5]);
    expect(Array.from(surfaceValues(piece, surface, 'U', 1)!).filter(v => v === 3)).toHaveLength(4);
    expect(Array.from(surfaceValues(piece, surface, 'id', 'magnitude')!)).toEqual(new Array(8).fill(42));
    expect(surfaceValues(piece, surface, 'missing', 'magnitude')).toBeNull();
  });

  it('generates cells for STRUCTURED_POINTS and reads POLYDATA polygons', () => {
    const grid = parseVtkLegacy(new TextEncoder().encode('# vtk DataFile Version 2.0\ng\nASCII\nDATASET STRUCTURED_POINTS\nDIMENSIONS 3 2 2\nORIGIN 0 0 0\nSPACING 1 1 1\n'));
    expect(grid.pieces[0].cellTypes.length).toBe(2);
    expect(extractSurface(grid.pieces[0]).indices.length / 3).toBe(20); // 2 hexes: 12 + 12 − 2 shared triangles × 2
    const slab = parseVtkLegacy(new TextEncoder().encode('# vtk DataFile Version 2.0\ng\nASCII\nDATASET STRUCTURED_POINTS\nDIMENSIONS 3 1 2\nORIGIN 0 0 0\nSPACING 1 1 1\n'));
    expect(Array.from(slab.pieces[0].cellTypes)).toEqual([9, 9]);
    const poly = parseVtkLegacy(new TextEncoder().encode('# vtk DataFile Version 2.0\np\nASCII\nDATASET POLYDATA\nPOINTS 4 float\n0 0 0 1 0 0 1 1 0 0 1 0\nPOLYGONS 1 5\n4 0 1 2 3\n'));
    expect(extractSurface(poly.pieces[0]).indices.length).toBe(6);
  });

  it('rejects unknown files with a clear error', () => {
    expect(() => parseVtkLegacy(new TextEncoder().encode('hello'))).toThrow(/Not a VTK legacy file/);
    expect(() => parseVtkLegacy(new TextEncoder().encode('# vtk DataFile Version 2.0\nx\nASCII\nDATASET FOO\n'))).toThrow(/Unsupported DATASET FOO/);
  });
});

describe('EnSight Gold reader', () => {
  it('parses the OpenFOAM case file (variables, time sets, wildcards)', () => {
    const description = parseEnsightCase(CASE_TEXT);
    expect(description.geometry).toEqual({ file: 'data/constant/geometry', timeSet: null });
    expect(description.variables.map(v => [v.name, v.kind, v.association, v.timeSet])).toEqual([['p', 'scalar', 'element', 1], ['U', 'vector', 'element', 1]]);
    expect(description.timeSets[0]).toEqual({ id: 1, values: [0.5, 1], fileNumbers: [100, 200] });
    expect(ensightFileName('data/********/p', 100)).toBe('data/00000100/p');
  });

  it('reads binary geometry + element variables and extracts the boundary', () => {
    const geometry = parseEnsightGeometry(ensightGeometry());
    expect(geometry.parts.map(p => [p.name, p.nodes, p.blocks])).toEqual([['internalMesh', 5, [{ type: 'tetra4', count: 2 }]], ['wall', 4, [{ type: 'quad4', count: 1 }]]]);
    readEnsightVariable(ensightScalar(), { kind: 'scalar', association: 'element', name: 'p', file: '', timeSet: 1 }, geometry);
    readEnsightVariable(ensightVector(), { kind: 'vector', association: 'element', name: 'U', file: '', timeSet: 1 }, geometry);
    const [volume, wall] = geometry.dataset.pieces;
    expect(Array.from(volume.cellData[0].data)).toEqual([10, 20]);
    expect(Array.from(volume.cellData[1].data)).toEqual([3, 4, 0, 0, 0, 2]);
    const surface = extractSurface(volume);
    expect(surface.indices.length / 3).toBe(6); // 8 faces − 2 shared
    const p = surfaceValues(volume, surface, 'p', 'magnitude')!;
    // Point 0 only touches tetra 1 (10); points shared by both tetras average to 15.
    expect(p[surface.pointIds.indexOf(0)]).toBe(10);
    expect(p[surface.pointIds.indexOf(1)]).toBe(15);
    expect(surfaceValues(volume, surface, 'U', 'magnitude')![surface.pointIds.indexOf(0)]).toBe(5);
    expect(extractSurface(wall).indices.length).toBe(6);
  });

  it('skips parts that are filtered out but keeps their layout for variables', () => {
    const geometry = parseEnsightGeometry(ensightGeometry(), name => name === 'wall');
    expect(geometry.dataset.pieces.map(p => p.name)).toEqual(['wall']);
    readEnsightVariable(ensightScalar(), { kind: 'scalar', association: 'element', name: 'p', file: '', timeSet: 1 }, geometry);
    expect(Array.from(geometry.dataset.pieces[0].cellData[0].data)).toEqual([7]);
  });

  it.runIf(existsSync(ENSIGHT_CASE))('reads the real OpenFOAM nozzle case wall parts', async () => {
    const root = path.dirname(ENSIGHT_CASE);
    const description = parseEnsightCase(readFileSync(ENSIGHT_CASE, 'utf8'));
    const geometry = parseEnsightGeometry(readFileSync(path.join(root, description.geometry.file)), name => name.startsWith('cabin_'));
    expect(geometry.parts).toHaveLength(7);
    expect(geometry.dataset.pieces.map(p => p.name)).toEqual(['cabin_outlet', 'cabin_tube02', 'cabin_tube01', 'cabin_box', 'cabin_inlet']);
    const mach = description.variables.find(v => v.name === 'Mach')!;
    const fileNumber = description.timeSets[0].fileNumbers[0];
    readEnsightVariable(readFileSync(path.join(root, ensightFileName(mach.file, fileNumber))), mach, geometry);
    const box = geometry.dataset.pieces.find(p => p.name === 'cabin_box')!;
    const surface = extractSurface(box);
    const [min, max] = valueRange(surfaceValues(box, surface, 'Mach', 'magnitude')!);
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThan(10);
  }, 120000);
});

describe('Vtk source loader', () => {
  it('maps file:// URLs to the platform file endpoint and joins relative paths', () => {
    configureVtkLoader({ fileEndpoint: 'http://127.0.0.1:5184/api/files' });
    expect(filePath('file:///E:/sim/a.vtk')).toBe('E:/sim/a.vtk');
    expect(filePath('file://E:\\sim\\a b.vtk')).toBe('E:/sim/a b.vtk');
    expect(resolveUrl('file://E:/sim/a.vtk')).toBe('http://127.0.0.1:5184/api/files?path=E%3A%2Fsim%2Fa.vtk');
    expect(resolveUrl('https://x/a.vtk')).toBe('https://x/a.vtk');
    expect(joinUrl('file://E:/sim/set/dataset.json', 'cases/ma3/r.case')).toBe('file://E:/sim/set/cases/ma3/r.case');
    expect(joinUrl('https://h/a/dataset.json', '../b/r.vtk')).toBe('https://h/b/r.vtk');
    configureVtkLoader({ fileEndpoint: '/api/files' });
  });

  it('opens dataset.json → EnSight case, loads only requested fields lazily, and supports frames', async () => {
    const files: Record<string, Uint8Array> = {
      'https://h/set/dataset.json': new TextEncoder().encode(JSON.stringify({
        specVersion: '0.1', format: 'ensight-gold', unit: 'mm', upAxis: 'Z', defaultCase: 'b', defaultField: 'p',
        parts: { internalMesh: { role: 'volume' }, wall: { role: 'wall' } },
        cases: [{ id: 'a', entry: 'cases/a/r.case' }, { id: 'b', entry: 'cases/b/r.case' }],
      })),
      'https://h/set/cases/b/r.case': new TextEncoder().encode(CASE_TEXT),
      'https://h/set/cases/b/data/constant/geometry': ensightGeometry(),
      'https://h/set/cases/b/data/00000100/p': ensightScalar(),
      'https://h/set/cases/b/data/00000200/p': ensightScalar(),
      'https://h/set/cases/b/data/00000100/U': ensightVector(),
    };
    const requested: string[] = [];
    configureVtkLoader({ fetch: (async (url: string) => {
      requested.push(url);
      const body = files[url];
      return body ? new Response(body) : new Response('{"message":"missing"}', { status: 404 });
    }) as typeof fetch });
    try {
      const source = await openSource({ url: 'https://h/set/dataset.json', format: 'auto', headers: {} });
      expect(source.caseId).toBe('b');
      expect(source.frameCount).toBe(2);
      expect(source.times).toEqual([0.5, 1]);
      expect(source.declaredFields).toEqual(['p', 'U']);
      const frame = await source.loadFrame(1, ['p']);
      // Volume is hidden when wall parts exist.
      expect(frame.pieces.map(p => p.name)).toEqual(['wall']);
      expect(requested.some(url => url.endsWith('/U'))).toBe(false);
      expect(requested).toContain('https://h/set/cases/b/data/00000200/p');
      await source.addFields(0, await source.loadFrame(0, []), ['U']);
      expect(requested).toContain('https://h/set/cases/b/data/00000100/U');
      await expect(openSource({ url: 'https://h/set/dataset.json', format: 'auto', caseId: 'zzz', headers: {} })).rejects.toThrow(/Case zzz not found/);
      const missing = await openSource({ url: 'https://h/none.vtk', format: 'auto', headers: {} });
      await expect(missing.loadFrame(0)).rejects.toThrow(/HTTP 404 missing/);
      await expect(openSource({ url: 'https://h/x.vtu', format: 'auto', headers: {} })).rejects.toThrow(/not supported yet/);
    } finally { configureVtkLoader({ fetch: undefined }); }
  });

  it('treats VTK frames as an animation', async () => {
    configureVtkLoader({ fetch: (async () => new Response(new TextEncoder().encode(ASCII_HEX))) as unknown as typeof fetch });
    try {
      const source = await openSource({ url: 'https://h/f0.vtk', format: 'auto', frames: ['https://h/f0.vtk', 'https://h/f1.vtk', 'https://h/f2.vtk'], headers: {} });
      expect(source.frameCount).toBe(3);
      expect((await source.loadFrame(2)).pieces[0].cellTypes.length).toBe(1);
    } finally { configureVtkLoader({ fetch: undefined }); }
  });
});

describe('Vtk volume (point cloud + velocity grid)', () => {
  it('voxelizes samples, averages fields per voxel, thins to the target and round-trips the binary payload', () => {
    // 1000 samples on a 10×10×10 lattice, velocity = (1, 0, 0) and T = x.
    const n = 1000; const positions = new Float32Array(n * 3); const T = new Float32Array(n); const U = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const x = i % 10, y = Math.floor(i / 10) % 10, z = Math.floor(i / 100); positions.set([x, y, z], i * 3); T[i] = x; U[i * 3] = 1; }
    const volume = voxelize('box', positions, [{ name: 'T', components: 1, data: T }, { name: 'U', components: 3, data: U }], { points: 200 });
    expect(volume.count).toBeLessThanOrEqual(200);
    expect(volume.count).toBeGreaterThan(150);
    expect(volume.fields.map(f => f.name)).toEqual(['T', 'U']);
    expect(volume.fields[0].range[0]).toBeGreaterThanOrEqual(0);
    expect(volume.fields[0].range[1]).toBeLessThanOrEqual(9);
    expect(volume.velocity!.name).toBe('U');
    expect(volume.velocity!.maxSpeed).toBeCloseTo(1, 5);
    const decoded = decodeVolume(encodeVolume(volume));
    expect(decoded.count).toBe(volume.count);
    expect(Array.from(decoded.positions)).toEqual(Array.from(volume.positions));
    expect(Array.from(decoded.fields[1].data)).toEqual(Array.from(volume.fields[1].data));
    expect(decoded.velocity!.data.length).toBe(volume.grid.dims[0] * volume.grid.dims[1] * volume.grid.dims[2] * 3);
    expect(() => decodeVolume(new Uint8Array(16))).toThrow(/Not a Twin volume/);
    expect(() => voxelize('box', positions, [], { points: 10, velocity: 'nope' })).toThrow(/Velocity field nope/);
  });

  it('samples EnSight element centroids for a volume part without building its topology', () => {
    const samples = ensightPartSamples(ensightGeometry(), 'internalMesh');
    expect(samples.nodes.length).toBe(15);
    expect(Array.from(samples.centers.subarray(0, 3)).map(v => +v.toFixed(3))).toEqual([0.25, 0.25, 0.25]);
    readEnsightVariable(ensightVector(), { kind: 'vector', association: 'element', name: 'U', file: '', timeSet: 1 }, samples.layout);
    expect(Array.from(samples.layout.dataset.pieces[0].cellData[0].data)).toEqual([3, 4, 0, 0, 0, 2]);
    expect(() => ensightPartSamples(ensightGeometry(), 'nope')).toThrow(/Part "nope" not found/);
  });

  it('builds a volume from the VTK fixture through the pipeline', async () => {
    const volume = await buildVolume({ url: 'file:///fixture.vtk', points: 500 }, async () => new Uint8Array(readFileSync(FIXTURE)));
    expect(volume.samples).toBe(2113);
    expect(volume.count).toBeLessThanOrEqual(500);
    expect(volume.fields.length).toBe(14);
    expect(volume.velocity).toBeNull();
  });

  it.runIf(existsSync(ENSIGHT_CASE))('builds the real nozzle volume (internalMesh ≈ 8.8M cells)', async () => {
    const root = path.dirname(ENSIGHT_CASE).replace(/\\/g, '/');
    const volume = await buildVolume({ url: `file:///${root}/${path.basename(ENSIGHT_CASE)}`, points: 100000, fields: ['Mach'] },
      async url => new Uint8Array(readFileSync(decodeURI(url.replace('file:///', '')))));
    expect(volume.part).toBe('internalMesh');
    expect(volume.samples).toBeGreaterThan(8_000_000);
    expect(volume.fields.map(f => f.name)).toEqual(['Mach']);
    expect(volume.velocity!.name).toBe('U');
    expect(volume.velocity!.maxSpeed).toBeGreaterThan(100);
  }, 120000);
});

describe('Vtk entity schema', () => {
  it('applies defaults and validates options', () => {
    const data = EntitySchemas.Vtk.parse({ source: { url: 'file://E:/a/dataset.json' } });
    expect(data.source.format).toBe('auto');
    expect(data.placement.anchor).toBe('origin');
    expect(data.vtkStyle).toMatchObject({ component: 'magnitude', colorMap: 'jet', range: 'auto', opacity: 1, legend: { visible: true, position: 'right' } });
    expect(data.vtkPlayer).toEqual({ frame: 0, playing: false, fps: 5, loop: true });
    expect(data.vtkVolume).toMatchObject({ enabled: false, mode: 'both', points: 300000, particles: { count: 20000, color: 'speed' } });
    expect(EntitySchemas.Vtk.safeParse({ source: { url: 'x.vtk' }, vtkVolume: { points: 10 } }).success).toBe(false);
    expect(EntitySchemas.Vtk.safeParse({ source: { url: 'x.vtk' }, vtkStyle: { range: [5, 1] } }).success).toBe(false);
    expect(EntitySchemas.Vtk.safeParse({ source: { url: 'x.vtk' }, vtkStyle: { colorMap: 'hot' } }).success).toBe(false);
    expect(EntitySchemas.Vtk.safeParse({ source: { url: 'x.vtk' }, placement: { unit: 0.001, upAxis: 'Z', mirror: { axis: 'Y' } } }).success).toBe(true);
    expect(EntitySchemas.Vtk.safeParse({ source: {} }).success).toBe(false);
    expect(createEntity({ type: 'Vtk', source: { url: 'x.vtk' } })).toBeInstanceOf(Vtk);
  });
});

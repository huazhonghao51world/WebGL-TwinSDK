import { parseVtkLegacy } from './legacy.js';
import { ensightFileName, parseEnsightCase, parseEnsightGeometry, readEnsightVariable, type EnsightCase, type EnsightGeometry } from './ensight.js';
import { VtkFormatError, type VtkDataSet, type VtkErrorCode, type VtkPiece } from './types.js';

export interface VtkLoaderOptions {
  /**
   * Platform endpoint that serves whitelisted local files; `file://` URLs are fetched as `<fileEndpoint>?path=<path>`.
   * Default `/api/files` (same origin). Example: `http://127.0.0.1:5184/api/files`.
   */
  fileEndpoint?: string;
  /** Platform endpoint that builds volume point clouds, default `/api/vtk/volume`. */
  volumeEndpoint?: string;
  /** Fetch credentials mode, default `include` so the platform session cookie is sent. */
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
}
const config: Required<Omit<VtkLoaderOptions, 'fetch'>> & { fetch?: typeof fetch } = { fileEndpoint: '/api/files', volumeEndpoint: '/api/vtk/volume', credentials: 'include' };
export function configureVtkLoader(options: VtkLoaderOptions): void { Object.assign(config, options); }

/** Requests the platform-built volume for a source; relative http URLs are made absolute so the server can fetch them. */
export async function fetchVolumeBytes(request: { url: string; caseId?: string; part?: string; points: number; velocity?: string }): Promise<Uint8Array> {
  let url = request.url;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && typeof location !== 'undefined') url = new URL(url, location.href).toString();
  const query = new URLSearchParams({ url, points: String(request.points) });
  if (request.caseId) query.set('case', request.caseId);
  if (request.part) query.set('part', request.part);
  if (request.velocity) query.set('velocity', request.velocity);
  const response = await (config.fetch || fetch)(`${config.volumeEndpoint}?${query}`, { credentials: config.credentials });
  if (!response.ok) {
    let body: { message?: string; code?: string } = {};
    try { body = await response.json(); } catch { /* not JSON */ }
    const code = body.code && /^E_[A-Z_]+$/.test(body.code) ? body.code as VtkErrorCode : 'E_UPSTREAM';
    throw new VtkFormatError(`Volume build failed: HTTP ${response.status}${body.message ? ` ${body.message}` : ''}`, code);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** `file:///E:/a`, `file://E:/a`, `file://E:\a` → `E:/a`; `file:///srv/a` → `/srv/a`. */
export function filePath(url: string): string {
  let path = decodeURI(url.replace(/^file:\/\//i, '')).replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:\//.test(path)) path = path.slice(1);
  return path;
}
export function resolveUrl(url: string): string {
  if (/^file:/i.test(url)) return `${config.fileEndpoint}?path=${encodeURIComponent(filePath(url))}`;
  return url;
}
/** Resolves `relative` against the directory of `base`, for http(s), file:// and plain paths. */
export function joinUrl(base: string, relative: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(relative) || /^[a-zA-Z]:[\\/]/.test(relative)) return relative;
  if (/^https?:/i.test(base)) return new URL(relative, base).toString();
  const normalized = base.replace(/\\/g, '/');
  const parts = normalized.slice(0, normalized.lastIndexOf('/')).split('/');
  for (const segment of relative.replace(/\\/g, '/').split('/')) {
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  return parts.join('/');
}

export async function fetchBytes(url: string, headers: Record<string, string> = {}): Promise<Uint8Array> {
  const request = config.fetch || fetch;
  const response = await request(resolveUrl(url), { headers, credentials: /^file:/i.test(url) ? config.credentials : 'same-origin' });
  if (!response.ok) {
    let detail = ''; let code: VtkErrorCode | undefined;
    try {
      const body = await response.json() as { message?: string; code?: string };
      detail = body.message || '';
      if (body.code && (PASS_THROUGH as readonly string[]).includes(body.code)) code = body.code as VtkErrorCode;
    } catch { /* body is not JSON */ }
    code ??= response.status === 404 ? 'E_NOT_FOUND' : response.status === 403 ? 'E_PERMISSION_DENIED' : response.status === 401 ? 'E_AUTH_REQUIRED' : 'E_UPSTREAM';
    throw new VtkFormatError(`Failed to load ${url}: HTTP ${response.status}${detail ? ` ${detail}` : ''}`, code);
  }
  return new Uint8Array(await response.arrayBuffer());
}
/** Platform error codes (file whitelist) that are meaningful to the caller as-is. */
const PASS_THROUGH = ['E_NOT_FOUND', 'E_PERMISSION_DENIED', 'E_AUTH_REQUIRED', 'E_CAPABILITY_UNAVAILABLE', 'E_INVALID_ARGUMENT'] as const;
async function fetchText(url: string, headers: Record<string, string>): Promise<string> { return new TextDecoder().decode(await fetchBytes(url, headers)); }

/** dataset.json (仿真数据交付规范 v0.1). */
export interface VtkManifest {
  specVersion?: string;
  name?: string;
  format?: string;
  unit?: 'mm' | 'cm' | 'm' | 'inch';
  upAxis?: 'X' | 'Y' | 'Z';
  symmetry?: { plane: 'X' | 'Y' | 'Z'; value?: number; mirror?: boolean };
  defaultCase?: string;
  defaultField?: string;
  parts?: Record<string, { label?: string; role?: 'volume' | 'wall' | 'inlet' | 'outlet' | 'symmetry' | 'other' }>;
  fields?: Record<string, { label?: string; unit?: string; kind?: string; range?: [number, number] }>;
  cases: Array<{ id: string; label?: string; entry: string; params?: Record<string, unknown> }>;
}

export interface VtkSourceSpec {
  url: string;
  format: 'auto' | 'vtk' | 'ensight' | 'dataset';
  caseId?: string;
  frames?: string[];
  times?: number[];
  parts?: string[];
  headers: Record<string, string>;
}

export interface OpenedSource {
  manifest: VtkManifest | null;
  caseId: string | null;
  frameCount: number;
  times: number[];
  /** Field names declared by the source before any data is read (EnSight); empty when only known after loading. */
  declaredFields: string[];
  /** Loads one frame. `fields` limits which variables are read when the format stores them separately. */
  loadFrame(index: number, fields?: string[]): Promise<VtkDataSet>;
  /** Adds variables missing from an already loaded frame (no-op for formats that load everything at once). */
  addFields(index: number, dataset: VtkDataSet, fields: string[]): Promise<void>;
}

function detectFormat(url: string): 'vtk' | 'ensight' | 'dataset' {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.json')) return 'dataset';
  if (path.endsWith('.case') || path.endsWith('.encas')) return 'ensight';
  if (/\.(vtu|vtp|vts|vtr|vti|pvd|vtm)$/.test(path)) throw new VtkFormatError(`VTK XML (${path.slice(path.lastIndexOf('.'))}) is not supported yet; export legacy .vtk`);
  return 'vtk';
}

export async function openSource(spec: VtkSourceSpec): Promise<OpenedSource> {
  const format = spec.format === 'auto' ? detectFormat(spec.url) : spec.format;
  if (format === 'dataset') {
    const manifest = JSON.parse(await fetchText(spec.url, spec.headers)) as VtkManifest;
    if (!Array.isArray(manifest.cases) || !manifest.cases.length) throw new VtkFormatError('dataset.json has no cases');
    const caseId = spec.caseId || manifest.defaultCase || manifest.cases[0].id;
    const entry = manifest.cases.find(item => item.id === caseId);
    if (!entry) throw new VtkFormatError(`Case ${caseId} not found in dataset.json`, 'E_INVALID_ARGUMENT');
    const parts = spec.parts || defaultParts(manifest);
    const inner = await openSource({ ...spec, url: joinUrl(spec.url, entry.entry), format: 'auto', caseId: undefined, parts });
    return { ...inner, manifest, caseId };
  }
  if (format === 'ensight') return openEnsight(spec);
  const frames = spec.frames?.length ? spec.frames : [spec.url];
  return {
    manifest: null, caseId: null, frameCount: frames.length, declaredFields: [],
    times: spec.times?.length === frames.length ? spec.times : frames.map((_, i) => i),
    async loadFrame(index) {
      const url = frames[index];
      const dataset = parseVtkLegacy(await fetchBytes(url, spec.headers), url.split(/[\\/]/).pop() || 'vtk');
      return filterPieces(dataset, spec.parts);
    },
    async addFields() { /* legacy files carry every array */ },
  };
}

/** Volumes are hidden when wall parts exist (their boundary duplicates the walls); symmetry planes are hidden. */
function defaultParts(manifest: VtkManifest): string[] | undefined {
  const parts = Object.entries(manifest.parts || {});
  if (!parts.length) return undefined;
  const surfaces = parts.filter(([, info]) => info.role !== 'volume' && info.role !== 'symmetry');
  return (surfaces.length ? surfaces : parts.filter(([, info]) => info.role !== 'symmetry')).map(([name]) => name);
}
function filterPieces(dataset: VtkDataSet, parts?: string[]): VtkDataSet {
  if (!parts) return dataset;
  const allowed = new Set(parts);
  return { pieces: dataset.pieces.filter(piece => allowed.has(piece.name) || dataset.pieces.length === 1) };
}

async function openEnsight(spec: VtkSourceSpec): Promise<OpenedSource> {
  const description: EnsightCase = parseEnsightCase(await fetchText(spec.url, spec.headers));
  const setId = description.variables.find(v => v.timeSet !== null)?.timeSet ?? description.geometry.timeSet;
  const set = description.timeSets.find(item => item.id === setId) || description.timeSets[0];
  const frameCount = Math.max(1, set?.fileNumbers.length || set?.values.length || 1);
  const include = spec.parts ? (name: string) => spec.parts!.includes(name) : undefined;
  let staticGeometry: Promise<EnsightGeometry> | null = null;
  const geometryAt = (index: number): Promise<EnsightGeometry> => {
    const file = joinUrl(spec.url, ensightFileName(description.geometry.file, description.geometry.timeSet !== null ? geometrySet()?.fileNumbers[index] : undefined));
    const load = async () => parseEnsightGeometry(await fetchBytes(file, spec.headers), include);
    if (description.geometry.timeSet === null) return staticGeometry ??= load();
    return load();
  };
  const geometrySet = () => description.timeSets.find(item => item.id === description.geometry.timeSet);
  const layouts = new WeakMap<VtkDataSet, EnsightGeometry>();
  const addFields = async (index: number, dataset: VtkDataSet, fields: string[]) => {
    const geometry = layouts.get(dataset);
    if (!geometry) throw new VtkFormatError('Dataset was not loaded from this EnSight source');
    const present = new Set(dataset.pieces.flatMap(piece => [...piece.pointData, ...piece.cellData].map(array => array.name)));
    await Promise.all(description.variables.filter(v => fields.includes(v.name) && !present.has(v.name)).map(async variable => {
      const numbers = description.timeSets.find(item => item.id === variable.timeSet)?.fileNumbers;
      const file = joinUrl(spec.url, ensightFileName(variable.file, numbers?.[Math.min(index, numbers.length - 1)]));
      readEnsightVariable(await fetchBytes(file, spec.headers), variable, geometry);
    }));
  };
  return {
    manifest: null, caseId: null, frameCount, declaredFields: description.variables.map(v => v.name),
    times: set?.values.length ? set.values : Array.from({ length: frameCount }, (_, i) => i),
    async loadFrame(index, fields) {
      const base = await geometryAt(index);
      // Fresh attribute lists per frame; topology arrays are shared.
      const pieces: VtkPiece[] = base.dataset.pieces.map(piece => ({ ...piece, pointData: [], cellData: [] }));
      const dataset: VtkDataSet = { pieces };
      layouts.set(dataset, { ...base, dataset });
      await addFields(index, dataset, fields ?? description.variables.map(v => v.name));
      return dataset;
    },
    addFields,
  };
}

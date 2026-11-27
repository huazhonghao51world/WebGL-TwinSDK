import {
  ApiErrorSchema, CustomApiBindingSchema, CustomApiDefinitionSchema, IdSchema, SceneDocumentSchema, TwinError, parseMetadata, parseWith, z,
  type AssetProvider, type AssetRef, type CustomApiBinding, type CustomApiDefinition, type SceneDocument,
} from '@twin/contracts';
import { EventBus, TwinLog, instrumentEvents, printSignature, createTwinViewer, type TwinViewer } from '@twin/runtime';
import { sha256Hex } from './sha256.js';
import { prepareCustomApi, type CustomApiSet } from '@twin/custom-sdk';

const TokenSchema = z.object({ token: z.string().min(1), expiresAt: z.number(), sceneId: IdSchema, name: z.string(), revision: IdSchema });
const StatusSchema = z.object({ sceneId: IdSchema, name: z.string(), revision: IdSchema });
const ReleaseSchema = StatusSchema.extend({ document: SceneDocumentSchema });
const CustomApisSchema = z.object({ sceneId: IdSchema, revision: IdSchema, bindings: z.array(CustomApiBindingSchema), definitions: z.array(CustomApiDefinitionSchema) });
export type DeliveredScene = z.infer<typeof StatusSchema>;

/**
 * 交付对象本地缓存（IndexedDB，http 内网地址下也可用）。对象按内容哈希寻址、不可变；
 * 浏览器 HTTP 缓存对单条大小有限制，上百 MB 的模型存不进去，所以自行缓存。超过 30 天未用的对象自动清理。
 * 浏览器不支持、隐私模式或空间不足时静默退回每次下载。
 */
const OBJECT_DB = 'twin-objects';
const OBJECT_STORE = 'objects';
const OBJECT_TTL_MS = 30 * 24 * 3600 * 1000;
type CachedObject = { hash: string; bytes: ArrayBuffer; usedAt: number };
let objectDb: Promise<IDBDatabase | null> | null = null;
function idb<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
function openObjectDb(): Promise<IDBDatabase | null> {
  if (!objectDb) {
    objectDb = new Promise<IDBDatabase | null>(resolve => {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const request = indexedDB.open(OBJECT_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(OBJECT_STORE, { keyPath: 'hash' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    }).then(async db => {
      if (db) {
        const store = db.transaction(OBJECT_STORE, 'readwrite').objectStore(OBJECT_STORE);
        const now = Date.now();
        const stale = (await idb(store.getAll() as IDBRequest<CachedObject[]>).catch(() => [] as CachedObject[]))
          .filter(item => now - item.usedAt > OBJECT_TTL_MS);
        stale.forEach(item => store.delete(item.hash));
      }
      return db;
    }).catch(() => null);
  }
  return objectDb;
}
const objectCache = {
  async get(hash: string): Promise<ArrayBuffer | null> {
    const db = await openObjectDb();
    if (!db) return null;
    try {
      const store = db.transaction(OBJECT_STORE, 'readwrite').objectStore(OBJECT_STORE);
      const item = await idb(store.get(hash) as IDBRequest<CachedObject | undefined>);
      if (!item) return null;
      store.put({ ...item, usedAt: Date.now() });
      return item.bytes;
    } catch { return null; }
  },
  async put(hash: string, bytes: ArrayBuffer): Promise<void> {
    const db = await openObjectDb();
    if (!db) return;
    try { await idb(db.transaction(OBJECT_STORE, 'readwrite').objectStore(OBJECT_STORE).put({ hash, bytes, usedAt: Date.now() })); } catch { /* quota exceeded etc. */ }
  },
  async delete(hash: string): Promise<void> {
    const db = await openObjectDb();
    if (db) try { await idb(db.transaction(OBJECT_STORE, 'readwrite').objectStore(OBJECT_STORE).delete(hash)); } catch { /* ignore */ }
  },
};

/**
 * Read-only platform access by delivery code. Exchanges the code for a short-lived bearer token
 * and refreshes it transparently; no cookies are used, so it works cross-origin.
 */
export class DeliveryClient {
  private token: { value: string; expiresAt: number } | null = null;
  private pending: Promise<string> | null = null;
  readonly baseUrl: string;
  constructor(baseUrl: string, private readonly code: string) {
    this.baseUrl = parseWith(z.string().url(), baseUrl).replace(/\/+$/, '');
    parseWith(z.string().trim().min(1).max(64), code);
  }
  /** Fresh token, exchanging the delivery code when missing or within one minute of expiry. */
  private async bearer(force = false): Promise<string> {
    if (!force && this.token && this.token.expiresAt - Date.now() > 60000) return this.token.value;
    if (!this.pending) {
      this.pending = this.fetchJSON('/delivery/token', TokenSchema, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: this.code.trim() }),
      }).then(issued => {
        this.token = { value: issued.token, expiresAt: issued.expiresAt };
        return issued.token;
      }).finally(() => { this.pending = null; });
    }
    return this.pending;
  }
  private async send(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { mode: 'cors', credentials: 'omit', cache: 'no-store', ...init });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw new TwinError('E_OPERATION_CANCELLED', 'Request cancelled');
      throw new TwinError('E_STORAGE', `Cannot reach the twin platform at ${this.baseUrl}`, error instanceof Error ? error.message : String(error));
    }
    if (response.ok) return response;
    let body: unknown = null;
    try { body = await response.json(); } catch { /* non-JSON error body */ }
    const error = ApiErrorSchema.safeParse(body);
    if (error.success) throw new TwinError(error.data.code, error.data.message, error.data.details, error.data.requestId);
    throw new TwinError('E_STORAGE', `Unexpected platform response: HTTP ${response.status}`);
  }
  private async fetchJSON<S extends z.ZodTypeAny>(path: string, schema: S, init: RequestInit = {}): Promise<z.infer<S>> {
    return parseWith(schema, await (await this.send(path, init)).json());
  }
  /** Authenticated request; re-exchanges the code once when the token expired server-side. */
  private async authorized(path: string, signal?: AbortSignal, init: RequestInit = {}): Promise<Response> {
    const attempt = async (force: boolean) => this.send(path, { ...init, signal, headers: { ...(init.headers as Record<string, string> || {}), authorization: `Bearer ${await this.bearer(force)}` } });
    try { return await attempt(false); }
    catch (error) {
      if (error instanceof TwinError && (error.code === 'E_DELIVERY_EXPIRED' || error.code === 'E_AUTH_REQUIRED')) return attempt(true);
      throw error;
    }
  }
  /**
   * Authenticated JSON call to another delivery endpoint (path relative to the API root, e.g. '/delivery/agent/chat').
   * Used by @twin/web-sdk/agent; failures throw TwinError with the platform error code.
   */
  async request<T = unknown>(path: string, options: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    if (!/^\/delivery\//.test(path)) throw new TwinError('E_INVALID_ARGUMENT', 'Delivery requests must target /delivery/*');
    const init: RequestInit = options.body === undefined ? { method: options.method || 'GET' }
      : { method: options.method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) };
    return (await (await this.authorized(path, options.signal, init)).json()) as T;
  }
  async status(signal?: AbortSignal): Promise<DeliveredScene> {
    return parseWith(StatusSchema, await (await this.authorized('/delivery/status', signal)).json());
  }
  async release(signal?: AbortSignal): Promise<DeliveredScene & { document: SceneDocument }> {
    return parseWith(ReleaseSchema, await (await this.authorized('/delivery/release', signal)).json());
  }
  /** customApi bindings (function@version) frozen into the delivered case version, with their documentation. */
  async customApis(signal?: AbortSignal): Promise<{ sceneId: string; revision: string; bindings: CustomApiBinding[]; definitions: CustomApiDefinition[] }> {
    return parseWith(CustomApisSchema, await (await this.authorized('/delivery/custom-apis', signal)).json());
  }
  /** Hash-verified object of the delivered release (model, metadata or customApi package). */
  object(hash: string, signal?: AbortSignal): Promise<ArrayBuffer> { return this.content(hash, signal ?? new AbortController().signal); }
  private async content(hash: string, signal: AbortSignal): Promise<ArrayBuffer> {
    const cached = await objectCache.get(hash);
    if (cached) {
      // Entries were hash-checked when stored. Plain-http LAN pages have no WebCrypto and the JS fallback costs
      // seconds per 100 MB, so re-verify cache hits only when the native digest is available.
      if (!globalThis.crypto?.subtle && cached.byteLength > 0) return cached;
      if (await sha256Hex(cached) === hash) return cached;
      await objectCache.delete(hash);
    }
    signal.throwIfAborted?.();
    const bytes = await (await this.authorized(`/objects/${hash}`, signal)).arrayBuffer();
    if (await sha256Hex(bytes) !== hash) throw new TwinError('E_ASSET_LOAD_FAILED', 'Downloaded asset failed its content hash check');
    void objectCache.put(hash, bytes.slice(0));
    return bytes;
  }
  readonly assets: AssetProvider = {
    metadata: async (ref: AssetRef, signal: AbortSignal) => {
      const data = await this.content(ref.metadataHash, signal);
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder().decode(data)); }
      catch { throw new TwinError('E_ASSET_LOAD_FAILED', 'Asset metadata is not JSON'); }
      return parseMetadata(parsed);
    },
    binary: (ref: AssetRef, signal: AbortSignal) => this.content(ref.contentHash, signal),
  };
}

export interface TwinAppProgress {
  stage: 'auth' | 'download' | 'decode' | 'ready';
  /** 0–100 */
  percent: number;
}
export interface TwinAppOptions {
  /** Element the 3D canvas is appended to; it should have a size. */
  container: HTMLElement;
  /** Platform API root, e.g. http://10.0.0.2:5184/api */
  serverUrl: string;
  /** Delivery code of the published case (渲染密钥 / 交付码). */
  deliveryCode: string;
  /** Follow newly published revisions automatically (default: true, checked every 30 s while the page is visible). */
  autoUpdate?: boolean | { intervalMs?: number };
  pixelRatio?: number;
  /** See ViewerOptions.textureMaxSize (default 'auto': 1024, or 512 with URL ?gpu=compact). */
  textureMaxSize?: 'auto' | 256 | 512 | 1024 | 2048 | 4096 | 'original';
  /** Deprecated, no effect (see ViewerOptions.reloadOnContextLoss). */
  reloadOnContextLoss?: boolean;
  /**
   * Keep the delivered models hidden after loading (and after auto-updates) until `viewer.scene.reveal()` is called,
   * so case-specific lights / materials (scene profile packages) are applied before the first visible frame and
   * every shader compiles once, in parallel. Default false.
   */
  deferReveal?: boolean;
  /** See ViewerOptions.autoInstancing (default true). */
  autoInstancing?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: TwinAppProgress) => void;
}
export interface TwinAppEvents {
  /** A newer published revision was detected and is being loaded. */
  'app.updating': { sceneId: string; from: string; to: string };
  /** The new revision is on screen; business coverings and the camera pose were kept. */
  'app.updated': { sceneId: string; revision: string; previousRevision: string };
  'app.updateFailed': TwinError;
}
export interface TwinApp {
  /** The full SDK surface: camera, scene, motion, environment, tools … */
  readonly viewer: TwinViewer;
  readonly scene: DeliveredScene;
  readonly events: EventBus<TwinAppEvents>;
  readonly client: DeliveryClient;
  /** Case-specific functions (customApi) of the delivered case version; replaced when a new revision is applied. */
  readonly customApi: CustomApiSet;
  /** Checks for a newer published revision now and applies it. Resolves true when the scene was updated. */
  checkForUpdate(): Promise<boolean>;
  dispose(): void;
}

const OptionsSchema = z.object({
  container: z.custom<HTMLElement>(value => typeof HTMLElement !== 'undefined' && value instanceof HTMLElement, 'container must be an HTMLElement'),
  serverUrl: z.string().url(),
  deliveryCode: z.string().trim().min(1).max(64),
  autoUpdate: z.union([z.boolean(), z.object({ intervalMs: z.number().int().min(5000).max(3600000).optional() }).strict()]).default(true),
  pixelRatio: z.number().min(0.5).max(2).optional(),
  textureMaxSize: z.union([z.enum(['auto', 'original']), z.literal(256), z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional(),
  reloadOnContextLoss: z.boolean().optional(),
  deferReveal: z.boolean().optional(),
  autoInstancing: z.boolean().optional(),
  signal: z.custom<AbortSignal>(value => value === undefined || value instanceof AbortSignal).optional(),
  onProgress: z.function().optional(),
}).strict();

/**
 * One call from delivery code to a rendered scene:
 * exchange code → fetch current published release → create viewer → load assets (hash verified).
 */
export async function createTwinApp(input: TwinAppOptions): Promise<TwinApp> {
  const options = parseWith(OptionsSchema, input);
  printSignature();
  const progress = (stage: TwinAppProgress['stage'], percent: number) => {
    try { input.onProgress?.({ stage, percent: Math.round(percent) }); } catch (error) { console.error('onProgress handler failed', error); }
  };
  progress('auth', 0);
  const client = new DeliveryClient(options.serverUrl, options.deliveryCode);
  const release = await client.release(options.signal);
  TwinLog.info(`交付码校验通过：「${release.name}」 版本 ${release.revision}`);
  progress('auth', 10);
  const viewer = createTwinViewer({
    container: options.container, assets: client.assets, pixelRatio: options.pixelRatio,
    textureMaxSize: options.textureMaxSize, reloadOnContextLoss: options.reloadOnContextLoss, autoInstancing: options.autoInstancing,
  });
  const offProgress = viewer.events.on('scene.progress', event => {
    const share = event.total ? event.completed / event.total : 1;
    // auth 0–10 · download / decode 10–80 · reveal (deferReveal: lights + per-entity shader compile) 80–100
    if (event.stage === 'reveal') progress('ready', 80 + share * 20);
    else progress(event.stage, 10 + share * (options.deferReveal ? 70 : 85));
  });
  let customApi: CustomApiSet;
  try {
    await viewer.scene.load(release.document, { signal: options.signal, deferReveal: options.deferReveal });
    customApi = await prepareCustomApi(viewer, (await client.customApis(options.signal)).definitions, (hash, signal) => client.object(hash, signal ?? options.signal));
  } catch (error) {
    viewer.dispose();
    throw error;
  } finally { offProgress(); }
  // deferReveal: the page applies its scene profile and calls viewer.scene.reveal(); it reports the remaining 80–100.
  progress('ready', options.deferReveal ? 80 : 100);
  TwinLog.info(`场景渲染完成：「${release.name}」`, { 场景: release.sceneId, 版本: release.revision, 自动更新: options.autoUpdate !== false });

  const events = new EventBus<TwinAppEvents>();
  instrumentEvents(events as never);
  let scene: DeliveredScene = { sceneId: release.sceneId, name: release.name, revision: release.revision };
  let updating: Promise<boolean> | null = null;
  let disposed = false;
  const update = async (): Promise<boolean> => {
    const status = await client.status();
    if (disposed || status.revision === scene.revision) return false;
    events.emit('app.updating', { sceneId: scene.sceneId, from: scene.revision, to: status.revision });
    const next = await client.release();
    if (disposed) return false;
    const functions = await client.customApis();
    if (disposed) return false;
    await viewer.scene.load(next.document, { preserveRuntime: true, deferReveal: options.deferReveal });
    customApi = await prepareCustomApi(viewer, functions.definitions, (hash, signal) => client.object(hash, signal));
    const previousRevision = scene.revision;
    scene = { sceneId: next.sceneId, name: next.name, revision: next.revision };
    events.emit('app.updated', { sceneId: scene.sceneId, revision: scene.revision, previousRevision });
    return true;
  };
  const checkForUpdate = (): Promise<boolean> => {
    if (disposed) return Promise.reject(new TwinError('E_VIEWER_DISPOSED', 'Twin app disposed'));
    if (!updating) updating = update().finally(() => { updating = null; });
    return updating;
  };
  const interval = options.autoUpdate === false ? 0 : (options.autoUpdate === true ? undefined : options.autoUpdate.intervalMs) ?? 30000;
  const timer = interval ? setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (viewer.getState() !== 'ready') return;
    checkForUpdate().catch(error => {
      if (!disposed) events.emit('app.updateFailed', error instanceof TwinError ? error : new TwinError('E_STORAGE', String(error)));
    });
  }, interval) : null;

  return {
    viewer, events, client,
    get scene() { return { ...scene }; },
    get customApi() { return customApi; },
    checkForUpdate,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (timer) clearInterval(timer);
      events.clear();
      viewer.dispose();
    },
  };
}

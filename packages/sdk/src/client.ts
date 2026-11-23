import {
  ApiErrorSchema, AssetVersionSchema, ConversionJobSchema, DraftSchema, ReleaseSchema, SceneSummarySchema,
  SessionSchema, AssetImportOptionsSchema, MAX_ASSET_BYTES, MAX_ASSET_MIB, TwinError, parseMetadata, parseWith, z,
  CustomApiBindingSchema, CustomApiDefinitionSchema, CustomApiPackageSchema, CustomFeatureMetaSchema,
  type AssetImportOptions, type AssetProvider, type AssetRef, type CustomApiBinding, type SceneDocument,
} from '@twin/contracts';
import { prepareModel, type ModelPreparationOptions } from './model-import.js';
import { sha256Hex } from './sha256.js';
import type { TwinViewer } from '@twin/runtime';

export const DeliveryCodeInfoSchema = z.object({
  code: z.string(), sceneId: z.string(), name: z.string(), enabled: z.boolean(),
  expiresAt: z.string().nullable(), allowedOrigins: z.array(z.string()),
});
export type DeliveryCodeInfo = z.infer<typeof DeliveryCodeInfoSchema>;
export const FeatureLibraryEntrySchema = z.object({
  latest: CustomFeatureMetaSchema,
  versions: z.array(CustomFeatureMetaSchema),
  usedBy: z.array(z.object({ sceneId: z.string(), name: z.string(), version: z.number().int(), published: z.boolean() })),
});
export type FeatureLibraryEntry = z.infer<typeof FeatureLibraryEntrySchema>;
export const CaseCustomApisSchema = z.object({ revision: z.string(), bindings: z.array(CustomApiBindingSchema), definitions: z.array(CustomApiDefinitionSchema) });
export type CaseCustomApis = z.infer<typeof CaseCustomApisSchema>;

export class TwinPlatformClient {
  constructor(readonly baseUrl = '/api') {}
  private async readJSON(response: Response): Promise<unknown> {
    try { return await response.json(); }
    catch (error) {
      if (error instanceof SyntaxError) throw new TwinError('E_STORAGE', `Platform returned non-JSON data: HTTP ${response.status}`);
      throw error;
    }
  }
  private async response(path: string, options: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { credentials: 'same-origin', ...options });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw new TwinError('E_OPERATION_CANCELLED', 'Request cancelled');
      throw new TwinError('E_STORAGE', 'Platform connection failed', error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) {
      const body = await this.readJSON(response);
      const error = ApiErrorSchema.safeParse(body);
      if (error.success) throw new TwinError(error.data.code, error.data.message, error.data.details, error.data.requestId);
      throw new TwinError('E_STORAGE', `Unexpected platform error response: HTTP ${response.status}`);
    }
    return response;
  }
  private async request<S extends z.ZodTypeAny>(path: string, schema: S, options: RequestInit = {}): Promise<z.infer<S>> {
    const response = await this.response(path, options);
    const value = await this.readJSON(response);
    return parseWith(schema, value);
  }
  private json(method: string, body: unknown, version?: number): RequestInit {
    return { method, headers: { 'content-type': 'application/json', ...(version === undefined ? {} : { 'if-match': `"${version}"` }) }, body: JSON.stringify(body) };
  }
  session() { return this.request('/session', SessionSchema); }
  login(username: string, password: string) { return this.request('/session', SessionSchema, this.json('POST', { username, password })); }
  logout() { return this.request('/session', z.object({ ok: z.literal(true) }), { method: 'DELETE' }); }
  listAssets() { return this.request('/assets', z.array(AssetVersionSchema)); }
  getAsset(assetId: string, revision: string) {
    return this.request(`/assets/${encodeURIComponent(assetId)}/versions/${encodeURIComponent(revision)}`, AssetVersionSchema);
  }
  async registerAsset(viewer: TwinViewer, assetId: string, revision: string) {
    const asset = await this.getAsset(assetId, revision);
    await viewer.scene.registerAsset({
      assetId: asset.assetId, assetRevision: asset.assetRevision, contentHash: asset.contentHash, metadataHash: asset.metadataHash,
    });
    return asset;
  }
  async downloadOriginal(assetId: string, revision: string, signal = new AbortController().signal) {
    const asset = await this.getAsset(assetId, revision);
    if (!asset.source) throw new TwinError('E_NOT_FOUND', 'This legacy asset has no archived source');
    const bytes = await this.content(asset.source.originalHash, signal);
    return { filename: asset.source.filename, blob: new Blob([bytes], { type: 'application/octet-stream' }) };
  }
  importAsset(file: Blob, metadata: unknown) {
    if (file.size > MAX_ASSET_BYTES) throw new TwinError('E_INVALID_ARGUMENT', `Asset limit is ${MAX_ASSET_MIB} MiB`);
    const form = new FormData();
    form.append('model', file, 'model.glb');
    form.append('metadata', JSON.stringify(parseMetadata(metadata)));
    return this.request('/assets/import', ConversionJobSchema, { method: 'POST', body: form });
  }
  async importModel(file: File, options: Omit<AssetImportOptions, 'mode' | 'sourceFormat' | 'warnings'>, preparation: ModelPreparationOptions = {}) {
    const validated = parseWith(AssetImportOptionsSchema, { ...options, mode: 'auto', sourceFormat: 'glb' });
    const prepared = await prepareModel(file, preparation);
    preparation.onProgress?.('上传模型与原件；随后由持久化 Worker 校验');
    const form = new FormData();
    form.append('model', prepared.model, 'model.glb');
    form.append('original', prepared.original, prepared.original.name);
    form.append('metadata', JSON.stringify({ ...validated, sourceFormat: prepared.sourceFormat, warnings: prepared.warnings }));
    return this.request('/assets/import', ConversionJobSchema, { method: 'POST', body: form });
  }
  listJobs() { return this.request('/jobs', z.array(ConversionJobSchema)); }
  getJob(id: string) { return this.request(`/jobs/${encodeURIComponent(id)}`, ConversionJobSchema); }
  retryJob(id: string) { return this.request(`/jobs/${encodeURIComponent(id)}/retry`, ConversionJobSchema, { method: 'POST' }); }
  listScenes() { return this.request('/scenes', z.array(SceneSummarySchema)); }
  createScene(document: SceneDocument) { return this.request('/scenes', DraftSchema, this.json('POST', document)); }
  draft(sceneId: string) { return this.request(`/scenes/${encodeURIComponent(sceneId)}/draft`, DraftSchema); }
  saveDraft(sceneId: string, document: SceneDocument, version: number) {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/draft`, DraftSchema, this.json('PATCH', document, version));
  }
  publish(sceneId: string, version: number) {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/releases`, ReleaseSchema, this.json('POST', {}, version));
  }
  releases(sceneId: string) { return this.request(`/scenes/${encodeURIComponent(sceneId)}/releases`, z.array(ReleaseSchema)); }
  release(sceneId: string, revision = 'published') {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/releases/${encodeURIComponent(revision)}`, ReleaseSchema);
  }
  rollback(sceneId: string, revision: string, expectedPublishedRevision: string) {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/published-pointer`, ReleaseSchema, this.json('POST', { revision, expectedPublishedRevision }));
  }
  /** Delivery codes (交付码) of published cases; integration teams pass one to createTwinApp. */
  listDeliveryCodes() { return this.request('/delivery-codes', z.array(DeliveryCodeInfoSchema)); }
  issueDeliveryCode(sceneId: string, rotate = false) {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/delivery-codes`, DeliveryCodeInfoSchema, this.json('POST', { rotate }));
  }
  /* ---- customApi: function library (专属功能, implemented in @twin/custom-sdk) and case bindings ---- */
  listFeatures() { return this.request('/custom-features', z.array(FeatureLibraryEntrySchema)); }
  /** revision: 'draft' (default), 'published' or a release revision. */
  customApis(sceneId: string, revision = 'draft') {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/custom-apis?revision=${encodeURIComponent(revision)}`, CaseCustomApisSchema);
  }
  setCustomApis(sceneId: string, bindings: CustomApiBinding[]) {
    return this.request(`/scenes/${encodeURIComponent(sceneId)}/custom-apis`, CaseCustomApisSchema, this.json('PUT', { bindings }));
  }
  listCustomApiPackages() { return this.request('/custom-api-packages', z.array(CustomApiPackageSchema)); }
  /** Uploads a customApi package (manifest.json + bundled entry) for a case; returns the stored package. */
  uploadCustomApiPackage(sceneId: string | null, manifest: unknown, code: string) {
    return this.request('/custom-api-packages', CustomApiPackageSchema, this.json('POST', { sceneId, manifest, code }));
  }
  /** Hash-verified platform object (asset content, metadata or customApi package). */
  object(hash: string, signal = new AbortController().signal) { return this.content(hash, signal); }
  audit() {
    return this.request('/audit', z.array(z.object({ id: z.string(), at: z.number(), action: z.string(), subject: z.string(), actor: z.string() })));
  }
  private async content(hash: string, signal: AbortSignal): Promise<ArrayBuffer> {
    const response = await this.response(`/objects/${hash}`, { signal });
    const bytes = await response.arrayBuffer();
    const actual = await sha256Hex(bytes);
    if (actual !== hash) throw new TwinError('E_ASSET_LOAD_FAILED', 'Downloaded asset failed its content hash check');
    return bytes;
  }
  readonly assets: AssetProvider = {
    metadata: async (ref: AssetRef, signal: AbortSignal) => {
      const data = await this.content(ref.metadataHash, signal);
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder().decode(data)); }
      catch (error) {
        if (error instanceof SyntaxError) throw new TwinError('E_ASSET_LOAD_FAILED', 'Asset metadata is not JSON');
        throw error;
      }
      return parseMetadata(parsed);
    },
    binary: (ref: AssetRef, signal: AbortSignal) => this.content(ref.contentHash, signal),
  };
}

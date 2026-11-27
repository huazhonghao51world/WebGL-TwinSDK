import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, link, unlink } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  AssetVersionSchema, AssetMetadataSchema, AssetImportOptionsSchema, AssetSourceSchema, ConversionJobSchema, DraftSchema, HashSchema, IdSchema, ReleaseSchema,
  SceneSummarySchema, TwinError, parseMetadata, parseScene, parseWith, validateSceneAssets,
  CustomApiBindingsSchema, CustomApiPackageManifestSchema, CustomApiPackageSchema, CustomFeatureMetaSchema,
  type AssetMetadata, type AssetRef, type AssetVersion, type ConversionJob, type Draft,
  type CustomApiBinding, type CustomApiDefinition, type CustomApiPackage, type CustomFeatureMeta,
  type Release, type SceneDocument, type SceneSummary, z,
} from '@twin/contracts';
import { inspectGlb, MAX_ASSET_BYTES, PIPELINE_VERSION } from './asset-inspect.js';
import { customApiCatalog } from '@twin/custom-sdk';
import { inspectPackageCode } from './package-inspect.js';

export const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const encode = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8');
function errorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
function jsonText(value: unknown): unknown {
  if (typeof value !== 'string') throw new TwinError('E_STORAGE', 'Stored record is not JSON text');
  try { return JSON.parse(value); }
  catch (error) {
    if (error instanceof SyntaxError) throw new TwinError('E_STORAGE', 'Stored JSON is corrupt');
    throw error;
  }
}

export class BlobStore {
  constructor(readonly directory: string) { mkdirSync(directory, { recursive: true }); }
  private filename(hash: string): string { return path.join(this.directory, parseWith(HashSchema, hash)); }
  async put(bytes: Uint8Array): Promise<string> {
    const hash = digest(bytes);
    const target = this.filename(hash);
    const temp = path.join(this.directory, `${hash}.${randomUUID()}.tmp`);
    await writeFile(temp, bytes, { flag: 'wx' });
    try {
      try { await link(temp, target); }
      catch (error) {
        if (!errorCode(error, 'EEXIST')) throw error;
        await this.read(hash);
      }
    } finally { await unlink(temp); }
    return hash;
  }
  async read(hash: string): Promise<Buffer> {
    let bytes: Buffer;
    try { bytes = await readFile(this.filename(hash)); }
    catch (error) {
      if (errorCode(error, 'ENOENT')) throw new TwinError('E_STORAGE', `Content ${hash} is missing`);
      throw error;
    }
    if (digest(bytes) !== hash) throw new TwinError('E_STORAGE', `Content integrity check failed: ${hash}`);
    return bytes;
  }
  async readJSON(hash: string): Promise<unknown> { return jsonText((await this.read(hash)).toString('utf8')); }
}

export class PlatformStore {
  readonly db: DatabaseSync;
  readonly blobs: BlobStore;
  constructor(readonly directory: string, readonly catalog: () => CustomFeatureMeta[] = customApiCatalog) {
    mkdirSync(directory, { recursive: true });
    this.blobs = new BlobStore(path.join(directory, 'objects'));
    this.db = new DatabaseSync(path.join(directory, 'platform.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, job_key TEXT UNIQUE NOT NULL, status TEXT NOT NULL,
        lease_until INTEGER NOT NULL DEFAULT 0, record TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS assets (
        asset_id TEXT NOT NULL, revision TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(asset_id, revision)
      );
      CREATE TABLE IF NOT EXISTS scenes (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, version INTEGER NOT NULL,
        draft TEXT NOT NULL, updated_at INTEGER NOT NULL, published_revision TEXT
      );
      CREATE TABLE IF NOT EXISTS releases (
        scene_id TEXT NOT NULL REFERENCES scenes(id), revision TEXT NOT NULL,
        record TEXT NOT NULL, PRIMARY KEY(scene_id, revision)
      );
      CREATE TABLE IF NOT EXISTS audit (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL, actor TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS custom_features (
        feature_id TEXT NOT NULL, version INTEGER NOT NULL, origin_scene_id TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(feature_id, version)
      );
      CREATE TABLE IF NOT EXISTS scene_custom_apis (
        scene_id TEXT PRIMARY KEY REFERENCES scenes(id), bindings TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS custom_api_packages (
        hash TEXT PRIMARY KEY, package_id TEXT NOT NULL, version TEXT NOT NULL, scene_id TEXT, record TEXT NOT NULL, created_at INTEGER NOT NULL
      );
    `);
  }
  close(): void { this.db.close(); }
  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private audit(action: string, subject: string, actor: string): void {
    this.db.prepare('INSERT INTO audit VALUES (?, ?, ?, ?, ?)').run(randomUUID(), Date.now(), action, subject, actor);
  }
  recordAudit(action: string, subject: string, actor: string): void { this.audit(action, subject.slice(0, 200), actor.slice(0, 200)); }
  private record<S extends z.ZodTypeAny>(schema: S, query: string, ...parameters: SQLInputValue[]): z.infer<S> {
    const row = this.db.prepare(query).get(...parameters);
    if (!row) throw new TwinError('E_NOT_FOUND', 'Requested record does not exist');
    return parseWith(schema, jsonText(row.record));
  }

  async importAsset(bytes: Uint8Array, rawMetadata: unknown, actor: string, original?: { bytes: Uint8Array; filename: string }): Promise<ConversionJob> {
    if (bytes.byteLength > MAX_ASSET_BYTES) throw new TwinError('E_INVALID_ARGUMENT', `Asset exceeds ${MAX_ASSET_BYTES / 1024 / 1024} MiB limit`);
    const metadata = parseWith(z.union([AssetImportOptionsSchema, AssetMetadataSchema]), rawMetadata);
    if (original && (!original.bytes.length || original.bytes.length > MAX_ASSET_BYTES)) throw new TwinError('E_INVALID_ARGUMENT', `Original file must be between 1 byte and ${MAX_ASSET_BYTES / 1024 / 1024} MiB`);
    if ('mode' in metadata && metadata.sourceFormat === 'fbx' && !original) throw new TwinError('E_INVALID_ARGUMENT', 'FBX imports require the original FBX file');
    const source = original ? parseWith(AssetSourceSchema, {
      filename: original.filename, format: 'mode' in metadata ? metadata.sourceFormat : 'glb',
      originalHash: await this.blobs.put(original.bytes),
    }) : undefined;
    const sourceHash = await this.blobs.put(bytes);
    const metadataHash = await this.blobs.put(encode(metadata));
    const key = `${metadata.assetId}:${sourceHash}:${metadataHash}:${source?.originalHash || ''}:${PIPELINE_VERSION}`;
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT record FROM jobs WHERE job_key=?').get(key);
      if (existing) return parseWith(ConversionJobSchema, jsonText(existing.record));
      const pending = this.db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE status IN ('queued','running')").get();
      if (Number(pending?.count) >= 100) throw new TwinError('E_QUEUE_LIMIT', 'Asset queue is full');
      const job: ConversionJob = {
        id: randomUUID(), status: 'queued', assetId: metadata.assetId, sourceHash, metadataHash,
        createdAt: Date.now(), updatedAt: Date.now(), attempts: 0, source,
      };
      this.db.prepare('INSERT INTO jobs (id,job_key,status,record) VALUES (?,?,?,?)').run(job.id, key, job.status, JSON.stringify(job));
      this.audit('asset.import', job.id, actor);
      return job;
    });
  }
  jobs(): ConversionJob[] {
    return this.db.prepare('SELECT record FROM jobs ORDER BY rowid DESC LIMIT 100').all()
      .map(row => parseWith(ConversionJobSchema, jsonText(row.record)));
  }
  job(id: string): ConversionJob { return this.record(ConversionJobSchema, 'SELECT record FROM jobs WHERE id=?', parseWith(IdSchema, id)); }
  retryJob(id: string, actor: string): ConversionJob {
    return this.transaction(() => {
      const job = this.job(id);
      if (job.status !== 'failed' || job.attempts >= 3) throw new TwinError('E_INVALID_ARGUMENT', 'Only failed jobs with fewer than three attempts can be retried');
      const retry: ConversionJob = { ...job, status: 'queued', error: undefined, updatedAt: Date.now() };
      this.db.prepare('UPDATE jobs SET status=?,lease_until=0,record=? WHERE id=?').run(retry.status, JSON.stringify(retry), id);
      this.audit('asset.retry', id, actor);
      return retry;
    });
  }
  claimJob(): ConversionJob | null {
    return this.transaction(() => {
      const rows = this.db.prepare("SELECT record FROM jobs WHERE status='queued' OR (status='running' AND lease_until<?) ORDER BY rowid LIMIT 10").all(Date.now());
      for (const row of rows) {
        const job = parseWith(ConversionJobSchema, jsonText(row.record));
        if (job.attempts >= 3) {
          const failed: ConversionJob = { ...job, status: 'failed', updatedAt: Date.now(), error: { code: 'E_STORAGE', message: 'Worker lease expired too many times' } };
          this.db.prepare('UPDATE jobs SET status=?,record=? WHERE id=?').run(failed.status, JSON.stringify(failed), job.id);
          continue;
        }
        const claimed: ConversionJob = { ...job, status: 'running', attempts: job.attempts + 1, updatedAt: Date.now() };
        this.db.prepare('UPDATE jobs SET status=?,lease_until=?,record=? WHERE id=?')
          .run(claimed.status, Date.now() + 60000, JSON.stringify(claimed), claimed.id);
        return claimed;
      }
      return null;
    });
  }
  async processNextJob(): Promise<boolean> {
    const job = this.claimJob();
    if (!job) return false;
    try {
      const metadata = parseWith(z.union([AssetImportOptionsSchema, AssetMetadataSchema]), await this.blobs.readJSON(job.metadataHash));
      const bytes = await this.blobs.read(job.sourceHash);
      const inspected = await inspectGlb(bytes, metadata);
      const normalizedMetadataHash = await this.blobs.put(encode(inspected.metadata));
      const revision = `a-${digest(`${job.sourceHash}:${normalizedMetadataHash}:${PIPELINE_VERSION}`).slice(0, 24)}`;
      const version: AssetVersion = {
        assetId: job.assetId, assetRevision: revision, contentHash: job.sourceHash, metadataHash: normalizedMetadataHash,
        name: metadata.name, createdAt: Date.now(), metadata: inspected.metadata, report: inspected.report,
        source: job.source,
      };
      this.transaction(() => {
        const current = this.job(job.id);
        if (current.status !== 'running' || current.attempts !== job.attempts) throw new TwinError('E_REVISION_CONFLICT', 'Job lease ownership changed');
        this.db.prepare('INSERT OR IGNORE INTO assets VALUES (?,?,?)').run(version.assetId, revision, JSON.stringify(version));
        const ready: ConversionJob = { ...job, status: 'ready', assetRevision: revision, updatedAt: Date.now() };
        this.db.prepare('UPDATE jobs SET status=?,lease_until=0,record=? WHERE id=?').run(ready.status, JSON.stringify(ready), job.id);
        this.audit('asset.ready', job.id, 'worker');
      });
    } catch (error) {
      const failure = error instanceof TwinError ? error : new TwinError('E_STORAGE', 'Asset processing failed; inspect worker diagnostics');
      console.error('Asset job failed', { jobId: job.id, code: failure.code, error });
      this.transaction(() => {
        const current = this.job(job.id);
        if (current.status !== 'running' || current.attempts !== job.attempts) return;
        const failed: ConversionJob = { ...job, status: 'failed', updatedAt: Date.now(), error: { code: failure.code, message: failure.message } };
        this.db.prepare('UPDATE jobs SET status=?,lease_until=0,record=? WHERE id=?').run(failed.status, JSON.stringify(failed), job.id);
        this.audit('asset.failed', job.id, 'worker');
      });
    }
    return true;
  }
  assets(): AssetVersion[] {
    return this.db.prepare('SELECT record FROM assets ORDER BY rowid DESC').all()
      .map(row => parseWith(AssetVersionSchema, jsonText(row.record)));
  }
  asset(id: string, revision: string): AssetVersion {
    return this.record(AssetVersionSchema, 'SELECT record FROM assets WHERE asset_id=? AND revision=?', parseWith(IdSchema, id), parseWith(IdSchema, revision));
  }
  private releasedAssets(): Set<string> {
    const refs = new Set<string>();
    for (const row of this.db.prepare('SELECT record FROM releases').all()) {
      const release = parseWith(ReleaseSchema, jsonText(row.record));
      for (const asset of release.document.assets) refs.add(`${asset.assetId}@${asset.assetRevision}`);
    }
    return refs;
  }
  publicAssets(): AssetVersion[] {
    const refs = this.releasedAssets();
    return this.assets().filter(asset => refs.has(`${asset.assetId}@${asset.assetRevision}`));
  }
  mayReadAsset(id: string, revision: string): boolean { return this.releasedAssets().has(`${id}@${revision}`); }
  mayReadBlob(hash: string): boolean {
    return this.publicAssets().some(asset => asset.contentHash === hash || asset.metadataHash === hash);
  }
  /** Cheap single-scene lookup for hot paths (delivery / object reads). */
  sceneHead(id: string): { sceneId: string; name: string; publishedRevision: string | null } | null {
    const row = this.db.prepare('SELECT id,name,published_revision FROM scenes WHERE id=?').get(id);
    return row ? { sceneId: String(row.id), name: String(row.name), publishedRevision: row.published_revision ? String(row.published_revision) : null } : null;
  }
  summaries(): SceneSummary[] {
    return this.db.prepare('SELECT id,name,version,published_revision,updated_at,draft FROM scenes ORDER BY updated_at DESC').all().map(row => {
      const draft = jsonText(row.draft) as { entities?: unknown[]; assets?: unknown[]; semantics?: { entities?: unknown[]; contract?: string } };
      let publishedAt: number | null = null;
      if (row.published_revision) {
        const release = this.db.prepare('SELECT record FROM releases WHERE scene_id=? AND revision=?').get(row.id as string, row.published_revision as string);
        if (release) publishedAt = Number((jsonText(release.record) as { createdAt?: number }).createdAt) || null;
      }
      return parseWith(SceneSummarySchema, {
        sceneId: row.id, name: row.name, draftVersion: row.version, publishedRevision: row.published_revision,
        updatedAt: row.updated_at, publishedAt,
        entityCount: draft.entities?.length || 0, assetCount: draft.assets?.length || 0,
        semanticCount: draft.semantics?.entities?.length || 0, contract: draft.semantics?.contract || null,
        customApiCount: this.customApis(String(row.id)).length,
      });
    });
  }
  draft(id: string): Draft {
    const row = this.db.prepare('SELECT version,draft,updated_at FROM scenes WHERE id=?').get(parseWith(IdSchema, id));
    if (!row) throw new TwinError('E_NOT_FOUND', 'Scene does not exist');
    return parseWith(DraftSchema, { version: row.version, document: jsonText(row.draft), updatedAt: row.updated_at });
  }
  createScene(raw: unknown, actor: string): Draft {
    const document = parseScene(raw);
    if (document.sceneRevision !== 'draft') throw new TwinError('E_INVALID_ARGUMENT', 'New scenes must use the draft revision');
    return this.transaction(() => {
      if (this.db.prepare('SELECT id FROM scenes WHERE id=?').get(document.sceneId)) throw new TwinError('E_REVISION_CONFLICT', 'Scene already exists');
      const time = Date.now();
      this.db.prepare('INSERT INTO scenes VALUES (?,?,?,?,?,NULL)').run(document.sceneId, document.name, 1, JSON.stringify(document), time);
      this.audit('scene.create', document.sceneId, actor);
      return this.draft(document.sceneId);
    });
  }
  saveDraft(id: string, raw: unknown, expectedVersion: number, actor: string): Draft {
    const document = parseScene(raw);
    if (document.sceneId !== id || document.sceneRevision !== 'draft') throw new TwinError('E_INVALID_ARGUMENT', 'Draft scene identity/revision mismatch');
    return this.transaction(() => {
      this.draft(id);
      const result = this.db.prepare('UPDATE scenes SET name=?,draft=?,version=version+1,updated_at=? WHERE id=? AND version=?')
        .run(document.name, JSON.stringify(document), Date.now(), id, expectedVersion);
      if (Number(result.changes) !== 1) throw new TwinError('E_REVISION_CONFLICT', 'Draft changed; reload and merge instead of overwriting');
      this.audit('scene.save', id, actor);
      return this.draft(id);
    });
  }
  async validateDocument(document: SceneDocument): Promise<void> {
    const metadata = new Map<string, AssetMetadata>();
    for (const ref of document.assets) {
      const asset = this.asset(ref.assetId, ref.assetRevision);
      if (asset.contentHash !== ref.contentHash || asset.metadataHash !== ref.metadataHash) throw new TwinError('E_INVALID_ARGUMENT', 'Asset reference hash mismatch');
      await this.blobs.read(asset.contentHash);
      const meta = parseMetadata(await this.blobs.readJSON(asset.metadataHash));
      metadata.set(`${ref.assetId}@${ref.assetRevision}`, meta);
      if (asset.report.hasSkins && document.entities.some(entity => entity.assetRef?.assetId === ref.assetId &&
          entity.assetRef.assetRevision === ref.assetRevision && entity.renderMode === 'instanced')) {
        throw new TwinError('E_CAPABILITY_UNAVAILABLE', 'P0 instancing does not support skinned assets');
      }
    }
    validateSceneAssets(document, metadata);
  }
  async publish(id: string, expectedVersion: number, actor: string): Promise<Release> {
    const draft = this.draft(id);
    if (draft.version !== expectedVersion) throw new TwinError('E_REVISION_CONFLICT', 'Draft version changed');
    await this.validateDocument(draft.document);
    const customApis = this.customApis(id);
    this.resolveCustomApis(customApis);
    const revision = `r-${randomUUID()}`;
    const document = parseScene({ ...draft.document, sceneRevision: revision });
    const manifestHash = await this.blobs.put(encode(document));
    const release: Release = { revision, manifestHash, createdAt: Date.now(), sourceDraftVersion: draft.version, document, customApis };
    return this.transaction(() => {
      if (this.draft(id).version !== expectedVersion) throw new TwinError('E_REVISION_CONFLICT', 'Draft changed during publication; publication not activated');
      this.db.prepare('INSERT INTO releases VALUES (?,?,?)').run(id, revision, JSON.stringify(release));
      this.db.prepare('UPDATE scenes SET published_revision=? WHERE id=?').run(revision, id);
      this.audit('scene.publish', `${id}:${revision}`, actor);
      return release;
    });
  }
  releases(id: string): Release[] {
    this.draft(id);
    return this.db.prepare('SELECT record FROM releases WHERE scene_id=? ORDER BY rowid DESC').all(id)
      .map(row => parseWith(ReleaseSchema, jsonText(row.record)));
  }
  async release(id: string, requested = 'published'): Promise<Release> {
    let revision = requested;
    if (revision === 'published') {
      const summary = this.sceneHead(id);
      if (!summary?.publishedRevision) throw new TwinError('E_NOT_FOUND', 'Scene has no published version');
      revision = summary.publishedRevision;
    }
    const release = this.record(ReleaseSchema, 'SELECT record FROM releases WHERE scene_id=? AND revision=?', parseWith(IdSchema, id), parseWith(IdSchema, revision));
    const document = parseScene(await this.blobs.readJSON(release.manifestHash));
    if (document.sceneRevision !== revision || document.sceneId !== id) throw new TwinError('E_STORAGE', 'Release identity mismatch');
    return { ...release, document };
  }
  async rollback(id: string, revision: string, expectedPublishedRevision: string, actor: string): Promise<Release> {
    const release = await this.release(id, revision);
    await this.validateDocument(release.document);
    this.transaction(() => {
      const result = this.db.prepare('UPDATE scenes SET published_revision=? WHERE id=? AND published_revision=?')
        .run(revision, id, expectedPublishedRevision);
      if (Number(result.changes) !== 1) throw new TwinError('E_REVISION_CONFLICT', 'Published version changed; reload before rolling back');
      this.audit('scene.rollback', `${id}:${revision}`, actor);
    });
    return release;
  }
  /* ---------------- customApi: library comes from code (@twin/custom-sdk), cases only bind function@version ---------------- */
  /** Built-in (@twin/custom-sdk) functions plus every function shipped in an uploaded package. */
  features(): CustomFeatureMeta[] { return [...this.catalog(), ...this.packageFeatures()]; }
  customApiPackages(): CustomApiPackage[] {
    return this.db.prepare('SELECT record FROM custom_api_packages ORDER BY created_at DESC').all()
      .map(row => parseWith(CustomApiPackageSchema, jsonText(row.record)));
  }
  private packageFeatures(): CustomFeatureMeta[] {
    return this.customApiPackages().flatMap(pkg => pkg.manifest.functions.map(fn => parseWith(CustomFeatureMetaSchema, {
      ...fn, featureId: fn.featureId ?? `${pkg.packageId}.${fn.name}`,
      originSceneIds: fn.originSceneIds.length ? fn.originSceneIds : pkg.sceneId ? [pkg.sceneId] : [],
      source: fn.source || `${pkg.packageId}@${pkg.version}/${pkg.manifest.entry}`,
      origin: 'package', package: { packageId: pkg.packageId, packageVersion: pkg.version, hash: pkg.hash },
    })));
  }
  /**
   * Stores a customApi package (manifest + pre-bundled ES module). A function id@version is immutable:
   * re-uploading identical bytes is a no-op, changed code under an existing function version is rejected.
   */
  async uploadCustomApiPackage(raw: unknown, actor: string): Promise<CustomApiPackage> {
    const body = parseWith(z.object({ sceneId: IdSchema.nullable().default(null), manifest: z.unknown(), code: z.string().min(1).max(16 * 1024 * 1024) }).strict(), raw);
    const manifest = parseWith(CustomApiPackageManifestSchema, body.manifest);
    const bytes = Buffer.from(body.code, 'utf8');
    const hash = digest(bytes);
    if (hash !== manifest.sha256) throw new TwinError('E_INVALID_ARGUMENT', `入口文件 sha256 与 manifest 不一致（实际 ${hash}）`);
    if (body.sceneId && !this.sceneHead(body.sceneId)) throw new TwinError('E_NOT_FOUND', 'Case does not exist');
    const existing = this.db.prepare('SELECT record FROM custom_api_packages WHERE hash=?').get(hash);
    if (existing) return parseWith(CustomApiPackageSchema, jsonText(existing.record));
    const { errors, warnings } = inspectPackageCode(body.code);
    if (errors.length) throw new TwinError('E_UNSUPPORTED_ASSET', `customApi 包不可运行：${errors.join('；')}`, { errors });
    const taken = new Map(this.features().map(meta => [`${meta.featureId}@${meta.version}`, meta]));
    for (const fn of manifest.functions) {
      const key = `${fn.featureId ?? `${manifest.packageId}.${fn.name}`}@${fn.version}`;
      const other = taken.get(key);
      // A newer version of the same package may re-ship unchanged functions; bindings pin the exact package hash.
      if (other && !(other.origin === 'package' && other.package?.packageId === manifest.packageId)) throw new TwinError('E_REVISION_CONFLICT', `函数 ${key} 已存在（${other.origin === 'sdk' ? '定制 SDK' : `包 ${other.package?.packageId}@${other.package?.packageVersion}`}），修改实现请提升函数 version`);
    }
    await this.blobs.put(bytes);
    const record = parseWith(CustomApiPackageSchema, {
      hash, packageId: manifest.packageId, version: manifest.version, sceneId: body.sceneId, uploadedAt: Date.now(), uploadedBy: actor,
      bytes: bytes.byteLength, warnings, manifest,
    });
    this.transaction(() => {
      this.db.prepare('INSERT INTO custom_api_packages VALUES (?,?,?,?,?,?)').run(hash, record.packageId, record.version, record.sceneId, JSON.stringify(record), record.uploadedAt);
      this.audit('customApi.package', `${record.packageId}@${record.version}:${hash.slice(0, 12)}`, actor);
    });
    return record;
  }
  /** Package hashes a release needs at runtime (delivery may read exactly these objects). */
  async releasePackageHashes(sceneId: string): Promise<Set<string>> {
    const { definitions } = await this.customApisAt(sceneId, 'published');
    return new Set(definitions.flatMap(item => item.package ? [item.package.hash] : []));
  }
  /** Every implemented function (latest version first) with the cases binding it. */
  featureLibrary(): Array<{ latest: CustomFeatureMeta; versions: CustomFeatureMeta[]; usedBy: Array<{ sceneId: string; name: string; version: number; published: boolean }> }> {
    const scenes = new Map(this.db.prepare('SELECT id,published_revision FROM scenes').all().map(row => [String(row.id), Boolean(row.published_revision)]));
    const usage = new Map<string, Array<{ sceneId: string; name: string; version: number; published: boolean }>>();
    for (const row of this.db.prepare('SELECT scene_id,bindings FROM scene_custom_apis').all()) {
      const sceneId = String(row.scene_id);
      for (const binding of parseWith(CustomApiBindingsSchema, jsonText(row.bindings))) {
        const list = usage.get(binding.featureId) || [];
        list.push({ sceneId, name: binding.name, version: binding.version, published: scenes.get(sceneId) || false });
        usage.set(binding.featureId, list);
      }
    }
    const byId = new Map<string, CustomFeatureMeta[]>();
    for (const meta of this.latestFeatures()) byId.set(meta.featureId, [...(byId.get(meta.featureId) || []), meta]);
    return [...byId.values()].map(versions => {
      versions.sort((a, b) => b.version - a.version);
      return { latest: versions[0], versions, usedBy: usage.get(versions[0].featureId) || [] };
    });
  }
  /** One entry per function version: the most recently uploaded package wins over older ones re-shipping it. */
  private latestFeatures(): CustomFeatureMeta[] {
    const seen = new Set<string>();
    return this.features().filter(meta => {
      const key = `${meta.featureId}@${meta.version}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  /** Draft bindings of a case (published releases keep their own frozen copy). */
  customApis(sceneId: string): CustomApiBinding[] {
    const row = this.db.prepare('SELECT bindings FROM scene_custom_apis WHERE scene_id=?').get(sceneId);
    return row ? parseWith(CustomApiBindingsSchema, jsonText(row.bindings)) : [];
  }
  setCustomApis(sceneId: string, raw: unknown, actor: string): CustomApiBinding[] {
    this.draft(sceneId);
    const latest = new Map(this.latestFeatures().map(meta => [`${meta.featureId}@${meta.version}`, meta]));
    // Package functions are pinned to the providing package; when the caller does not say which, use the newest.
    const bindings = parseWith(CustomApiBindingsSchema, raw).map(binding => {
      const meta = latest.get(`${binding.featureId}@${binding.version}`);
      if (meta?.origin !== 'package') { const { packageHash: _drop, ...rest } = binding; return rest; }
      return { ...binding, packageHash: binding.packageHash ?? meta.package!.hash };
    });
    this.resolveCustomApis(bindings);
    return this.transaction(() => {
      this.db.prepare('INSERT INTO scene_custom_apis VALUES (?,?,?) ON CONFLICT(scene_id) DO UPDATE SET bindings=excluded.bindings, updated_at=excluded.updated_at')
        .run(sceneId, JSON.stringify(bindings), Date.now());
      this.audit('scene.customApis', `${sceneId}:${bindings.map(item => `${item.name}=${item.featureId}@${item.version}`).join(',')}`.slice(0, 200), actor);
      return bindings;
    });
  }
  resolveCustomApis(bindings: CustomApiBinding[]): CustomApiDefinition[] {
    const all = this.features();
    const catalog = new Map(this.latestFeatures().map(meta => [`${meta.featureId}@${meta.version}`, meta]));
    return bindings.map(binding => {
      const feature = binding.packageHash
        ? all.find(meta => meta.featureId === binding.featureId && meta.version === binding.version && meta.package?.hash === binding.packageHash)
        : catalog.get(`${binding.featureId}@${binding.version}`);
      if (!feature) throw new TwinError('E_NOT_FOUND', `customApi ${binding.name} 引用的函数 ${binding.featureId}@v${binding.version} 不在定制 SDK 或已上传的接口包中`);
      return { ...feature, name: binding.name, featureName: feature.name };
    });
  }
  /** Bindings of a case version: 'draft', 'published' or a release revision. */
  async customApisAt(sceneId: string, revision: string): Promise<{ revision: string; bindings: CustomApiBinding[]; definitions: CustomApiDefinition[] }> {
    if (revision === 'draft') {
      this.draft(sceneId);
      const bindings = this.customApis(sceneId);
      return { revision, bindings, definitions: this.resolveCustomApis(bindings) };
    }
    const release = await this.release(sceneId, revision);
    const bindings = release.customApis || [];
    return { revision: release.revision, bindings, definitions: this.resolveCustomApis(bindings) };
  }
  auditEvents(): Array<{ id: string; at: number; action: string; subject: string; actor: string }> {
    const schema = z.object({ id: z.string(), at: z.number(), action: z.string(), subject: z.string(), actor: z.string() });
    return this.db.prepare('SELECT * FROM audit ORDER BY at DESC LIMIT 100').all().map(row => parseWith(schema, row));
  }
}

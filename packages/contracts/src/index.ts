import { z } from 'zod';

export const SDK_VERSION = '0.1.0';
export const SCHEMA_VERSION = '1.0.0';
export const PROJECT_ID = 'industrial-demo';
export const MAX_ASSET_MIB = 500;
export const MAX_ASSET_BYTES = MAX_ASSET_MIB * 1024 * 1024;
export const IdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/);
export const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const Vec3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const ColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export type Vec3 = z.infer<typeof Vec3Schema>;

export const TransformSchema = z.object({
  position: Vec3Schema.default([0, 0, 0]),
  rotation: Vec3Schema.default([0, 0, 0]),
  scale: z.tuple([z.number().finite().min(0.001), z.number().finite().min(0.001), z.number().finite().min(0.001)]).default([1, 1, 1]),
}).strict();
export type Transform = z.infer<typeof TransformSchema>;

export const NodeMetadataSchema = z.object({
  nodeKey: IdSchema,
  nodeName: z.string().min(1).max(256),
  nodeIndex: z.number().int().nonnegative().optional(),
  name: z.string().min(1).max(256),
  parentKey: IdSchema.nullable().default(null),
  pivot: Vec3Schema.default([0, 0, 0]),
  motionAxis: Vec3Schema.default([0, 1, 0]),
  explodeOffset: Vec3Schema.default([0, 0, 0]),
}).strict();
export type NodeMetadata = z.infer<typeof NodeMetadataSchema>;

function validateTree(
  nodes: Array<{ key: string; parent: string | null }>,
  ctx: z.RefinementCtx,
  path: string,
): void {
  const parents = new Map(nodes.map(node => [node.key, node.parent]));
  if (parents.size !== nodes.length) ctx.addIssue({ code: 'custom', path: [path], message: 'Duplicate stable identifiers' });
  for (const node of nodes) {
    const seen = new Set<string>([node.key]);
    let parent = node.parent;
    while (parent !== null) {
      if (!parents.has(parent)) {
        ctx.addIssue({ code: 'custom', path: [path], message: `Missing parent ${parent}` });
        break;
      }
      if (seen.has(parent)) {
        ctx.addIssue({ code: 'custom', path: [path], message: `Hierarchy cycle at ${parent}` });
        break;
      }
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
  }
}

export const AssetMetadataSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  assetId: IdSchema,
  name: z.string().min(1).max(256),
  coordinateSystem: z.object({
    unit: z.literal('m'),
    upAxis: z.literal('Y'),
    handedness: z.literal('right'),
  }).strict(),
  source: z.object({
    format: z.string().min(1).max(64),
    synthetic: z.boolean(),
    licenseAcknowledged: z.literal(true),
    description: z.string().max(2000).default(''),
  }).strict(),
  nodes: z.array(NodeMetadataSchema).min(1).max(20000),
  clips: z.array(z.object({
    name: z.string().min(1).max(256),
    durationMs: z.number().finite().positive(),
  }).strict()).default([]),
}).strict().superRefine((data, ctx) => {
  validateTree(data.nodes.map(node => ({ key: node.nodeKey, parent: node.parentKey })), ctx, 'nodes');
  if (new Set(data.clips.map(clip => clip.name)).size !== data.clips.length) {
    ctx.addIssue({ code: 'custom', path: ['clips'], message: 'Duplicate animation clip names' });
  }
});
export type AssetMetadata = z.infer<typeof AssetMetadataSchema>;

export const AssetImportOptionsSchema = z.object({
  mode: z.literal('auto'),
  assetId: IdSchema,
  name: z.string().min(1).max(256),
  licenseAcknowledged: z.literal(true),
  sourceFormat: z.enum(['glb', 'fbx']),
  warnings: z.array(z.string().max(2000)).max(100).default([]),
}).strict();
export type AssetImportOptions = z.infer<typeof AssetImportOptionsSchema>;
export const AssetSourceSchema = z.object({
  filename: z.string().min(1).max(256),
  format: z.enum(['glb', 'fbx']),
  originalHash: HashSchema,
}).strict();

export const AssetRefSchema = z.object({
  assetId: IdSchema,
  assetRevision: IdSchema,
  contentHash: HashSchema,
  metadataHash: HashSchema,
}).strict();
export type AssetRef = z.infer<typeof AssetRefSchema>;

export const EntitySchema = z.object({
  entityId: IdSchema,
  name: z.string().min(1).max(256),
  kind: z.enum(['model', 'group']),
  parentId: IdSchema.nullable().default(null),
  businessId: IdSchema.optional(),
  customData: z.unknown().optional(),
  assetRef: z.object({ assetId: IdSchema, assetRevision: IdSchema }).strict().optional(),
  transform: TransformSchema,
  visible: z.boolean().default(true),
  renderMode: z.enum(['standard', 'instanced']).default('standard'),
  material: z.object({
    color: ColorSchema.optional(),
    metalness: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
  }).strict().default({}),
}).strict().superRefine((entity, ctx) => {
  if ((entity.kind === 'model') !== Boolean(entity.assetRef)) {
    ctx.addIssue({ code: 'custom', path: ['assetRef'], message: 'Models require an asset; groups must not reference an asset' });
  }
});
export type SceneEntity = z.infer<typeof EntitySchema>;

export const BookmarkSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(256),
  position: Vec3Schema,
  target: Vec3Schema,
}).strict();
export type Bookmark = z.infer<typeof BookmarkSchema>;

/** Semantic DSL layer imported from a scene-side contract bundle; business entities point at model nodes. */
export const SemanticEntitySchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(256),
  kind: z.string().min(1).max(128),
  businessId: z.string().max(256).optional(),
  parentId: IdSchema.nullable().default(null),
  tags: z.array(z.string().max(64)).max(32).default([]),
  ref: z.object({ entityId: IdSchema, nodeKey: IdSchema }).strict(),
  capabilities: z.array(z.string().max(64)).max(32).default([]),
}).strict();
export type SemanticEntity = z.infer<typeof SemanticEntitySchema>;
export const SemanticsSchema = z.object({
  contract: z.string().min(1).max(64),
  source: z.object({
    sceneId: z.string().min(1).max(128),
    revision: z.string().min(1).max(128),
    packageSha256: HashSchema.optional(),
    importedAt: z.number().int().nonnegative(),
  }).strict(),
  entities: z.array(SemanticEntitySchema).max(10000),
  views: z.array(z.object({ id: IdSchema, fov: z.number().min(1).max(179).optional() }).strict()).max(100).default([]),
  presentation: z.record(z.string().max(128)).default({}),
  bindings: z.array(z.record(z.unknown())).max(5000).default([]),
  interactions: z.array(z.record(z.unknown())).max(5000).default([]),
  requiredCapabilities: z.array(z.string().max(64)).max(64).default([]),
}).strict().superRefine((value, ctx) => {
  const ids = new Set(value.entities.map(entity => entity.id));
  if (ids.size !== value.entities.length) ctx.addIssue({ code: 'custom', path: ['entities'], message: 'Duplicate semantic entity id' });
  for (const entity of value.entities) {
    if (entity.parentId && !ids.has(entity.parentId)) ctx.addIssue({ code: 'custom', path: ['entities'], message: `Missing semantic parent ${entity.parentId}` });
  }
});
export type Semantics = z.infer<typeof SemanticsSchema>;

const LEGACY_SCENE_KEYS = ['bindings', 'explodeProfiles', 'procedures'];
const SceneDocumentObject = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  projectId: z.literal(PROJECT_ID),
  sceneId: IdSchema,
  sceneRevision: IdSchema,
  name: z.string().min(1).max(256),
  coordinateSystem: z.object({
    kind: z.literal('local'),
    unit: z.literal('m'),
    upAxis: z.literal('Y'),
    handedness: z.literal('right'),
  }).strict(),
  assets: z.array(AssetRefSchema).max(100),
  entities: z.array(EntitySchema).max(10000),
  bookmarks: z.array(BookmarkSchema).max(100),
  environment: z.object({
    background: ColorSchema.default('#101c2c'),
    ground: z.boolean().default(true),
  }).strict(),
  semantics: SemanticsSchema.optional(),
}).strict().superRefine((doc, ctx) => {
  validateTree(doc.entities.map(entity => ({ key: entity.entityId, parent: entity.parentId })), ctx, 'entities');
  const ids = new Set(doc.entities.map(entity => entity.entityId));
  for (const semantic of doc.semantics?.entities || []) {
    if (!ids.has(semantic.ref.entityId)) ctx.addIssue({ code: 'custom', path: ['semantics', 'entities'], message: `Semantic entity ${semantic.id} references missing model ${semantic.ref.entityId}` });
  }
  const assetKeys = new Set(doc.assets.map(asset => `${asset.assetId}@${asset.assetRevision}`));
  if (assetKeys.size !== doc.assets.length) ctx.addIssue({ code: 'custom', path: ['assets'], message: 'Duplicate asset reference' });
  for (const entity of doc.entities) {
    if (entity.assetRef && !assetKeys.has(`${entity.assetRef.assetId}@${entity.assetRef.assetRevision}`)) {
      ctx.addIssue({ code: 'custom', path: ['entities'], message: `Missing asset reference for ${entity.entityId}` });
    }
  }
});
export const SceneDocumentSchema = z.preprocess(value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const key of LEGACY_SCENE_KEYS) delete copy[key];
  return copy;
}, SceneDocumentObject);
export type SceneDocument = z.infer<typeof SceneDocumentObject>;


export const RoleSchema = z.enum(['viewer', 'editor', 'admin']);
export type Role = z.infer<typeof RoleSchema>;
export const ERROR_CODES = [
  'E_INVALID_ARGUMENT', 'E_SCENE_NOT_READY', 'E_ENTITY_NOT_FOUND', 'E_ASSET_LOAD_FAILED',
  'E_SCHEMA_INCOMPATIBLE', 'E_CAPABILITY_UNAVAILABLE', 'E_REVISION_CONFLICT', 'E_PERMISSION_DENIED',
  'E_OPERATION_CANCELLED', 'E_VIEWER_DISPOSED', 'E_CONTEXT_LOST', 'E_NOT_FOUND', 'E_STORAGE',
  'E_UNSUPPORTED_ASSET', 'E_DATA_MODE', 'E_QUEUE_LIMIT', 'E_AUTH_REQUIRED',
  'E_DELIVERY_INVALID', 'E_DELIVERY_EXPIRED', 'E_UPSTREAM',
] as const;
export type ErrorCode = typeof ERROR_CODES[number];

/** RFC 4122 v4 id; crypto.randomUUID only exists in secure contexts (https / localhost), LAN http pages need the fallback. */
export function uuid(): string {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === 'function') return source.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof source?.getRandomValues === 'function') source.getRandomValues(bytes);
  else for (let index = 0; index < 16; index++) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class TwinError extends Error {
  readonly requestId: string;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: unknown = null,
    requestId: string = uuid(),
  ) {
    super(message);
    this.name = 'TwinError';
    this.requestId = requestId;
  }
  toJSON() { return { code: this.code, message: this.message, requestId: this.requestId, details: this.details }; }
}

export function parseWith<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new TwinError('E_INVALID_ARGUMENT', 'Contract validation failed', parsed.error.issues);
  return parsed.data;
}
export function parseScene(value: unknown): SceneDocument { return parseWith(SceneDocumentSchema, value); }
export function parseMetadata(value: unknown): AssetMetadata { return parseWith(AssetMetadataSchema, value); }

export function removeSceneEntities(raw: SceneDocument, ids: string[]): SceneDocument {
  const document = parseScene(raw);
  const remove = new Set(parseWith(z.array(IdSchema).max(10000), ids));
  for (const id of remove) if (!document.entities.some(entity => entity.entityId === id)) {
    throw new TwinError('E_ENTITY_NOT_FOUND', `Entity ${id} does not exist`);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const entity of document.entities) if (entity.parentId && remove.has(entity.parentId) && !remove.has(entity.entityId)) {
      remove.add(entity.entityId); changed = true;
    }
  }
  document.entities = document.entities.filter(entity => !remove.has(entity.entityId));
  if (document.semantics) {
    const kept = document.semantics.entities.filter(entity => !remove.has(entity.ref.entityId));
    const keptIds = new Set(kept.map(entity => entity.id));
    document.semantics = { ...document.semantics, entities: kept.map(entity => entity.parentId && !keptIds.has(entity.parentId) ? { ...entity, parentId: null } : entity) };
  }
  const used = new Set(document.entities.filter(entity => entity.assetRef).map(entity => `${entity.assetRef!.assetId}@${entity.assetRef!.assetRevision}`));
  document.assets = document.assets.filter(asset => used.has(`${asset.assetId}@${asset.assetRevision}`));
  return document;
}

export const AssetReportSchema = z.object({
  pipelineVersion: z.string(),
  bytes: z.number().nonnegative(),
  triangles: z.number().nonnegative(),
  meshes: z.number().nonnegative(),
  materials: z.number().nonnegative(),
  nodes: z.number().nonnegative(),
  mappedNodes: z.number().nonnegative(),
  hasSkins: z.boolean(),
  animations: z.array(z.string()),
  requiredExtensions: z.array(z.string()),
  synthetic: z.boolean(),
  validation: z.object({ validatorVersion: z.string(), errors: z.number().int().nonnegative(), warnings: z.number().int().nonnegative() }).strict(),
  warnings: z.array(z.string()),
}).strict();
export type AssetReport = z.infer<typeof AssetReportSchema>;
export const AssetVersionSchema = AssetRefSchema.extend({
  name: z.string(),
  createdAt: z.number(),
  metadata: AssetMetadataSchema,
  report: AssetReportSchema,
  source: AssetSourceSchema.optional(),
}).strict();
export type AssetVersion = z.infer<typeof AssetVersionSchema>;
export const ConversionJobSchema = z.object({
  id: IdSchema,
  status: z.enum(['queued', 'running', 'ready', 'failed']),
  assetId: IdSchema,
  sourceHash: HashSchema,
  metadataHash: HashSchema,
  source: AssetSourceSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  attempts: z.number().int(),
  assetRevision: IdSchema.optional(),
  error: z.object({ code: z.string(), message: z.string() }).strict().optional(),
}).strict();
export type ConversionJob = z.infer<typeof ConversionJobSchema>;
export const DraftSchema = z.object({ version: z.number().int(), document: SceneDocumentSchema, updatedAt: z.number() }).strict();
export type Draft = z.infer<typeof DraftSchema>;
/* ---------- customApi: case-specific functions implemented in code (@twin/custom-sdk) ---------- */
export const CustomApiNameSchema = z.string().regex(/^[a-zA-Z_$][a-zA-Z0-9_$]{0,63}$/, 'customApi name must be a JavaScript identifier');
export const CUSTOM_API_PARAM_TYPES = ['string', 'number', 'boolean', 'object', 'array', 'entityId', 'nodeRef', 'any'] as const;
export const CustomApiParamSchema = z.object({
  name: CustomApiNameSchema,
  type: z.enum(CUSTOM_API_PARAM_TYPES).default('any'),
  required: z.boolean().default(false),
  description: z.string().max(500).default(''),
  default: z.unknown().optional(),
}).strict();
export type CustomApiParam = z.infer<typeof CustomApiParamSchema>;
/** Metadata of one implemented function version, declared next to its code in @twin/custom-sdk. */
export const CustomFeatureMetaSchema = z.object({
  featureId: IdSchema,
  version: z.number().int().positive(),
  name: CustomApiNameSchema,
  title: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  category: z.string().min(1).max(40).default('通用'),
  params: z.array(CustomApiParamSchema).max(32).default([]),
  returns: z.string().max(500).default(''),
  /** Case(s) the function was developed for; the library groups by this. */
  originSceneIds: z.array(IdSchema).max(50).default([]),
  /** Source file inside the repository, for maintainers. */
  source: z.string().max(300).default(''),
  changelog: z.string().max(500).default(''),
  /** sdk: implemented in @twin/custom-sdk; package: shipped as a customApi package (e.g. inside a DSL bundle). */
  origin: z.enum(['sdk', 'package']).default('sdk'),
  package: z.object({ packageId: IdSchema, packageVersion: z.string().max(40), hash: HashSchema }).strict().optional(),
}).strict();
export type CustomFeatureMeta = z.infer<typeof CustomFeatureMetaSchema>;

export const CUSTOM_API_PACKAGE_SCHEMA = 'twin-custom-api-package/1';
/** One function declared in a package manifest (featureId defaults to `<packageId>.<name>`). */
export const CustomApiPackageFunctionSchema = CustomFeatureMetaSchema.omit({ origin: true, package: true, featureId: true }).extend({ featureId: IdSchema.optional() }).strict();
/**
 * manifest.json of a customApi package: a single pre-bundled ES module (entry) whose `functions` export provides
 * `{ name, version, run }` for every function listed here. `three` must not be bundled (see the package template).
 */
export const CustomApiPackageManifestSchema = z.object({
  schema: z.literal(CUSTOM_API_PACKAGE_SCHEMA),
  packageId: IdSchema,
  version: z.string().regex(/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/, 'version must be semver'),
  title: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  /** Scene contract this package belongs to (one-to-one with the DSL scene contract). */
  contract: z.object({ id: z.string().min(1).max(128), version: z.string().min(1).max(64) }).strict().optional(),
  entry: z.string().regex(/^[\w.-]+\.m?js$/).default('index.js'),
  sha256: HashSchema,
  functions: z.array(CustomApiPackageFunctionSchema).min(1).max(100),
}).strict().superRefine((value, ctx) => {
  const keys = value.functions.map(fn => `${fn.featureId ?? `${value.packageId}.${fn.name}`}@${fn.version}`);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['functions'], message: 'Duplicate function id/version in package' });
});
export type CustomApiPackageManifest = z.infer<typeof CustomApiPackageManifestSchema>;
export const CustomApiPackageSchema = z.object({
  hash: HashSchema,
  packageId: IdSchema,
  version: z.string(),
  sceneId: IdSchema.nullable(),
  uploadedAt: z.number(),
  uploadedBy: z.string(),
  bytes: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
  manifest: CustomApiPackageManifestSchema,
}).strict();
export type CustomApiPackage = z.infer<typeof CustomApiPackageSchema>;
/** A case pins one function version under a call name (name may differ from the function's default name). */
export const CustomApiBindingSchema = z.object({
  name: CustomApiNameSchema, featureId: IdSchema, version: z.number().int().positive(),
  /** Package that provides the implementation (package functions only); filled by the platform when omitted. */
  packageHash: HashSchema.optional(),
}).strict();
export type CustomApiBinding = z.infer<typeof CustomApiBindingSchema>;
export const CustomApiBindingsSchema = z.array(CustomApiBindingSchema).max(200).superRefine((list, ctx) => {
  const names = new Set(list.map(item => item.name));
  if (names.size !== list.length) ctx.addIssue({ code: 'custom', message: 'Duplicate customApi name in case' });
});
/** Binding joined with the function's metadata (documentation for debug / integration). */
export const CustomApiDefinitionSchema = CustomFeatureMetaSchema.omit({ name: true }).extend({ name: CustomApiNameSchema, featureName: CustomApiNameSchema }).strict();
export type CustomApiDefinition = z.infer<typeof CustomApiDefinitionSchema>;
export const ReleaseSchema = z.object({
  revision: IdSchema,
  manifestHash: HashSchema,
  createdAt: z.number(),
  sourceDraftVersion: z.number().int(),
  document: SceneDocumentSchema,
  customApis: z.array(CustomApiBindingSchema).optional(),
}).strict();
export type Release = z.infer<typeof ReleaseSchema>;
export interface NodeRef { entityId: string; nodeKey?: string }
export const SceneSummarySchema = z.object({
  sceneId: IdSchema,
  name: z.string(),
  draftVersion: z.number().int(),
  publishedRevision: IdSchema.nullable(),
  updatedAt: z.number().optional(),
  publishedAt: z.number().nullable().optional(),
  entityCount: z.number().int().nonnegative().optional(),
  assetCount: z.number().int().nonnegative().optional(),
  semanticCount: z.number().int().nonnegative().optional(),
  contract: z.string().nullable().optional(),
  customApiCount: z.number().int().nonnegative().optional(),
}).strict();
export type SceneSummary = z.infer<typeof SceneSummarySchema>;
export const SessionSchema = z.object({ role: RoleSchema, username: z.string().optional(), projectId: z.literal(PROJECT_ID), mode: z.literal('local-development') }).strict();
export const ApiErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  requestId: z.string(),
  details: z.unknown().optional(),
});
export { z };
export interface AssetProvider {
  metadata(ref: AssetRef, signal: AbortSignal): Promise<AssetMetadata>;
  binary(ref: AssetRef, signal: AbortSignal): Promise<ArrayBuffer>;
}

export function validateSceneAssets(doc: SceneDocument, assets: Map<string, AssetMetadata>): void {
  const findMetadata = (entityId: string) => {
    const entity = doc.entities.find(item => item.entityId === entityId);
    if (!entity?.assetRef) throw new TwinError('E_INVALID_ARGUMENT', `Entity ${entityId} has no model asset`);
    const metadata = assets.get(`${entity.assetRef.assetId}@${entity.assetRef.assetRevision}`);
    if (!metadata) throw new TwinError('E_ASSET_LOAD_FAILED', `Missing metadata for ${entityId}`);
    return metadata;
  };
  for (const entity of doc.entities) {
    if (entity.assetRef) {
      const metadata = findMetadata(entity.entityId);
      if (entity.renderMode === 'instanced' && metadata.clips.length) {
        throw new TwinError('E_CAPABILITY_UNAVAILABLE', `Animated asset ${entity.entityId} cannot use the P0 instancing path`);
      }
    }
  }
  for (const semantic of doc.semantics?.entities || []) {
    const metadata = findMetadata(semantic.ref.entityId);
    if (!metadata.nodes.some(node => node.nodeKey === semantic.ref.nodeKey)) {
      throw new TwinError('E_INVALID_ARGUMENT', `Semantic entity ${semantic.id} references node ${semantic.ref.nodeKey} that is not in asset ${metadata.assetId}`);
    }
  }
}

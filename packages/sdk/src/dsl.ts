/**
 * Scene-side DSL contract (0.1.0-draft) support:
 * - read + validate a delivered DSL bundle (scene.json / asset-lock.json / manifests / GLB) in the browser,
 * - import it into the platform as a versioned asset + case draft (semantic entities kept in `document.semantics`),
 * - execute the contract's core commands against a loaded viewer with closed, three-state results.
 */
import {
  IdSchema, PROJECT_ID, TwinError, parseScene, parseWith, uuid, z,
  type AssetMetadata, type AssetVersion, type Draft, type NodeRef, type SceneDocument, type SemanticEntity, type Semantics,
} from '@twin/contracts';
import type { TwinViewer } from '@twin/runtime';
import type { TwinPlatformClient } from './client.js';
import { sha256Hex } from './sha256.js';

export const DSL_CONTRACT_VERSION = '0.1.0-draft';
export const DSL_CORE_COMMANDS = [
  'camera.focus', 'camera.flyToView', 'camera.reset', 'selection.set',
  'visibility.set', 'highlight.set', 'highlight.clear', 'scene.resetSession',
] as const;
export type DslCommandType = typeof DSL_CORE_COMMANDS[number];
export const DSL_ERROR_CODES = [
  'INVALID_ARGUMENT', 'SCENE_NOT_READY', 'STALE_SCENE_INSTANCE', 'ENTITY_NOT_FOUND', 'CAPABILITY_UNAVAILABLE',
  'RESOURCE_FAILED', 'COMMAND_SUPERSEDED', 'TIMEOUT', 'DISPOSED', 'COMMAND_ID_CONFLICT', 'PERMISSION_DENIED',
] as const;
export type DslErrorCode = typeof DSL_ERROR_CODES[number];

/* ----------------------------------------------------------------- bundle schemas (lenient on extras) */
const Vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const Quat = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]);
const LocalPath = z.string().min(1).max(512).refine(value => !/^([a-z]+:|\/|\\)/i.test(value) && !value.split(/[\\/]/).includes('..'), 'Path must stay inside the bundle');
const DslSceneSchema = z.object({
  schemaVersion: z.string(),
  sceneId: z.string().min(1).max(128),
  revision: z.string().min(1).max(128),
  assetLockRef: LocalPath,
  models: z.array(z.object({
    id: IdSchema, assetRef: z.string().min(1).max(128), required: z.boolean().default(true),
    transform: z.object({ position: Vec3, quaternion: Quat, scale: Vec3 }),
  }).passthrough()).min(1).max(100),
  entities: z.array(z.object({
    id: IdSchema, name: z.string().min(1).max(256), kind: z.string().min(1).max(128),
    businessId: z.string().max(256).optional(), parentId: IdSchema.nullable().optional(), tags: z.array(z.string().max(64)).max(32).default([]),
    renderRef: z.object({ modelId: IdSchema, nodeId: IdSchema }), capabilities: z.array(z.string().max(64)).max(32).default([]),
  }).passthrough()).max(10000).default([]),
  camera: z.object({
    initialViewId: IdSchema.optional(),
    views: z.array(z.object({ id: IdSchema, position: Vec3, target: Vec3, fov: z.number().min(1).max(179).optional() }).passthrough()).max(100).default([]),
  }).passthrough().default({ views: [] }),
  presentation: z.record(z.string().max(128)).default({}),
  bindings: z.array(z.record(z.unknown())).max(5000).default([]),
  interactions: z.array(z.record(z.unknown())).max(5000).default([]),
  requiredCapabilities: z.array(z.string().max(64)).max(64).default([]),
  plugins: z.array(z.record(z.unknown())).max(100).default([]),
}).passthrough();
type DslScene = z.infer<typeof DslSceneSchema>;
const VariantSchema = z.object({ id: z.string().min(1).max(64), file: LocalPath, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).passthrough();
const DslLockSchema = z.object({
  schemaVersion: z.string(), sceneId: z.string(), revision: z.string(),
  entries: z.array(z.object({
    assetRef: z.string().min(1).max(128), assetId: IdSchema, version: z.string().min(1).max(64),
    manifestRef: LocalPath, variants: z.array(VariantSchema).min(1).max(16),
  }).passthrough()).min(1).max(100),
}).passthrough();
type DslLock = z.infer<typeof DslLockSchema>;
const DslManifestSchema = z.object({
  schemaVersion: z.string(), assetId: IdSchema, version: z.string(), synthetic: z.boolean().default(false),
  nodes: z.array(z.object({ nodeId: IdSchema, name: z.string().max(256).default('') }).passthrough()).min(1).max(20000),
  variants: z.array(VariantSchema.extend({ nodeIds: z.array(IdSchema).default([]), requiredDecoders: z.array(z.string()).default([]) })).min(1).max(16),
}).passthrough();
type DslManifest = z.infer<typeof DslManifestSchema>;
const DslRegistrySchema = z.object({
  schemaVersion: z.string(), environments: z.array(z.string()).default([]), stateStyles: z.array(z.string()).default([]),
  dataSources: z.array(z.string()).default([]), capabilities: z.array(z.string()).default([]),
  plugins: z.array(z.record(z.unknown())).default([]),
}).passthrough();
type DslRegistry = z.infer<typeof DslRegistrySchema>;
const PackageManifestSchema = z.object({
  files: z.array(z.object({ path: LocalPath, bytes: z.number().int().nonnegative().optional(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).passthrough()).max(5000),
}).passthrough();

/* ----------------------------------------------------------------- bundle reading */
export interface DslBundleFile { /** Relative path with '/' separators, e.g. `demo/scene/scene.json`. */ path: string; file: Blob }
export interface DslDiagnostic { level: 'error' | 'warning' | 'info'; code: string; file?: string; message: string }
export interface DslGltfNode { index: number; name: string; parent: number | null; twinNodeId?: string }
export interface DslBundleAsset {
  assetRef: string; assetId: string; version: string; manifest: DslManifest;
  variant: { id: string; file: string; sha256: string }; blob: Blob | null; nodes: DslGltfNode[];
  /** manifest nodeId → glTF node index */
  mapping: Map<string, number>; extensionsUsed: string[]; extensionsRequired: string[];
}
export interface DslBundle {
  root: string; scene: DslScene; lock: DslLock | null; registry: DslRegistry | null;
  assets: DslBundleAsset[]; packageSha256?: string; diagnostics: DslDiagnostic[];
  stats: { files: number; bytes: number; models: number; entities: number; views: number; bindings: number; interactions: number };
  /** Optional sample files shipped with the bundle. */
  commands: Array<Record<string, unknown>>; liveData: Record<string, unknown> | null;
  readonly valid: boolean;
}
export interface ReadDslBundleOptions { onProgress?: (message: string) => void }

const normalize = (value: string) => value.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/{2,}/g, '/');
const dirname = (value: string) => value.includes('/') ? value.slice(0, value.lastIndexOf('/') + 1) : '';
const SUPPORTED_REQUIRED = new Set(['KHR_materials_unlit', 'KHR_materials_clearcoat', 'KHR_materials_transmission', 'KHR_materials_ior',
  'KHR_materials_specular', 'KHR_materials_sheen', 'KHR_materials_volume', 'KHR_materials_emissive_strength', 'KHR_materials_iridescence',
  'KHR_materials_anisotropy', 'KHR_texture_transform', 'KHR_mesh_quantization', 'EXT_meshopt_compression', 'EXT_texture_webp', 'EXT_texture_avif']);

async function readJson(blob: Blob): Promise<unknown> { return JSON.parse(await blob.text()); }
function issueText(error: z.ZodError): string {
  const issue = error.issues[0];
  return `${issue.path.join('.') || '(root)'}: ${issue.message}`;
}
/** Reads the JSON chunk of a GLB 2.0 file. */
export async function readGlbJson(blob: Blob): Promise<{ nodes?: Array<Record<string, unknown>>; scenes?: Array<{ nodes?: number[] }>; scene?: number; extensionsUsed?: string[]; extensionsRequired?: string[] }> {
  const header = new DataView(await blob.slice(0, 20).arrayBuffer());
  if (header.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2) throw new TwinError('E_UNSUPPORTED_ASSET', 'Not a GLB 2.0 file');
  const length = header.getUint32(12, true);
  if (header.getUint32(16, true) !== 0x4e4f534a || length > 64 * 1024 * 1024) throw new TwinError('E_UNSUPPORTED_ASSET', 'GLB JSON chunk missing or too large');
  return JSON.parse(new TextDecoder().decode(await blob.slice(20, 20 + length).arrayBuffer()));
}

/** Reads and validates a DSL bundle from a list of files (e.g. a selected folder). Never throws for content problems; see `diagnostics`. */
export async function readDslBundle(input: DslBundleFile[], options: ReadDslBundleOptions = {}): Promise<DslBundle> {
  const diagnostics: DslDiagnostic[] = [];
  const add = (level: DslDiagnostic['level'], code: string, message: string, file?: string) => diagnostics.push({ level, code, message, file });
  const files = new Map(input.map(item => [normalize(item.path), item.file]));
  const progress = (message: string) => { try { options.onProgress?.(message); } catch { /* listener errors are ignored */ } };
  const empty = (): DslBundle => ({
    root: '', scene: undefined as never, lock: null, registry: null, assets: [], diagnostics, commands: [], liveData: null,
    stats: { files: files.size, bytes: [...files.values()].reduce((sum, blob) => sum + blob.size, 0), models: 0, entities: 0, views: 0, bindings: 0, interactions: 0 },
    get valid() { return false; },
  });

  // 1. locate scene.json (shortest path whose JSON looks like a DSL scene)
  progress('定位 scene.json');
  let sceneRaw: unknown;
  let root = '';
  const candidates = [...files.keys()].filter(name => name === 'scene.json' || name.endsWith('/scene.json')).sort((a, b) => a.length - b.length);
  for (const candidate of candidates) {
    try {
      const parsed = await readJson(files.get(candidate)!) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && 'assetLockRef' in parsed && 'models' in parsed) { sceneRaw = parsed; root = dirname(candidate); break; }
    } catch { add('error', 'SCHEMA_INVALID', '无法解析为 JSON', candidate); }
  }
  if (!sceneRaw) { add('error', 'SCENE_NOT_FOUND', '未找到符合合同的 scene.json（需包含 assetLockRef 与 models）'); return empty(); }
  const at = (relative: string) => files.get(normalize(root + relative));
  const sceneFile = `${root}scene.json`;
  const sceneParsed = DslSceneSchema.safeParse(sceneRaw);
  if (!sceneParsed.success) { add('error', 'SCHEMA_INVALID', issueText(sceneParsed.error), sceneFile); return empty(); }
  const scene = sceneParsed.data;
  if (scene.schemaVersion !== DSL_CONTRACT_VERSION) add('warning', 'CONTRACT_VERSION', `合同版本 ${scene.schemaVersion}，平台按 ${DSL_CONTRACT_VERSION} 解析`, sceneFile);

  // 2. package manifest (integrity of the delivered payload)
  let packageSha256: string | undefined;
  const packageName = [...files.keys()].filter(name => name.endsWith('package.manifest.json')).sort((a, b) => a.length - b.length)[0];
  if (packageName) {
    progress('校验交付包清单');
    const packageRoot = dirname(packageName);
    const manifestBlob = files.get(packageName)!;
    packageSha256 = await sha256Hex(await manifestBlob.arrayBuffer());
    const declared = files.get(`${packageRoot}package.manifest.sha256`);
    if (declared) {
      const expected = (await declared.text()).trim().split(/\s+/)[0]?.toLowerCase();
      if (expected !== packageSha256) add('error', 'PACKAGE_HASH_MISMATCH', '交付包清单摘要与 package.manifest.sha256 不一致', packageName);
    }
    try {
      const pack = parseWith(PackageManifestSchema, await readJson(manifestBlob));
      let checked = 0;
      for (const entry of pack.files) {
        const blob = files.get(normalize(packageRoot + entry.path));
        if (!blob) { add('error', 'PACKAGE_FILE_MISSING', `清单列出的文件缺失`, entry.path); continue; }
        if (entry.bytes !== undefined && entry.bytes !== blob.size) { add('error', 'PACKAGE_FILE_SIZE', `文件大小 ${blob.size} 与清单 ${entry.bytes} 不符`, entry.path); continue; }
        if (blob.size < 8 * 1024 * 1024) {
          if (await sha256Hex(await blob.arrayBuffer()) !== entry.sha256) add('error', 'PACKAGE_FILE_HASH', '文件摘要与清单不一致', entry.path);
          else checked++;
        }
      }
      add('info', 'PACKAGE_VERIFIED', `交付包清单 ${pack.files.length} 个文件；已校验摘要 ${checked} 个（大文件在资产步骤校验）`, packageName);
    } catch (error) { add('error', 'SCHEMA_INVALID', error instanceof TwinError ? `交付包清单格式错误` : String(error), packageName); }
  } else add('info', 'PACKAGE_MANIFEST_ABSENT', '未提供 package.manifest.json，仅校验资产锁中的文件摘要');

  // 3. lock / registry / manifests
  let lock: DslLock | null = null;
  const lockBlob = at(scene.assetLockRef);
  if (!lockBlob) add('error', 'FILE_NOT_FOUND', `assetLockRef 指向的文件不存在：${scene.assetLockRef}`, sceneFile);
  else {
    const parsed = DslLockSchema.safeParse(await readJson(lockBlob).catch(() => null));
    if (!parsed.success) add('error', 'SCHEMA_INVALID', issueText(parsed.error), root + scene.assetLockRef);
    else {
      lock = parsed.data;
      if (lock.sceneId !== scene.sceneId || lock.revision !== scene.revision) add('error', 'SCENE_LOCK_MISMATCH', `锁文件 ${lock.sceneId}@${lock.revision} 与场景 ${scene.sceneId}@${scene.revision} 不一致`, root + scene.assetLockRef);
    }
  }
  let registry: DslRegistry | null = null;
  const registryBlob = at('registry.json');
  if (registryBlob) {
    const parsed = DslRegistrySchema.safeParse(await readJson(registryBlob).catch(() => null));
    if (parsed.success) registry = parsed.data; else add('error', 'SCHEMA_INVALID', issueText(parsed.error), `${root}registry.json`);
  } else add('warning', 'REGISTRY_ABSENT', '未提供 registry.json，跳过环境/样式/数据源登记检查');

  const assets: DslBundleAsset[] = [];
  const usedRefs = new Set(scene.models.map(model => model.assetRef));
  for (const entry of lock?.entries || []) {
    if (!usedRefs.has(entry.assetRef)) { add('info', 'ASSET_UNUSED', `锁中资产 ${entry.assetRef} 未被模型引用，跳过`); continue; }
    const manifestPath = root + entry.manifestRef;
    const manifestBlob = files.get(normalize(manifestPath));
    if (!manifestBlob) { add('error', 'FILE_NOT_FOUND', `资产清单缺失：${entry.manifestRef}`, manifestPath); continue; }
    const parsed = DslManifestSchema.safeParse(await readJson(manifestBlob).catch(() => null));
    if (!parsed.success) { add('error', 'SCHEMA_INVALID', issueText(parsed.error), manifestPath); continue; }
    const manifest = parsed.data;
    if (manifest.assetId !== entry.assetId || manifest.version !== entry.version) add('error', 'ASSET_LOCK_MISMATCH', `清单 ${manifest.assetId}@${manifest.version} 与锁 ${entry.assetId}@${entry.version} 不一致`, manifestPath);
    const variant = entry.variants.find(item => ['standard', 'baseline', 'default'].includes(item.id)) || entry.variants[0];
    const declared = manifest.variants.find(item => item.id === variant.id);
    if (!declared || declared.file !== variant.file || declared.sha256 !== variant.sha256) add('error', 'ASSET_LOCK_MISMATCH', `变体 ${variant.id} 在锁与清单中声明不一致`, manifestPath);
    if (entry.variants.length > 1) add('info', 'VARIANT_SELECTED', `资产 ${entry.assetRef} 有 ${entry.variants.length} 个画质变体，导入 ${variant.id}`);
    const unsupportedDecoders = (declared?.requiredDecoders || []).filter(name => !SUPPORTED_REQUIRED.has(name));
    if (unsupportedDecoders.length) add('error', 'DECODER_UNSUPPORTED', `需要平台未启用的解码器：${unsupportedDecoders.join(', ')}`, manifestPath);
    const blob = files.get(normalize(root + variant.file)) || null;
    const asset: DslBundleAsset = {
      assetRef: entry.assetRef, assetId: entry.assetId, version: entry.version, manifest, variant: { id: variant.id, file: variant.file, sha256: variant.sha256 },
      blob, nodes: [], mapping: new Map(), extensionsUsed: [], extensionsRequired: [],
    };
    assets.push(asset);
    if (!blob) { add('error', 'FILE_NOT_FOUND', `GLB 文件缺失：${variant.file}`, root + variant.file); continue; }
    progress(`计算 ${variant.file.split('/').pop()} 摘要（${(blob.size / 1048576).toFixed(1)} MiB）`);
    const actual = await sha256Hex(await blob.arrayBuffer());
    if (actual !== variant.sha256) { add('error', 'ASSET_HASH_MISMATCH', `GLB 实际摘要 ${actual.slice(0, 12)}… 与锁 ${variant.sha256.slice(0, 12)}… 不一致`, root + variant.file); continue; }
    if (blob.size > 500 * 1024 * 1024) { add('error', 'ASSET_TOO_LARGE', 'GLB 超过 500 MiB', root + variant.file); continue; }
    progress('解析 GLB 节点');
    try {
      const gltf = await readGlbJson(blob);
      asset.extensionsUsed = gltf.extensionsUsed || [];
      asset.extensionsRequired = gltf.extensionsRequired || [];
      const nodes = gltf.nodes || [];
      const parents = new Map<number, number>();
      nodes.forEach((node, index) => { for (const child of (node.children as number[] | undefined) || []) parents.set(child, index); });
      asset.nodes = nodes.map((node, index) => {
        const extras = node.extras as Record<string, unknown> | undefined;
        return { index, name: typeof node.name === 'string' && node.name ? node.name : `node_${index}`, parent: parents.get(index) ?? null, twinNodeId: typeof extras?.twinNodeId === 'string' ? extras.twinNodeId : undefined };
      });
      const unsupported = asset.extensionsRequired.filter(name => !SUPPORTED_REQUIRED.has(name));
      if (unsupported.length) add('error', 'EXTENSION_UNSUPPORTED', `GLB 必需扩展平台未启用：${unsupported.join(', ')}`, root + variant.file);
      if (asset.extensionsUsed.includes('KHR_lights_punctual')) add('info', 'MODEL_LIGHTS', '模型自带 KHR_lights_punctual 灯光，运行时按 glTF 加载器默认行为保留', root + variant.file);
      const byTwinId = new Map<string, number>();
      const byName = new Map<string, number[]>();
      for (const node of asset.nodes) {
        if (node.twinNodeId) {
          if (byTwinId.has(node.twinNodeId)) add('error', 'DUPLICATE_ID', `GLB 中 twinNodeId 重复：${node.twinNodeId}`, root + variant.file);
          byTwinId.set(node.twinNodeId, node.index);
        }
        byName.set(node.name, [...(byName.get(node.name) || []), node.index]);
      }
      let byNameCount = 0;
      for (const node of manifest.nodes) {
        let index = byTwinId.get(node.nodeId);
        if (index === undefined) {
          const named = byName.get(node.name) || [];
          if (named.length === 1) { index = named[0]; byNameCount++; }
        }
        if (index === undefined) add('error', 'NODE_NOT_FOUND', `清单节点 ${node.nodeId} 在 GLB 中找不到（无 extras.twinNodeId，名称也无法唯一匹配）`, manifestPath);
        else asset.mapping.set(node.nodeId, index);
      }
      add('info', 'NODE_MAPPING', `节点映射 ${asset.mapping.size}/${manifest.nodes.length}${byNameCount ? `（其中 ${byNameCount} 个按名称匹配）` : '（全部来自 extras.twinNodeId）'}`, root + variant.file);
    } catch (error) { add('error', 'ASSET_UNREADABLE', error instanceof Error ? error.message : String(error), root + variant.file); }
  }

  // 4. references inside the scene
  const lockRefs = new Set((lock?.entries || []).map(entry => entry.assetRef));
  const models = new Map(scene.models.map(model => [model.id, model]));
  if (models.size !== scene.models.length) add('error', 'DUPLICATE_ID', '模型 id 重复', sceneFile);
  for (const model of scene.models) {
    if (lock && !lockRefs.has(model.assetRef)) add('error', 'ASSET_NOT_FOUND', `模型 ${model.id} 引用的资产 ${model.assetRef} 不在锁文件中`, sceneFile);
    const q = model.transform.quaternion;
    if (Math.abs(Math.hypot(...q) - 1) > 1e-3) add('error', 'INVALID_QUATERNION', `模型 ${model.id} 四元数未归一化`, sceneFile);
    if (model.transform.scale.some(value => value <= 0)) add('error', 'INVALID_TRANSFORM', `模型 ${model.id} 缩放必须为正数`, sceneFile);
  }
  const entityIds = new Set<string>();
  const capabilitySet = new Set(registry?.capabilities || DSL_CORE_COMMANDS);
  for (const entity of scene.entities) {
    if (entityIds.has(entity.id)) add('error', 'DUPLICATE_ID', `实体 id 重复：${entity.id}`, sceneFile);
    entityIds.add(entity.id);
    const model = models.get(entity.renderRef.modelId);
    if (!model) { add('error', 'MODEL_NOT_FOUND', `实体 ${entity.id} 引用的模型 ${entity.renderRef.modelId} 不存在`, sceneFile); continue; }
    const asset = assets.find(item => item.assetRef === model.assetRef);
    if (asset && !asset.manifest.nodes.some(node => node.nodeId === entity.renderRef.nodeId)) add('error', 'NODE_NOT_FOUND', `实体 ${entity.id} 引用的节点 ${entity.renderRef.nodeId} 未在资产清单中声明`, sceneFile);
    for (const capability of entity.capabilities) if (!capabilitySet.has(capability)) add('warning', 'CAPABILITY_UNDECLARED', `实体 ${entity.id} 的能力 ${capability} 未在注册表中登记`, sceneFile);
  }
  for (const entity of scene.entities) if (entity.parentId && !entityIds.has(entity.parentId)) add('error', 'PARENT_NOT_FOUND', `实体 ${entity.id} 的父实体 ${entity.parentId} 不存在`, sceneFile);
  const viewIds = new Set(scene.camera.views.map(view => view.id));
  if (scene.camera.initialViewId && !viewIds.has(scene.camera.initialViewId)) add('error', 'VIEW_NOT_FOUND', `初始视角 ${scene.camera.initialViewId} 不存在`, sceneFile);
  if (registry) {
    const { environmentRef, stateStyleRef } = scene.presentation;
    if (environmentRef && !registry.environments.includes(environmentRef)) add('error', 'REGISTRY_NOT_FOUND', `环境预设 ${environmentRef} 未登记`, sceneFile);
    if (stateStyleRef && !registry.stateStyles.includes(stateStyleRef)) add('error', 'REGISTRY_NOT_FOUND', `状态样式 ${stateStyleRef} 未登记`, sceneFile);
    for (const binding of scene.bindings) {
      if (typeof binding.sourceId === 'string' && !registry.dataSources.includes(binding.sourceId)) add('error', 'DATA_SOURCE_NOT_FOUND', `绑定 ${String(binding.id)} 的数据源 ${binding.sourceId} 未登记`, sceneFile);
    }
    for (const capability of scene.requiredCapabilities) if (!registry.capabilities.includes(capability)) add('error', 'CAPABILITY_UNAVAILABLE', `所需能力 ${capability} 未登记`, sceneFile);
  }
  if (scene.presentation.environmentRef || scene.presentation.stateStyleRef) add('info', 'PRESET_CONTENT', '环境/状态样式预设只有名称，平台保留引用，使用默认环境与高亮样式');
  for (const binding of scene.bindings) {
    const target = binding.target as { entityId?: string } | undefined;
    if (target?.entityId && !entityIds.has(target.entityId)) add('error', 'ENTITY_NOT_FOUND', `绑定 ${String(binding.id)} 指向不存在的实体 ${target.entityId}`, sceneFile);
  }
  for (const interaction of scene.interactions) {
    const event = interaction.event as { entityId?: string } | undefined;
    if (event?.entityId && !entityIds.has(event.entityId)) add('error', 'ENTITY_NOT_FOUND', `交互 ${String(interaction.id)} 指向不存在的实体 ${event.entityId}`, sceneFile);
    for (const action of (interaction.actions as Array<{ type?: string }> | undefined) || []) {
      if (!DSL_CORE_COMMANDS.includes(action.type as DslCommandType)) add('error', 'UNKNOWN_COMMAND', `交互 ${String(interaction.id)} 使用了未知动作 ${String(action.type)}`, sceneFile);
    }
  }
  if (scene.plugins.length) add('warning', 'PLUGIN_IGNORED', `场景声明了 ${scene.plugins.length} 个插件；插件只有元数据，平台不会执行`, sceneFile);

  let commands: Array<Record<string, unknown>> = [];
  const commandsBlob = at('commands.json');
  if (commandsBlob) { try { const value = await readJson(commandsBlob); if (Array.isArray(value)) commands = value as Array<Record<string, unknown>>; } catch { add('warning', 'SCHEMA_INVALID', 'commands.json 无法解析', `${root}commands.json`); } }
  let liveData: Record<string, unknown> | null = null;
  const liveBlob = at('live-data.json');
  if (liveBlob) { try { liveData = await readJson(liveBlob) as Record<string, unknown>; } catch { add('warning', 'SCHEMA_INVALID', 'live-data.json 无法解析', `${root}live-data.json`); } }

  return {
    root, scene, lock, registry, assets, packageSha256, diagnostics, commands, liveData,
    stats: {
      files: files.size, bytes: [...files.values()].reduce((sum, blob) => sum + blob.size, 0), models: scene.models.length,
      entities: scene.entities.length, views: scene.camera.views.length, bindings: scene.bindings.length, interactions: scene.interactions.length,
    },
    get valid() { return !diagnostics.some(item => item.level === 'error'); },
  };
}

/* ----------------------------------------------------------------- conversion to platform documents */
/** Quaternion [x,y,z,w] → XYZ Euler radians (three.js convention used by the runtime). */
export function quaternionToEuler([x, y, z, w]: [number, number, number, number]): [number, number, number] {
  const m11 = 1 - 2 * (y * y + z * z), m12 = 2 * (x * y - w * z), m13 = 2 * (x * z + w * y);
  const m22 = 1 - 2 * (x * x + z * z), m23 = 2 * (y * z - w * x), m32 = 2 * (y * z + w * x), m33 = 1 - 2 * (x * x + y * y);
  const ey = Math.asin(Math.min(1, Math.max(-1, m13)));
  const round = (value: number) => Math.abs(value) < 1e-12 ? 0 : value;
  return Math.abs(m13) < 0.9999999 ? [round(Math.atan2(-m23, m33)), round(ey), round(Math.atan2(-m12, m11))] : [round(Math.atan2(m32, m22)), round(ey), 0];
}

/** Asset metadata for the platform importer: nodeKey = DSL nodeId, nodeIndex pinned to the glTF node. */
export function dslAssetMetadata(bundle: DslBundle, asset: DslBundleAsset): AssetMetadata {
  const entityNames = new Map<string, string>();
  for (const entity of bundle.scene.entities) {
    const model = bundle.scene.models.find(item => item.id === entity.renderRef.modelId);
    if (model?.assetRef === asset.assetRef) entityNames.set(entity.renderRef.nodeId, entity.name);
  }
  const keyByIndex = new Map<number, string>();
  for (const [nodeId, index] of asset.mapping) keyByIndex.set(index, nodeId);
  const nodes = asset.manifest.nodes.filter(node => asset.mapping.has(node.nodeId)).map(node => {
    const index = asset.mapping.get(node.nodeId)!;
    let parent = asset.nodes[index]?.parent ?? null;
    while (parent !== null && !keyByIndex.has(parent)) parent = asset.nodes[parent]?.parent ?? null;
    return {
      nodeKey: node.nodeId, nodeIndex: index, nodeName: asset.nodes[index].name,
      name: (entityNames.get(node.nodeId) || node.name || asset.nodes[index].name).slice(0, 256),
      parentKey: parent === null ? null : keyByIndex.get(parent)!,
      pivot: [0, 0, 0] as [number, number, number], motionAxis: [0, 1, 0] as [number, number, number], explodeOffset: [0, 0, 0] as [number, number, number],
    };
  });
  return {
    schemaVersion: '1.0.0', assetId: asset.assetId, name: `${asset.assetId}@${asset.version}`,
    coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
    source: {
      format: 'glb', synthetic: asset.manifest.synthetic, licenseAcknowledged: true,
      description: `DSL ${bundle.scene.schemaVersion} · ${bundle.scene.sceneId}@${bundle.scene.revision} · ${asset.assetId}@${asset.version} · variant ${asset.variant.id} · sha256 ${asset.variant.sha256}`,
    },
    nodes, clips: [],
  };
}

/** Builds the platform case draft (models → entities, views → bookmarks, DSL entities → semantics). */
export function dslSceneDocument(bundle: DslBundle, assets: Map<string, AssetVersion>, options: { sceneId: string; name: string }): SceneDocument {
  const { scene } = bundle;
  const views = [...scene.camera.views].sort((a, b) => Number(b.id === scene.camera.initialViewId) - Number(a.id === scene.camera.initialViewId));
  const refs = new Map<string, AssetVersion>();
  for (const model of scene.models) {
    const asset = assets.get(model.assetRef);
    if (!asset) throw new TwinError('E_ASSET_LOAD_FAILED', `Asset ${model.assetRef} was not imported`);
    refs.set(`${asset.assetId}@${asset.assetRevision}`, asset);
  }
  const semantics: Semantics = {
    contract: scene.schemaVersion,
    source: { sceneId: scene.sceneId, revision: scene.revision, ...(bundle.packageSha256 ? { packageSha256: bundle.packageSha256 } : {}), importedAt: Date.now() },
    entities: scene.entities.map((entity): SemanticEntity => ({
      id: entity.id, name: entity.name, kind: entity.kind, ...(entity.businessId ? { businessId: entity.businessId } : {}),
      parentId: entity.parentId ?? null, tags: entity.tags, ref: { entityId: entity.renderRef.modelId, nodeKey: entity.renderRef.nodeId }, capabilities: entity.capabilities,
    })),
    views: views.map(view => ({ id: view.id, ...(view.fov ? { fov: view.fov } : {}) })),
    presentation: scene.presentation, bindings: scene.bindings, interactions: scene.interactions, requiredCapabilities: scene.requiredCapabilities,
  };
  return parseScene({
    schemaVersion: '1.0.0', projectId: PROJECT_ID, sceneId: options.sceneId, sceneRevision: 'draft', name: options.name,
    coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
    assets: [...refs.values()].map(asset => ({ assetId: asset.assetId, assetRevision: asset.assetRevision, contentHash: asset.contentHash, metadataHash: asset.metadataHash })),
    entities: scene.models.map(model => {
      const asset = assets.get(model.assetRef)!;
      return {
        entityId: model.id, name: model.id, kind: 'model', parentId: null,
        assetRef: { assetId: asset.assetId, assetRevision: asset.assetRevision },
        transform: { position: model.transform.position, rotation: quaternionToEuler(model.transform.quaternion), scale: model.transform.scale },
        visible: true, renderMode: 'standard', material: {}, customData: { dslModel: true, required: model.required },
      };
    }),
    bookmarks: views.map(view => ({ id: view.id, name: view.id, position: view.position, target: view.target })),
    environment: { background: '#101c2c', ground: true },
    semantics,
  });
}

export interface DslImportProgress { stage: 'upload' | 'validate' | 'scene'; message: string; percent: number }
export interface ImportDslOptions {
  sceneId: string; name: string; licenseAcknowledged: true;
  onProgress?: (progress: DslImportProgress) => void; signal?: AbortSignal; pollMs?: number;
}
/** Imports a validated bundle: uploads each locked GLB as a platform asset (worker-validated), then creates the case draft. */
export async function importDslBundle(client: TwinPlatformClient, bundle: DslBundle, options: ImportDslOptions): Promise<{ draft: Draft; assets: AssetVersion[] }> {
  if (!bundle.valid) throw new TwinError('E_INVALID_ARGUMENT', 'DSL bundle has validation errors', bundle.diagnostics.filter(item => item.level === 'error'));
  parseWith(IdSchema, options.sceneId);
  if (options.licenseAcknowledged !== true) throw new TwinError('E_INVALID_ARGUMENT', 'Confirm asset license before importing');
  const report = (stage: DslImportProgress['stage'], message: string, percent: number) => { try { options.onProgress?.({ stage, message, percent }); } catch { /* ignore */ } };
  const imported = new Map<string, AssetVersion>();
  const total = bundle.assets.length;
  for (const [position, asset] of bundle.assets.entries()) {
    if (options.signal?.aborted) throw new TwinError('E_OPERATION_CANCELLED', 'Import cancelled');
    report('upload', `上传 ${asset.assetId}@${asset.version}（${((asset.blob?.size || 0) / 1048576).toFixed(1)} MiB）`, 5 + (position / total) * 60);
    const job = await client.importAsset(asset.blob!, dslAssetMetadata(bundle, asset));
    let current = job;
    const started = Date.now();
    while (current.status === 'queued' || current.status === 'running') {
      if (options.signal?.aborted) throw new TwinError('E_OPERATION_CANCELLED', 'Import cancelled');
      if (Date.now() - started > 10 * 60 * 1000) throw new TwinError('E_STORAGE', `Asset job ${job.id} did not finish within 10 minutes`);
      report('validate', `Worker 校验 ${asset.assetId}：${current.status}`, 10 + ((position + 0.5) / total) * 60);
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 800));
      current = await client.getJob(job.id);
    }
    if (current.status !== 'ready' || !current.assetRevision) throw new TwinError('E_ASSET_LOAD_FAILED', `${asset.assetId}: ${current.error?.code || 'FAILED'} ${current.error?.message || ''}`.trim());
    imported.set(asset.assetRef, await client.getAsset(current.assetId, current.assetRevision));
  }
  report('scene', '生成案例草稿', 85);
  const document = dslSceneDocument(bundle, imported, { sceneId: options.sceneId, name: options.name });
  const draft = await client.createScene(document);
  report('scene', '导入完成', 100);
  return { draft, assets: [...imported.values()] };
}

/* ----------------------------------------------------------------- command session */
export interface DslCommand { commandId: string; sceneInstanceId?: string; type: string; payload?: Record<string, unknown> }
export interface DslCommandResult {
  commandId: string; sceneInstanceId: string; type: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  data?: Record<string, unknown>;
  error?: { code: DslErrorCode; message: string };
}
export interface DslSessionOptions {
  /** Run scene `interactions` when a DSL entity is clicked (default true). */
  interactions?: boolean;
  /** Colour per `styleRef` for highlight.set; unknown refs use `highlightColor`. */
  styles?: Record<string, string>;
  highlightColor?: string;
  onResult?: (result: DslCommandResult, command: DslCommand) => void;
}
export interface DslSession {
  /** Changes on every scene (re)load; commands carrying an older id are rejected as STALE_SCENE_INSTANCE. */
  readonly sceneInstanceId: string;
  readonly semantics: Semantics | null;
  entities(query?: { id?: string; kind?: string; tag?: string; name?: string; limit?: number }): SemanticEntity[];
  /** DSL entity owning a viewer node (walks node parents), e.g. for a picked node. */
  entityAt(ref: NodeRef | null): SemanticEntity | null;
  resolve(entityId: string): Required<NodeRef>;
  execute(command: DslCommand): Promise<DslCommandResult>;
  dispose(): void;
}
class DslFailure extends Error {
  constructor(readonly code: DslErrorCode, message: string, readonly cancelled = false) { super(message); }
}
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
};
const PayloadSchemas: Record<DslCommandType, z.ZodTypeAny> = {
  'camera.focus': z.object({ entityId: z.string(), durationMs: z.number().min(0).max(60000).default(800) }).strict(),
  'camera.flyToView': z.object({ viewId: z.string(), durationMs: z.number().min(0).max(60000).default(800) }).strict(),
  'camera.reset': z.object({ durationMs: z.number().min(0).max(60000).default(800) }).strict(),
  'selection.set': z.object({ entityIds: z.array(z.string()).max(1000) }).strict(),
  'visibility.set': z.object({ entityIds: z.array(z.string()).min(1).max(1000), visible: z.boolean() }).strict(),
  'highlight.set': z.object({ entityIds: z.array(z.string()).min(1).max(1000), channelId: IdSchema, styleRef: z.string().max(128).optional() }).strict(),
  'highlight.clear': z.object({ channelId: IdSchema }).strict(),
  'scene.resetSession': z.object({}).strict(),
};

/** Executes contract commands against a viewer whose loaded document carries `semantics`. */
export function createDslSession(viewer: TwinViewer, options: DslSessionOptions = {}): DslSession {
  // The runtime mints one instance id per successful load, so every session on the same load agrees on it.
  const currentInstance = () => viewer.scene.getInstanceId() || 'scene-unloaded';
  let semantics: Semantics | null = null;
  let disposed = false;
  const results = new Map<string, { key: string; promise: Promise<DslCommandResult> }>();
  const channels = new Set<string>();
  const refresh = () => {
    results.clear(); channels.clear();
    try { semantics = viewer.getState() === 'ready' ? viewer.scene.getDocument().semantics || null : null; } catch { semantics = null; }
  };
  refresh();
  const byId = () => new Map((semantics?.entities || []).map(entity => [entity.id, entity]));
  const entity = (id: string) => {
    const found = byId().get(id);
    if (!found) throw new DslFailure('ENTITY_NOT_FOUND', `DSL entity ${id} does not exist`);
    return found;
  };
  const require = (found: SemanticEntity, type: DslCommandType) => {
    if (found.capabilities.length && !found.capabilities.includes(type)) throw new DslFailure('CAPABILITY_UNAVAILABLE', `${found.id} does not declare ${type}`);
    return { entityId: found.ref.entityId, nodeKey: found.ref.nodeKey };
  };
  const guard = async <T>(operation: () => Promise<T>): Promise<T> => {
    try { return await operation(); }
    catch (error) {
      if (error instanceof DslFailure) throw error;
      if (error instanceof TwinError) {
        if (error.code === 'E_OPERATION_CANCELLED') throw new DslFailure('COMMAND_SUPERSEDED', 'Superseded by a newer camera operation or user input', true);
        if (error.code === 'E_VIEWER_DISPOSED') throw new DslFailure('DISPOSED', error.message, true);
        if (error.code === 'E_SCENE_NOT_READY') throw new DslFailure('SCENE_NOT_READY', error.message);
        if (error.code === 'E_ENTITY_NOT_FOUND') throw new DslFailure('ENTITY_NOT_FOUND', error.message);
        if (error.code === 'E_CAPABILITY_UNAVAILABLE') throw new DslFailure('CAPABILITY_UNAVAILABLE', error.message);
        if (error.code === 'E_INVALID_ARGUMENT') throw new DslFailure('INVALID_ARGUMENT', error.message);
      }
      throw new DslFailure('RESOURCE_FAILED', error instanceof Error ? error.message : String(error));
    }
  };
  const handlers: Record<DslCommandType, (payload: Record<string, unknown>) => Promise<Record<string, unknown>>> = {
    'camera.focus': async payload => {
      const ref = require(entity(String(payload.entityId)), 'camera.focus');
      await guard(() => viewer.camera.focus(ref, Number(payload.durationMs)));
      return { entityId: payload.entityId, viewReached: true };
    },
    'camera.flyToView': async payload => {
      const bookmark = viewer.scene.getDocument().bookmarks.find(item => item.id === payload.viewId);
      if (!bookmark) throw new DslFailure('INVALID_ARGUMENT', `View ${String(payload.viewId)} does not exist`);
      await guard(() => viewer.camera.flyTo(bookmark, Number(payload.durationMs)));
      return { viewId: payload.viewId, viewReached: true };
    },
    'camera.reset': async payload => {
      await guard(() => viewer.camera.resetPose(Number(payload.durationMs)));
      return { viewReached: true };
    },
    'selection.set': async payload => {
      const ids = payload.entityIds as string[];
      if (ids.length > 1) throw new DslFailure('CAPABILITY_UNAVAILABLE', 'The runtime supports single selection only');
      if (!ids.length) { await guard(async () => viewer.selection.set(null, 'dsl')); return { entityIds: [] }; }
      const ref = require(entity(ids[0]), 'selection.set');
      await guard(async () => viewer.selection.set(ref, 'dsl'));
      return { entityIds: ids };
    },
    'visibility.set': async payload => {
      const ids = payload.entityIds as string[];
      const refs = ids.map(id => require(entity(id), 'visibility.set'));
      await guard(async () => viewer.hierarchy.setNodeVisible(refs, Boolean(payload.visible)));
      return { entityIds: ids, visible: Boolean(payload.visible) };
    },
    'highlight.set': async payload => {
      const ids = payload.entityIds as string[];
      const refs = ids.map(id => require(entity(id), 'highlight.set'));
      const styled = typeof payload.styleRef === 'string' ? options.styles?.[payload.styleRef] : undefined;
      const color = styled || options.highlightColor || '#ec4899';
      await guard(async () => viewer.outline.set(`dsl.${String(payload.channelId)}`, refs, { color, glow: 0.4, thickness: 2, strength: 6 }));
      channels.add(String(payload.channelId));
      return { entityIds: ids, channelId: payload.channelId };
    },
    'highlight.clear': async payload => {
      await guard(async () => viewer.outline.remove(`dsl.${String(payload.channelId)}`));
      channels.delete(String(payload.channelId));
      return { channelId: payload.channelId };
    },
    'scene.resetSession': async () => {
      await guard(async () => {
        viewer.selection.set(null, 'dsl');
        for (const group of viewer.outline.list()) if (group.id.startsWith('dsl.')) viewer.outline.remove(group.id);
        viewer.hierarchy.showAllNodes();
      });
      channels.clear();
      return { restored: true };
    },
  };
  const run = async (command: DslCommand, current: string): Promise<DslCommandResult> => {
    const base = { commandId: command.commandId, sceneInstanceId: current, type: command.type };
    try {
      if (disposed) throw new DslFailure('DISPOSED', 'DSL session disposed', true);
      if (!DSL_CORE_COMMANDS.includes(command.type as DslCommandType)) throw new DslFailure('INVALID_ARGUMENT', `Unknown command ${command.type}`);
      if (command.sceneInstanceId && command.sceneInstanceId !== current) throw new DslFailure('STALE_SCENE_INSTANCE', `Command targets ${command.sceneInstanceId}; current instance is ${current}`);
      if (viewer.getState() !== 'ready') throw new DslFailure('SCENE_NOT_READY', `Viewer state is ${viewer.getState()}`);
      if (!semantics) throw new DslFailure('CAPABILITY_UNAVAILABLE', 'Loaded scene has no DSL semantics');
      const parsed = PayloadSchemas[command.type as DslCommandType].safeParse(command.payload || {});
      if (!parsed.success) throw new DslFailure('INVALID_ARGUMENT', issueText(parsed.error));
      const data = await handlers[command.type as DslCommandType](parsed.data);
      if (current !== currentInstance()) throw new DslFailure('STALE_SCENE_INSTANCE', 'Scene reloaded while the command was running', true);
      return { ...base, status: 'succeeded', data };
    } catch (error) {
      const failure = error instanceof DslFailure ? error : new DslFailure('RESOURCE_FAILED', error instanceof Error ? error.message : String(error));
      const cancelled = failure.cancelled && ['COMMAND_SUPERSEDED', 'TIMEOUT', 'DISPOSED'].includes(failure.code);
      return { ...base, status: cancelled ? 'cancelled' : 'failed', error: { code: failure.code, message: failure.message } };
    }
  };
  const execute = (command: DslCommand): Promise<DslCommandResult> => {
    const commandId = typeof command?.commandId === 'string' && command.commandId ? command.commandId : '';
    const current = currentInstance();
    if (!commandId) return Promise.resolve({ commandId: '', sceneInstanceId: current, type: String(command?.type), status: 'failed', error: { code: 'INVALID_ARGUMENT', message: 'commandId is required' } });
    const key = canonical({ type: command.type, payload: command.payload || {}, scene: command.sceneInstanceId || null });
    const previous = results.get(commandId);
    if (previous) {
      if (previous.key === key) return previous.promise;
      return Promise.resolve({ commandId, sceneInstanceId: current, type: command.type, status: 'failed', error: { code: 'COMMAND_ID_CONFLICT', message: `commandId ${commandId} was already used with different parameters` } });
    }
    const promise = run(command, current).then(result => { try { options.onResult?.(result, command); } catch { /* ignore */ } return result; });
    results.set(commandId, { key, promise });
    if (results.size > 512) results.delete(results.keys().next().value!);
    return promise;
  };
  const entityAt = (ref: NodeRef | null): SemanticEntity | null => {
    if (!ref || !semantics) return null;
    const owners = new Map<string, SemanticEntity>();
    for (const item of semantics.entities) if (item.ref.entityId === ref.entityId) owners.set(item.ref.nodeKey, item);
    if (!owners.size) return null;
    let key = ref.nodeKey;
    const nodes = new Map(viewer.hierarchy.getNodes(ref.entityId).map(node => [node.nodeKey, node.parentKey]));
    while (key) {
      const owner = owners.get(key);
      if (owner) return owner;
      key = nodes.get(key) || undefined;
    }
    return null;
  };
  let interacting = false;
  const offs = [
    viewer.events.on('scene.loaded', refresh),
    viewer.events.on('scene.unloaded', () => { semantics = null; results.clear(); channels.clear(); }),
    viewer.events.on('selection.changed', event => {
      if (options.interactions === false || event.source !== 'pointer' || interacting || !semantics) return;
      const owner = entityAt(event.selected);
      if (!owner) return;
      const matches = semantics.interactions.filter(item => {
        const trigger = item.event as { type?: string; entityId?: string } | undefined;
        return trigger?.type === 'entity.clicked' && (!trigger.entityId || trigger.entityId === owner.id);
      });
      if (!matches.length) return;
      interacting = true;
      void (async () => {
        try {
          for (const interaction of matches) {
            for (const action of (interaction.actions as Array<{ type: string; payload?: Record<string, unknown> }> | undefined) || []) {
              const result = await execute({ commandId: `ix-${uuid()}`, sceneInstanceId: currentInstance(), type: action.type, payload: action.payload });
              if (result.status !== 'succeeded') return;
            }
          }
        } finally { interacting = false; }
      })();
    }),
  ];
  return {
    get sceneInstanceId() { return currentInstance(); },
    get semantics() { return semantics ? structuredClone(semantics) : null; },
    entities: (query = {}) => {
      const list = (semantics?.entities || []).filter(item =>
        (!query.id || item.id === query.id) && (!query.kind || item.kind === query.kind) && (!query.tag || item.tags.includes(query.tag)) &&
        (!query.name || item.name.toLowerCase().includes(query.name.toLowerCase())));
      return structuredClone(list.slice(0, Math.max(1, Math.min(query.limit ?? 200, 1000))));
    },
    entityAt,
    resolve: id => { const found = byId().get(id); if (!found) throw new TwinError('E_ENTITY_NOT_FOUND', `DSL entity ${id} does not exist`); return { ...found.ref }; },
    execute,
    dispose: () => { if (disposed) return; disposed = true; for (const off of offs) off(); results.clear(); },
  };
}

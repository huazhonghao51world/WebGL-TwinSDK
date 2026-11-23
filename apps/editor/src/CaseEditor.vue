<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import {
  createDslSession, parseScene, removeSceneEntities, TwinError, uuid,
  type AssetVersion, type CustomApiBinding, type DslSession, type NodeMetadata, type NodeRef, type Release, type Role, type SceneDocument,
  type SemanticEntity, type TwinViewer, type Vec3, type ViewerMetrics,
} from '@twin/sdk';
import { SceneEditor } from '@twin/editor-kernel';
import ViewerPane from '../../shared/ViewerPane.vue';
import Icon from '../../shared/Icon.vue';
import AssetPreview from './AssetPreview.vue';
import NodePreview from './NodePreview.vue';
import ApiWorkbench from '../../debug/src/ApiWorkbench.vue';
import { apiRoot, bytes, client, copyText, download, message, number, relativeTime, siteUrl } from '../../shared/ui';

const props = defineProps<{ sceneId: string; role: Role }>();
const editor = shallowRef<SceneEditor | null>(null);
const document = shallowRef<SceneDocument | null>(null);
const assets = shallowRef<AssetVersion[]>([]);
const releases = shallowRef<Release[]>([]);
const draftVersion = ref(0);
const publishedRevision = ref<string | null>(null);
const selected = ref<NodeRef | null>(null);
const semanticId = ref<string | null>(null);
const busy = ref(false);
const loadError = ref('');
const notFound = ref(false);
const toasts = ref<Array<{ id: number; kind: 'error' | 'success' | 'notice'; text: string }>>([]);
const leftTab = ref<'outline' | 'assets'>('outline');
const rightTab = ref<'props' | 'views' | 'releases' | 'json'>('props');
const tool = ref<'translate' | 'rotate' | 'scale' | 'off'>('off');
const loaded = ref(false);
const metrics = shallowRef<ViewerMetrics | null>(null);
const search = ref('');
const nodeSearch = ref('');
const jsonText = ref('');
const previewAsset = shallowRef<AssetVersion | null>(null);
const hiddenSemantic = ref(new Set<string>());
const highlighted = ref(new Set<string>());
const mode = ref<'edit' | 'debug'>('edit');
const debugBaseline = shallowRef<SceneDocument | null>(null);
const workbench = ref<InstanceType<typeof ApiWorkbench> | null>(null);
const overlay = ref<HTMLElement | null>(null);
const switching = ref(false);
const viewerRef = shallowRef<TwinViewer | null>(null);
const expandedModel = ref<string | null>(null);
const expandedNodes = ref(new Set<string>());
const nodePreview = shallowRef<{ asset: AssetVersion; nodeKey: string } | null>(null);
const deliveryCode = ref<string | null>(null);
const codeCopied = ref(false);
const customApiBindings = shallowRef<CustomApiBinding[]>([]);
const bindingKey = (list: CustomApiBinding[] | undefined) => JSON.stringify([...(list || [])].sort((a, b) => a.name.localeCompare(b.name)));
async function loadCustomApis() { customApiBindings.value = (await client.customApis(props.sceneId)).bindings; }
async function loadDeliveryCode() {
  const codes = await client.listDeliveryCodes();
  deliveryCode.value = codes.find(code => code.sceneId === props.sceneId && code.enabled && (!code.expiresAt || Date.parse(code.expiresAt) > Date.now()))?.code || null;
}
async function copyCode() {
  if (deliveryCode.value && await copyText(deliveryCode.value)) { codeCopied.value = true; setTimeout(() => { codeCopied.value = false; }, 1500); }
}
async function issueCode() { deliveryCode.value = (await client.issueDeliveryCode(props.sceneId)).code; }
async function rotateCode() {
  if (!window.confirm('轮换后旧交付码立即失效，已接入的二开页面需要更换为新码。继续？')) return;
  deliveryCode.value = (await client.issueDeliveryCode(props.sceneId, true)).code;
  toast('success', '交付码已轮换');
}
const form = reactive({
  name: '', businessId: '', parentId: '', asset: '', visible: true,
  position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3, scale: [1, 1, 1] as Vec3,
  color: '#43b9a1', overrideColor: false, overridePbr: false, metalness: 0.45, roughness: 0.4,
});
let viewer: TwinViewer | null = null;
let session: DslSession | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let toastSeq = 1;

function toast(kind: 'error' | 'success' | 'notice', text: string) {
  const id = toastSeq++;
  toasts.value = [...toasts.value.slice(-3), { id, kind, text }];
  if (kind !== 'error') setTimeout(() => { toasts.value = toasts.value.filter(item => item.id !== id); }, 4200);
}
async function run(operation: () => unknown | Promise<unknown>) {
  try { await operation(); }
  catch (cause) {
    if (cause instanceof TwinError && cause.code === 'E_OPERATION_CANCELLED') return;
    toast('error', message(cause));
  }
}
const currentEntity = computed(() => document.value?.entities.find(entity => entity.entityId === selected.value?.entityId) || null);
const currentAsset = computed(() => assets.value.find(asset => asset.assetId === currentEntity.value?.assetRef?.assetId && asset.assetRevision === currentEntity.value.assetRef.assetRevision));
const currentNodes = computed(() => currentAsset.value?.metadata.nodes || []);
const currentNode = computed(() => currentNodes.value.find(node => node.nodeKey === selected.value?.nodeKey) || null);
const expandedEntity = computed(() => document.value?.entities.find(entity => entity.entityId === expandedModel.value) || null);
const expandedAsset = computed(() => assets.value.find(asset => asset.assetId === expandedEntity.value?.assetRef?.assetId && asset.assetRevision === expandedEntity.value?.assetRef?.assetRevision) || null);
const expandedChildren = computed(() => {
  const map = new Map<string | null, NodeMetadata[]>();
  for (const node of expandedAsset.value?.metadata.nodes || []) {
    const list = map.get(node.parentKey) || [];
    list.push(node);
    map.set(node.parentKey, list);
  }
  return map;
});
/** Visible rows of the expanded model's node tree (depth-first, collapsed branches skipped). */
const nodeRows = computed(() => {
  const text = nodeSearch.value.trim().toLowerCase();
  const nodes = expandedAsset.value?.metadata.nodes || [];
  if (text) return nodes.filter(node => `${node.name} ${node.nodeKey} ${node.nodeName}`.toLowerCase().includes(text)).slice(0, 300)
    .map(node => ({ node, depth: 0, children: expandedChildren.value.get(node.nodeKey)?.length || 0 }));
  const rows: Array<{ node: NodeMetadata; depth: number; children: number } | { more: string; depth: number; rest: number }> = [];
  const walk = (parent: string | null, depth: number) => {
    const list = expandedChildren.value.get(parent) || [];
    const limit = shownChildren.value.get(parent ?? '') ?? 100;
    for (const node of list.slice(0, limit)) {
      const children = expandedChildren.value.get(node.nodeKey)?.length || 0;
      rows.push({ node, depth, children });
      if (children && expandedNodes.value.has(node.nodeKey)) walk(node.nodeKey, depth + 1);
    }
    if (list.length > limit) rows.push({ more: parent ?? '', depth, rest: list.length - limit });
  };
  walk(null, 0);
  return rows;
});
/** Per-branch paging of very wide levels (flat exports often put 1000+ meshes under one node). */
const shownChildren = ref(new Map<string, number>());
function showMore(parent: string) {
  const next = new Map(shownChildren.value);
  next.set(parent, (next.get(parent) ?? 100) + 200);
  shownChildren.value = next;
}
const semantics = computed(() => document.value?.semantics || null);
const semanticEntities = computed(() => {
  const text = search.value.trim().toLowerCase();
  return (semantics.value?.entities || []).filter(entity => !text || `${entity.name} ${entity.id} ${entity.businessId || ''} ${entity.kind}`.toLowerCase().includes(text));
});
const currentSemantic = computed<SemanticEntity | null>(() => semantics.value?.entities.find(entity => entity.id === semanticId.value) || null);
const visibleEntities = computed(() => (document.value?.entities || []).filter(entity => `${entity.name} ${entity.businessId || ''} ${entity.entityId}`.toLowerCase().includes(search.value.toLowerCase())).slice(0, 150));
const dirty = computed(() => { document.value; return editor.value?.dirty || false; });
const latestRelease = computed(() => releases.value[0] || null);
const publishedRelease = computed(() => releases.value.find(release => release.revision === publishedRevision.value) || null);
const customApisChanged = computed(() => Boolean(publishedRelease.value) && bindingKey(publishedRelease.value?.customApis) !== bindingKey(customApiBindings.value));
const upToDate = computed(() => Boolean(publishedRelease.value && publishedRelease.value.sourceDraftVersion === draftVersion.value && !dirty.value && !customApisChanged.value));
const caseAssets = computed(() => (document.value?.assets || []).map(ref => ({ ref, asset: assets.value.find(item => item.assetId === ref.assetId && item.assetRevision === ref.assetRevision) })));
const libraryAssets = computed(() => assets.value.filter(asset => !document.value?.assets.some(ref => ref.assetId === asset.assetId && ref.assetRevision === asset.assetRevision)));
const debugHref = computed(() => siteUrl('debug', `/?case=${encodeURIComponent(`scene:${props.sceneId}`)}`));
const dashboardHref = (revision: string) => siteUrl('demo', `/?scene=${encodeURIComponent(props.sceneId)}&revision=${encodeURIComponent(revision)}`);
const semanticBindings = computed(() => (semantics.value?.bindings || []).filter(binding => (binding.target as { entityId?: string } | undefined)?.entityId === semanticId.value));
const semanticInteractions = computed(() => (semantics.value?.interactions || []).filter(item => (item.event as { entityId?: string } | undefined)?.entityId === semanticId.value));
const hasBinding = (id: string) => (semantics.value?.bindings || []).some(binding => (binding.target as { entityId?: string } | undefined)?.entityId === id);
const kindIcon = (kind: string) => kind.startsWith('building') ? 'layers' : kind.includes('conveyor') ? 'zap' : 'target';
const steps = computed(() => [
  { key: 'edit', label: '编辑', state: 'done' },
  { key: 'save', label: '保存', state: dirty.value ? 'current' : 'done' },
  { key: 'publish', label: '发布', state: upToDate.value ? 'done' : dirty.value ? 'todo' : 'current' },
  { key: 'debug', label: 'API 联调', state: mode.value === 'debug' ? 'current' : publishedRevision.value ? 'ready' : 'todo' },
]);

function refreshSnapshot() {
  if (!editor.value) return;
  document.value = editor.value.snapshot;
  jsonText.value = JSON.stringify(document.value, null, 2);
}
function edit(label: string, change: (doc: SceneDocument) => void) {
  if (!editor.value) throw new Error('草稿尚未加载');
  editor.value.execute(label, change);
  refreshSnapshot();
}
function fillForm() {
  const entity = currentEntity.value;
  if (!entity) return;
  form.name = entity.name; form.businessId = entity.businessId || ''; form.parentId = entity.parentId || '';
  form.visible = entity.visible;
  form.asset = entity.assetRef ? `${entity.assetRef.assetId}@${entity.assetRef.assetRevision}` : '';
  form.position = [...entity.transform.position]; form.rotation = [...entity.transform.rotation]; form.scale = [...entity.transform.scale];
  form.overrideColor = entity.material.color !== undefined; form.color = entity.material.color || '#43b9a1';
  form.overridePbr = entity.material.metalness !== undefined || entity.material.roughness !== undefined;
  form.metalness = entity.material.metalness ?? 0.45; form.roughness = entity.material.roughness ?? 0.4;
}
watch([currentEntity, () => selected.value?.nodeKey], fillForm);
async function refreshPlatform() {
  const [assetList, scenes] = await Promise.all([client.listAssets(), client.listScenes()]);
  assets.value = assetList;
  publishedRevision.value = scenes.find(scene => scene.sceneId === props.sceneId)?.publishedRevision || null;
}
async function loadDraft(confirmDirty = true) {
  if (confirmDirty && editor.value?.dirty && !window.confirm('重新加载将放弃尚未保存的修改，是否继续？')) return;
  busy.value = true; loaded.value = false; loadError.value = '';
  try {
    await refreshPlatform();
    const draft = await client.draft(props.sceneId);
    editor.value = new SceneEditor(draft.document);
    draftVersion.value = draft.version;
    selected.value = null; semanticId.value = null;
    refreshSnapshot();
    releases.value = await client.releases(props.sceneId);
    await loadDeliveryCode().catch(() => {});
    await loadCustomApis().catch(() => {});
  } catch (cause) {
    if (cause instanceof TwinError && cause.code === 'E_NOT_FOUND') notFound.value = true;
    else loadError.value = message(cause);
  } finally { busy.value = false; }
}
async function save(silent = false) {
  if (!editor.value) throw new Error('没有草稿');
  const snapshot = editor.value.snapshot;
  const result = await client.saveDraft(props.sceneId, snapshot, draftVersion.value);
  draftVersion.value = result.version;
  editor.value.markSaved(snapshot);
  document.value = editor.value.snapshot;
  if (!silent) toast('success', `草稿已保存 · v${result.version}`);
}
async function saveNow() {
  busy.value = true;
  await run(() => save());
  busy.value = false;
}
async function publish() {
  if (!editor.value) return;
  busy.value = true;
  await run(async () => {
    if (editor.value!.dirty) await save(true);
    const release = await client.publish(props.sceneId, draftVersion.value);
    publishedRevision.value = release.revision;
    releases.value = await client.releases(props.sceneId);
    await loadDeliveryCode().catch(() => {});
    rightTab.value = 'releases';
    toast('success', `发布成功 · ${release.revision.slice(0, 14)}${deliveryCode.value ? ` · 交付码 ${deliveryCode.value}` : ''}`);
  });
  busy.value = false;
}
function created(instance: TwinViewer) {
  viewer = instance;
  viewerRef.value = instance;
  instance.camera.setKeyboard({ enabled: true });
  session?.dispose();
  session = createDslSession(instance, { interactions: false });
  instance.events.on('selection.changed', event => {
    selected.value = event.selected;
    if (event.source === 'pointer' || event.source === 'api') {
      semanticId.value = session?.entityAt(event.selected)?.id || null;
      if (event.selected && !semanticId.value && mode.value === 'edit') reveal(event.selected);
    }
    fillForm();
  });
  instance.events.on('entity.transformed', event => {
    void run(() => edit('Gizmo 变换', doc => {
      const entity = doc.entities.find(item => item.entityId === event.entityId);
      if (!entity) throw new Error('变换对象已被移除');
      entity.transform = event.transform;
    }));
  });
}
function sceneLoaded(instance: TwinViewer) {
  loaded.value = true;
  hiddenSemantic.value = new Set(); highlighted.value = new Set();
  if (selected.value && document.value?.entities.some(entity => entity.entityId === selected.value!.entityId)) {
    try { instance.selection.set(selected.value, 'editor-reload'); attachTool(); } catch { selected.value = null; }
  }
}
function attachTool() {
  if (!viewer || !loaded.value) return;
  if (tool.value === 'off' || !selected.value || selected.value.nodeKey) viewer.authoring.detachGizmo();
  else viewer.authoring.attachGizmo(selected.value.entityId, tool.value);
}
function select(ref: NodeRef, semantic: string | null = null, focus = true) {
  selected.value = ref; semanticId.value = semantic; rightTab.value = 'props'; fillForm();
  if (ref.nodeKey && !semantic) reveal(ref);
  if (viewer?.getState() === 'ready') {
    viewer.selection.set(ref, 'editor-tree');
    attachTool();
    if (focus && !semantic) void run(() => viewer!.camera.focus(ref, 600));
  }
}
/** Model row: first click selects + expands, clicking the expanded model again collapses it. */
function clickModel(entityId: string) {
  const already = expandedModel.value === entityId && selected.value?.entityId === entityId && !selected.value.nodeKey;
  if (already) { expandedModel.value = null; return; }
  if (expandedModel.value !== entityId) { expandedNodes.value = new Set(); nodeSearch.value = ''; shownChildren.value = new Map(); }
  expandedModel.value = entityId;
  select({ entityId });
}
function toggleModel(entityId: string) {
  if (expandedModel.value === entityId) { expandedModel.value = null; return; }
  expandedNodes.value = new Set(); nodeSearch.value = ''; shownChildren.value = new Map();
  expandedModel.value = entityId;
}
function toggleNode(nodeKey: string) {
  const next = new Set(expandedNodes.value);
  if (next.has(nodeKey)) next.delete(nodeKey); else next.add(nodeKey);
  expandedNodes.value = next;
}
/** Expands the outline down to a node picked in the 3D view. */
function reveal(ref: NodeRef) {
  if (expandedModel.value !== ref.entityId) { expandedModel.value = ref.entityId; expandedNodes.value = new Set(); shownChildren.value = new Map(); }
  if (!ref.nodeKey) return;
  const entity = document.value?.entities.find(item => item.entityId === ref.entityId);
  const asset = assets.value.find(item => item.assetId === entity?.assetRef?.assetId && item.assetRevision === entity?.assetRef?.assetRevision);
  const parents = new Map((asset?.metadata.nodes || []).map(node => [node.nodeKey, node.parentKey]));
  const next = new Set(expandedNodes.value);
  const shown = new Map(shownChildren.value);
  let child: string | null = ref.nodeKey;
  while (child) {
    const parent: string | null = parents.get(child) ?? null;
    const siblings = (asset?.metadata.nodes || []).filter(node => node.parentKey === parent);
    const index = siblings.findIndex(node => node.nodeKey === child);
    if (index >= (shown.get(parent ?? '') ?? 100)) shown.set(parent ?? '', index + 1);
    if (parent) next.add(parent);
    child = parent;
  }
  shownChildren.value = shown;
  expandedNodes.value = next;
}
function openNodePreview(nodeKey: string) {
  if (expandedAsset.value) nodePreview.value = { asset: expandedAsset.value, nodeKey };
}
function locateNode(nodeKey: string) {
  const entityId = expandedModel.value;
  nodePreview.value = null;
  if (entityId) { reveal({ entityId, nodeKey }); select({ entityId, nodeKey }); }
}
async function setMode(next: 'edit' | 'debug') {
  if (next === mode.value || switching.value) return;
  switching.value = true;
  try {
    if (next === 'debug') {
      tool.value = 'off';
      viewer?.authoring.detachGizmo();
      debugBaseline.value = viewer?.getState() === 'ready' ? viewer.scene.getDocument() : document.value;
      mode.value = 'debug';
    } else {
      const cleaned = await workbench.value?.restore().catch(() => []) || [];
      mode.value = 'edit';
      debugBaseline.value = null;
      if (cleaned.length) toast('notice', `已恢复联调前的场景状态（${cleaned.length} 项）`);
    }
  } finally { switching.value = false; }
}
function selectSemantic(entity: SemanticEntity) {
  select({ entityId: entity.ref.entityId, nodeKey: entity.ref.nodeKey }, entity.id);
  void runDsl('camera.focus', { entityId: entity.id, durationMs: 700 });
}
async function runDsl(type: string, payload: Record<string, unknown>) {
  if (!session || !loaded.value) return null;
  const result = await session.execute({ commandId: `editor-${uuid()}`, type, payload });
  if (result.status === 'failed') toast('error', `${type}: ${result.error?.code} ${result.error?.message}`);
  return result;
}
async function toggleSemanticVisible(entity: SemanticEntity) {
  const hidden = hiddenSemantic.value.has(entity.id);
  const result = await runDsl('visibility.set', { entityIds: [entity.id], visible: hidden });
  if (result?.status !== 'succeeded') return;
  const next = new Set(hiddenSemantic.value);
  if (hidden) next.delete(entity.id); else next.add(entity.id);
  hiddenSemantic.value = next;
}
async function toggleSemanticHighlight(entity: SemanticEntity) {
  const next = new Set(highlighted.value);
  if (next.has(entity.id)) next.delete(entity.id); else next.add(entity.id);
  const result = next.size ? await runDsl('highlight.set', { entityIds: [...next], channelId: 'editor' }) : await runDsl('highlight.clear', { channelId: 'editor' });
  if (result?.status === 'succeeded') highlighted.value = next;
}
async function resetSession() {
  const result = await runDsl('scene.resetSession', {});
  if (result?.status === 'succeeded') { hiddenSemantic.value = new Set(); highlighted.value = new Set(); semanticId.value = null; selected.value = null; }
}
function applyEntity() {
  const id = currentEntity.value?.entityId;
  if (!id) throw new Error('先选择实体');
  edit('修改实体属性', doc => {
    const entity = doc.entities.find(item => item.entityId === id)!;
    entity.name = form.name; entity.businessId = form.businessId || undefined; entity.parentId = form.parentId || null; entity.visible = form.visible;
    entity.transform = { position: [...form.position], rotation: [...form.rotation], scale: [...form.scale] };
    entity.material = {
      ...(form.overrideColor ? { color: form.color } : {}),
      ...(form.overridePbr ? { metalness: form.metalness, roughness: form.roughness } : {}),
    };
    if (entity.kind === 'model') {
      const asset = assets.value.find(item => `${item.assetId}@${item.assetRevision}` === form.asset);
      if (!asset) throw new Error('必须选择可用资产版本');
      entity.assetRef = { assetId: asset.assetId, assetRevision: asset.assetRevision };
      addAssetRef(doc, asset);
    }
  });
  toast('success', '实体属性已应用，记得保存草稿');
}
function addAssetRef(doc: SceneDocument, asset: AssetVersion) {
  if (!doc.assets.some(item => item.assetId === asset.assetId && item.assetRevision === asset.assetRevision)) {
    doc.assets.push({ assetId: asset.assetId, assetRevision: asset.assetRevision, contentHash: asset.contentHash, metadataHash: asset.metadataHash });
  }
}
function placeAsset(asset: AssetVersion) {
  const id = `device-${uuid().slice(0, 8)}`;
  edit(`放置资产 ${asset.name}`, doc => {
    addAssetRef(doc, asset);
    doc.entities.push({
      entityId: id, name: asset.name, kind: 'model', businessId: id, parentId: null,
      assetRef: { assetId: asset.assetId, assetRevision: asset.assetRevision },
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      visible: true, renderMode: 'standard', material: {},
    });
  });
  previewAsset.value = null;
  leftTab.value = 'outline';
  selected.value = { entityId: id }; semanticId.value = null; rightTab.value = 'props';
  toast('success', `已放置「${asset.name}」`);
}
function removeSelected() {
  const id = selected.value?.entityId;
  if (!id) return;
  const affected = semantics.value?.entities.filter(entity => entity.ref.entityId === id).length || 0;
  if (affected && !window.confirm(`该模型关联 ${affected} 个 DSL 业务实体，删除后这些业务实体也会移除。继续？`)) return;
  edit('删除实体', doc => Object.assign(doc, removeSceneEntities(doc, [id])));
  selected.value = null; semanticId.value = null;
}
function addGroup() {
  edit('新建分组', doc => doc.entities.push({ entityId: `group-${uuid().slice(0, 8)}`, name: '新建分组', kind: 'group', parentId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, renderMode: 'standard', material: {} }));
}
function saveView() {
  if (!viewer) return;
  const pose = viewer.camera.getPose();
  edit('保存视点', doc => doc.bookmarks.push({ ...pose, id: `view-${uuid().slice(0, 8)}`, name: `视点 ${doc.bookmarks.length + 1}` }));
  toast('success', '当前镜头已保存为视点');
}
function renameView(id: string, name: string) {
  if (!name.trim()) return;
  edit('重命名视点', doc => { const view = doc.bookmarks.find(item => item.id === id); if (view) view.name = name.trim(); });
}
function removeView(id: string) { edit('删除视点', doc => { doc.bookmarks = doc.bookmarks.filter(item => item.id !== id); }); }
function makeInitial(id: string) {
  edit('设为初始视点', doc => { const index = doc.bookmarks.findIndex(item => item.id === id); if (index > 0) doc.bookmarks.unshift(...doc.bookmarks.splice(index, 1)); });
}
function rename(value: string) {
  const name = value.trim();
  if (!name || name === document.value?.name) return;
  void run(() => edit('重命名案例', doc => { doc.name = name; }));
}
function applyJson() {
  const parsed = parseScene(JSON.parse(jsonText.value));
  if (parsed.sceneId !== props.sceneId || parsed.sceneRevision !== 'draft') throw new Error('不能通过 JSON 修改案例 ID 或草稿标识');
  edit('应用协议 JSON', doc => Object.assign(doc, parsed));
  toast('success', '协议 JSON 已应用');
}
async function rollback(release: Release) {
  if (!publishedRevision.value || !window.confirm(`将发布指针回滚到 ${release.revision.slice(0, 14)}？草稿不受影响。`)) return;
  const result = await client.rollback(props.sceneId, release.revision, publishedRevision.value);
  publishedRevision.value = result.revision;
  toast('success', `已回滚到 ${result.revision.slice(0, 14)}`);
}
function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || Boolean(target.closest?.('.cm-editor'));
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!busy.value && editor.value) void saveNow(); return; }
  if (typing || mode.value === 'debug') return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    void run(() => { if (event.shiftKey) { if (editor.value?.canRedo) editor.value.redo(); } else if (editor.value?.canUndo) editor.value.undo(); refreshSnapshot(); });
  }
}
function beforeUnload(event: BeforeUnloadEvent) { if (editor.value?.dirty) { event.preventDefault(); event.returnValue = ''; } }
onMounted(async () => {
  await loadDraft(false);
  window.addEventListener('beforeunload', beforeUnload);
  window.addEventListener('keydown', onKey);
  timer = setInterval(() => { if (viewer) metrics.value = viewer.diagnostics.getMetrics(); }, 1000);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  session?.dispose();
  window.removeEventListener('beforeunload', beforeUnload);
  window.removeEventListener('keydown', onKey);
});
watch(leftTab, tab => { if (tab === 'assets') void run(refreshPlatform); });
</script>

<template>
  <main class="case-editor" data-testid="case-editor">
    <div v-if="notFound" class="page"><div class="page-inner card empty-state">
      <span class="icon-wrap"><Icon name="alert" :size="22" /></span><h3>案例不存在</h3><p>案例 {{ sceneId }} 未找到，可能已被移除或 ID 有误。</p>
      <a href="#/cases"><button class="primary"><Icon name="chevronLeft" />返回案例中心</button></a>
    </div></div>
    <template v-else>
      <header class="case-bar">
        <a class="back" href="#/cases" title="返回案例中心" aria-label="返回案例中心"><Icon name="chevronLeft" :size="18" /></a>
        <div class="case-id">
          <div class="row" style="gap:6px"><span class="crumb">案例中心</span><Icon name="chevronRight" :size="12" class="faint" /><span class="mono crumb">{{ sceneId }}</span></div>
          <input class="case-name" :value="document?.name || ''" aria-label="案例名称" data-testid="case-title" :disabled="!editor" @change="rename(($event.target as HTMLInputElement).value)" />
        </div>
        <div class="case-pills">
          <span class="pill" :class="dirty ? 'amber' : 'green'" data-testid="draft-state"><span class="dot"></span>{{ dirty ? '未保存修改' : '已保存' }} · v{{ draftVersion }}</span>
          <span class="pill" :class="publishedRevision ? (upToDate ? 'green' : 'cyan') : ''"><Icon name="rocket" :size="11" />{{ publishedRevision ? (upToDate ? '已发布最新' : '有未发布修改') : '未发布' }}</span>
          <span v-if="semantics" class="pill violet"><Icon name="fileCode" :size="11" />DSL {{ semantics.contract }}</span>
        </div>
        <ol class="stepper" aria-label="案例流程">
          <li v-for="(step, index) in steps" :key="step.key" :class="step.state"><span class="step-dot"><Icon v-if="step.state === 'done'" name="check" :size="11" :stroke="3" /><template v-else>{{ index + 1 }}</template></span>{{ step.label }}</li>
        </ol>
        <div class="case-actions">
          <button class="ghost icon" title="撤销 (Ctrl+Z)" aria-label="撤销" :disabled="busy || !editor?.canUndo" @click="run(() => { editor!.undo(); refreshSnapshot(); })"><Icon name="undo" /></button>
          <button class="ghost icon" title="重做 (Ctrl+Shift+Z)" aria-label="重做" :disabled="busy || !editor?.canRedo" @click="run(() => { editor!.redo(); refreshSnapshot(); })"><Icon name="redo" /></button>
          <span class="divider"></span>
          <button :disabled="busy || !editor || !dirty" data-testid="save-draft" title="保存草稿 (Ctrl+S)" @click="saveNow"><Icon name="save" />保存</button>
          <button class="primary" :disabled="busy || !editor || upToDate" data-testid="publish" @click="publish"><Icon name="rocket" />{{ upToDate ? '已发布' : '校验并发布' }}</button>
          <div class="segmented mode-switch" role="tablist" aria-label="工作模式">
            <button role="tab" :aria-selected="mode === 'edit'" :class="{ active: mode === 'edit' }" :disabled="switching" data-testid="mode-edit" @click="setMode('edit')"><Icon name="edit" :size="13" />编辑</button>
            <button role="tab" :aria-selected="mode === 'debug'" :class="{ active: mode === 'debug' }" :disabled="switching || !loaded" data-testid="open-debug" title="在当前场景上直接联调 SDK / DSL，不离开案例、不重载场景" @click="setMode('debug')"><Icon name="code" :size="13" />API 联调</button>
          </div>
          <a v-if="publishedRevision" :href="debugHref" target="_blank" rel="noopener" class="ghost-link" title="在独立联调台打开已发布版本"><Icon name="external" :size="14" /></a>
        </div>
      </header>

      <div v-if="loadError" class="toast-row" style="padding:0 16px 8px"><div class="error" role="alert"><Icon name="alert" />{{ loadError }}<button @click="loadDraft(false)">重试</button></div></div>

      <div class="editor-grid" :class="{ debug: mode === 'debug' }">
        <aside v-if="mode === 'edit'" class="panel side-left">
          <div class="tab-bar">
            <button :class="{ active: leftTab === 'outline' }" data-testid="tab-outline" @click="leftTab = 'outline'"><Icon name="tree" :size="14" />场景大纲</button>
            <button :class="{ active: leftTab === 'assets' }" data-testid="tab-assets" @click="leftTab = 'assets'"><Icon name="assets" :size="14" />案例资产<span class="count">{{ document?.assets.length || 0 }}</span></button>
          </div>
          <div v-if="leftTab === 'outline'" class="panel-body grow">
            <div class="input-icon" style="margin-bottom:12px"><Icon name="search" /><input v-model="search" style="width:100%" aria-label="搜索场景实体" placeholder="搜索实体、业务 ID" /></div>
            <template v-if="semantics">
              <div class="section-label"><span>业务实体 · DSL</span><span class="count">{{ semantics.entities.length }}</span></div>
              <div class="outline-group">
                <div v-for="entity in semanticEntities" :key="entity.id" class="sem-row" :class="{ selected: semanticId === entity.id }">
                  <button class="tree-item" :data-testid="`semantic-${entity.id}`" @click="selectSemantic(entity)">
                    <span class="kind-icon"><Icon :name="kindIcon(entity.kind)" :size="13" /></span>
                    <span class="grow"><span class="truncate" style="display:block">{{ entity.name }}</span><small class="mono">{{ entity.id }}<template v-if="entity.businessId && entity.businessId !== entity.id"> · {{ entity.businessId }}</template></small></span>
                    <span v-if="hasBinding(entity.id)" class="bind-dot" title="已配置数据绑定"><Icon name="database" :size="12" /></span>
                  </button>
                  <button class="ghost icon sm row-action" :title="hiddenSemantic.has(entity.id) ? '显示' : '临时隐藏'" :aria-label="hiddenSemantic.has(entity.id) ? '显示' : '隐藏'" :disabled="!loaded" @click="toggleSemanticVisible(entity)"><Icon :name="hiddenSemantic.has(entity.id) ? 'eyeOff' : 'eye'" :size="13" /></button>
                </div>
              </div>
            </template>
            <div class="section-label"><span>模型实例</span><span class="row" style="gap:4px"><button class="ghost sm" :disabled="busy || !editor" @click="run(addGroup)"><Icon name="plus" :size="12" />分组</button><button class="ghost sm" :disabled="!selected || busy" @click="run(removeSelected)"><Icon name="trash" :size="12" />删除</button></span></div>
            <div v-if="!visibleEntities.length" class="empty-mini">
              <p>案例中还没有模型。</p><button class="sm" @click="leftTab = 'assets'"><Icon name="plus" :size="12" />从资产库放置</button>
            </div>
            <div v-for="entity in visibleEntities" :key="entity.entityId">
              <div class="model-row" :class="{ selected: selected?.entityId === entity.entityId && !selected?.nodeKey && !semanticId }">
                <button v-if="entity.kind === 'model'" class="ghost icon sm caret" :aria-label="expandedModel === entity.entityId ? '收起构件' : '展开构件'" :aria-expanded="expandedModel === entity.entityId" @click="toggleModel(entity.entityId)"><Icon :name="expandedModel === entity.entityId ? 'chevronDown' : 'chevronRight'" :size="13" /></button>
                <span v-else class="caret-space"></span>
                <button class="tree-item" :data-testid="`editor-${entity.entityId}`" @click="clickModel(entity.entityId)">
                  <span class="kind-icon model"><Icon :name="entity.kind === 'group' ? 'folder' : 'assets'" :size="13" /></span>
                  <span class="grow"><span class="truncate" style="display:block">{{ entity.name }}</span><small>{{ entity.kind }} · {{ entity.businessId || entity.entityId }}</small></span>
                  <Icon v-if="!entity.visible" name="eyeOff" :size="12" class="faint" />
                </button>
              </div>
              <div v-if="expandedModel === entity.entityId && expandedAsset" class="node-tree" data-testid="node-tree">
                <div class="node-tools">
                  <input v-model="nodeSearch" placeholder="筛选构件" aria-label="筛选构件" />
                  <button class="ghost sm" title="全部收起" @click="expandedNodes = new Set()">收起全部</button>
                </div>
                <template v-for="row in nodeRows" :key="'node' in row ? row.node.nodeKey : `more:${row.more}`">
                <button v-if="!('node' in row)" class="ghost sm more-row" :style="{ marginLeft: `${row.depth * 14 + 24}px` }" @click="showMore(row.more)">显示更多（剩余 {{ row.rest }} 项）</button>
                <div v-else class="node-row" :class="{ selected: selected?.entityId === entity.entityId && selected?.nodeKey === row.node.nodeKey }" :style="{ paddingLeft: `${row.depth * 14 + 2}px` }">
                  <button v-if="row.children && !nodeSearch" class="ghost icon sm caret" :aria-label="expandedNodes.has(row.node.nodeKey) ? '收起' : '展开'" :aria-expanded="expandedNodes.has(row.node.nodeKey)" @click="toggleNode(row.node.nodeKey)"><Icon :name="expandedNodes.has(row.node.nodeKey) ? 'chevronDown' : 'chevronRight'" :size="12" /></button>
                  <span v-else class="caret-space sm"></span>
                  <button class="node-name" :title="`${row.node.nodeName} · ${row.node.nodeKey}`" :data-testid="`node-${row.node.nodeKey}`" @click="select({ entityId: entity.entityId, nodeKey: row.node.nodeKey })">
                    <span class="truncate">{{ row.node.name }}</span><em v-if="row.children">{{ row.children }}</em>
                  </button>
                  <button class="ghost icon sm row-action" title="构件预览" aria-label="构件预览" :data-testid="`preview-${row.node.nodeKey}`" @click="openNodePreview(row.node.nodeKey)"><Icon name="eye" :size="12" /></button>
                </div>
                </template>
                <p v-if="nodeSearch && nodeRows.length >= 300" class="small faint" style="margin:4px 8px">结果较多，仅显示前 300 项，请继续筛选</p>
                <p v-if="!nodeRows.length" class="small faint" style="margin:4px 8px">没有匹配的构件</p>
              </div>
            </div>
            <div class="section-label"><span>本地操作历史</span></div>
            <ol class="history-list"><li v-for="(label, index) in editor?.history.slice(-8)" :key="index">{{ label }}</li><li v-if="!editor?.history.length" class="faint" style="list-style:none;margin-left:-18px">暂无修改</li></ol>
          </div>
          <div v-else class="panel-body grow">
            <div class="section-label"><span>本案例引用</span><span class="count">{{ caseAssets.length }}</span></div>
            <div v-if="!caseAssets.length" class="empty-mini"><p>尚未引用资产。</p></div>
            <div v-for="item in caseAssets" :key="`${item.ref.assetId}@${item.ref.assetRevision}`" class="asset-tile">
              <span class="asset-glyph"><Icon name="assets" :size="15" /></span>
              <div class="grow">
                <b class="truncate">{{ item.asset?.name || item.ref.assetId }}</b>
                <small class="mono truncate">{{ item.ref.assetId }} · {{ item.ref.assetRevision.slice(0, 12) }}</small>
                <small v-if="item.asset">{{ item.asset.report.triangles.toLocaleString() }} 面 · {{ item.asset.report.mappedNodes }} 节点 · {{ bytes(item.asset.report.bytes) }}</small>
              </div>
            </div>
            <div class="section-label"><span>从资产库放置</span><a href="#/assets" class="small">管理资产库 →</a></div>
            <div v-if="!libraryAssets.length" class="empty-mini"><p>资产库中没有更多可用资产。</p><a href="#/assets"><button class="sm"><Icon name="upload" :size="12" />导入 GLB / FBX</button></a></div>
            <div v-for="asset in libraryAssets" :key="`${asset.assetId}@${asset.assetRevision}`" class="asset-tile">
              <span class="asset-glyph"><Icon name="assets" :size="15" /></span>
              <div class="grow"><b class="truncate">{{ asset.name }}</b><small class="mono truncate">{{ asset.assetId }} · {{ relativeTime(asset.createdAt) }}</small></div>
              <button class="sm" :disabled="busy || !editor" @click="previewAsset = asset">预览放置</button>
            </div>
          </div>
        </aside>

        <section class="scene-center">
          <ViewerPane :document="document" preserve-camera patch-in-place @created="created" @loaded="sceneLoaded" @patched="metrics = viewer!.diagnostics.getMetrics()" @disposed="viewer = null; viewerRef = null" @error="toast('error', message($event))">
            <div ref="overlay" class="script-overlay"></div>
            <div class="canvas-badge"><span class="pill" :class="mode === 'debug' ? 'cyan' : 'pink'">{{ mode === 'debug' ? 'API 联调 · 草稿' : 'DRAFT' }}</span><span class="pill" data-testid="editor-viewer-state">{{ metrics?.state || 'created' }}</span></div>
            <div class="canvas-tools">
              <div v-if="mode === 'edit'" class="tool-group">
                <button v-for="entry in (['off','translate','rotate','scale'] as const)" :key="entry" class="icon" :title="{ off:'选择', translate:'移动', rotate:'旋转', scale:'缩放' }[entry]" :aria-label="{ off:'选择', translate:'移动', rotate:'旋转', scale:'缩放' }[entry]"
                  :disabled="!loaded || (entry !== 'off' && (!selected || !!selected.nodeKey))" :class="{ active: tool === entry }" @click="tool = entry; run(attachTool)">
                  <Icon :name="{ off:'pointer', translate:'move', rotate:'rotate', scale:'scale' }[entry]" :size="15" />
                </button>
              </div>
              <div class="tool-group">
                <button class="icon" title="聚焦所选" aria-label="聚焦所选" :disabled="!loaded" @click="run(() => viewer!.camera.focus(selected || undefined))"><Icon name="target" :size="15" /></button>
                <button class="icon" title="回到初始视点" aria-label="回到初始视点" :disabled="!loaded" @click="run(() => viewer!.camera.resetPose(600))"><Icon name="camera" :size="15" /></button>
                <button v-if="semantics" class="icon" title="恢复会话（显隐/高亮/选择）" aria-label="恢复会话" :disabled="!loaded" @click="resetSession"><Icon name="refresh" :size="15" /></button>
              </div>
            </div>
            <div class="canvas-footer"><span>WASD 平移 · Q/E 升降 · Shift 加速 · 左键平移 / 右键旋转</span><span>{{ metrics?.width || 0 }}×{{ metrics?.height || 0 }} · {{ number(metrics?.averageFps, 0) }} fps · {{ number(metrics?.drawCalls, 0) }} calls · {{ number(metrics?.triangles, 0) }} tris</span></div>
          </ViewerPane>
        </section>

        <ApiWorkbench v-if="mode === 'debug'" ref="workbench" :viewer="viewerRef" :ready="loaded" :baseline="debugBaseline" :scene-id="sceneId" :overlay="() => overlay" @custom-apis="list => { customApiBindings = list; }" />

        <aside v-if="mode === 'edit'" class="panel side-right">
          <div class="tab-bar">
            <button :class="{ active: rightTab === 'props' }" @click="rightTab = 'props'">属性</button>
            <button :class="{ active: rightTab === 'views' }" @click="rightTab = 'views'">视点<span class="count">{{ document?.bookmarks.length || 0 }}</span></button>
            <button :class="{ active: rightTab === 'releases' }" data-testid="tab-releases" @click="rightTab = 'releases'">发布</button>
            <button :class="{ active: rightTab === 'json' }" @click="rightTab = 'json'">协议</button>
          </div>
          <div class="panel-body grow">
            <template v-if="rightTab === 'props'">
              <template v-if="currentSemantic">
                <div class="prop-head">
                  <span class="kind-icon lg"><Icon :name="kindIcon(currentSemantic.kind)" :size="18" /></span>
                  <div class="grow"><h3 style="margin:0">{{ currentSemantic.name }}</h3><span class="mono small faint">{{ currentSemantic.id }}</span></div>
                  <span class="pill violet">DSL</span>
                </div>
                <div class="action-row">
                  <button class="sm" :disabled="!loaded" @click="runDsl('camera.focus', { entityId: currentSemantic.id, durationMs: 700 })"><Icon name="target" :size="13" />聚焦</button>
                  <button class="sm" :class="{ active: highlighted.has(currentSemantic.id) }" :disabled="!loaded" @click="toggleSemanticHighlight(currentSemantic)"><Icon name="sparkles" :size="13" />{{ highlighted.has(currentSemantic.id) ? '取消高亮' : '高亮' }}</button>
                  <button class="sm" :disabled="!loaded" @click="toggleSemanticVisible(currentSemantic)"><Icon :name="hiddenSemantic.has(currentSemantic.id) ? 'eye' : 'eyeOff'" :size="13" />{{ hiddenSemantic.has(currentSemantic.id) ? '显示' : '隐藏' }}</button>
                </div>
                <dl class="key-value">
                  <dt>类型</dt><dd class="mono">{{ currentSemantic.kind }}</dd>
                  <dt>业务 ID</dt><dd class="mono">{{ currentSemantic.businessId || '—' }}</dd>
                  <dt>渲染引用</dt><dd class="mono">{{ currentSemantic.ref.entityId }} / {{ currentSemantic.ref.nodeKey }}</dd>
                  <dt>标签</dt><dd><span v-for="tag in currentSemantic.tags" :key="tag" class="pill" style="margin:0 4px 4px 0">{{ tag }}</span><span v-if="!currentSemantic.tags.length">—</span></dd>
                </dl>
                <div class="section-label">能力</div>
                <div class="chips"><span v-for="capability in currentSemantic.capabilities" :key="capability" class="pill cyan mono">{{ capability }}</span></div>
                <div class="section-label">数据绑定<span class="count">{{ semanticBindings.length }}</span></div>
                <div v-for="binding in semanticBindings" :key="String(binding.id)" class="mini-card">
                  <b class="mono">{{ binding.sourceId }} · {{ binding.pointId }}</b>
                  <span>→ {{ (binding.target as { stateKey?: string })?.stateKey }} · fallback {{ binding.fallback ?? '—' }} · 过期 {{ binding.maxAgeMs ?? '—' }} ms</span>
                </div>
                <p v-if="!semanticBindings.length" class="small faint">无</p>
                <div class="section-label">交互<span class="count">{{ semanticInteractions.length }}</span></div>
                <div v-for="interaction in semanticInteractions" :key="String(interaction.id)" class="mini-card">
                  <b class="mono">{{ (interaction.event as { type?: string })?.type }}</b>
                  <span>{{ ((interaction.actions as Array<{ type: string }>) || []).map(action => action.type).join(' → ') }}</span>
                </div>
                <p class="small faint" style="margin-top:12px">业务实体由场景侧 DSL 定义，只读；如需修改请让场景侧重新交付，再以新案例导入。</p>
              </template>
              <template v-else-if="currentEntity">
                <div class="prop-head">
                  <span class="kind-icon lg model"><Icon :name="currentEntity.kind === 'group' ? 'folder' : 'assets'" :size="18" /></span>
                  <div class="grow"><h3 style="margin:0" class="truncate">{{ currentEntity.name }}</h3><span class="mono small faint">{{ currentEntity.entityId }}</span></div>
                  <span class="pill">{{ currentEntity.kind }}</span>
                </div>
                <div v-if="currentNode" class="mini-card" style="margin-bottom:12px"><b>当前节点 · {{ currentNode.name }}</b><span class="mono">{{ currentNode.nodeKey }} · glTF #{{ currentNode.nodeIndex }} · {{ currentNode.nodeName }}</span></div>
                <label class="field">名称<input v-model="form.name" aria-label="实体名称" data-testid="entity-name" /></label>
                <label class="field">业务设备 ID<input v-model="form.businessId" aria-label="业务设备 ID" /></label>
                <label class="field">父实体<select v-model="form.parentId"><option value="">场景根</option><option v-for="item in document?.entities.filter(item => item.entityId !== currentEntity?.entityId)" :key="item.entityId" :value="item.entityId">{{ item.name }}</option></select></label>
                <label v-if="currentEntity.kind === 'model'" class="field">资产版本<select v-model="form.asset"><option v-for="asset in assets" :key="asset.assetRevision" :value="`${asset.assetId}@${asset.assetRevision}`">{{ asset.name }} · {{ asset.assetRevision.slice(0,10) }}</option></select></label>
                <div class="field">位置（米）<div class="input-grid"><label v-for="(axisName,index) in ['X','Y','Z']" :key="axisName">{{ axisName }}<input v-model.number="form.position[index]" type="number" step=".1" :aria-label="`位置${axisName}`" /></label></div></div>
                <div class="field">旋转（XYZ 弧度）<div class="input-grid"><label v-for="(axisName,index) in ['X','Y','Z']" :key="axisName">{{ axisName }}<input v-model.number="form.rotation[index]" type="number" step=".1" :aria-label="`旋转${axisName}`" /></label></div></div>
                <div class="field">缩放<div class="input-grid"><label v-for="(axisName,index) in ['X','Y','Z']" :key="axisName">{{ axisName }}<input v-model.number="form.scale[index]" type="number" min=".001" step=".1" :aria-label="`缩放${axisName}`" /></label></div></div>
                <label class="check" style="margin-bottom:10px"><input v-model="form.visible" type="checkbox" />实体可见</label>
                <label class="check" style="margin-bottom:8px"><input v-model="form.overrideColor" type="checkbox" />覆盖基础色（不改源资产）</label>
                <input v-if="form.overrideColor" v-model="form.color" type="color" style="height:34px;margin-bottom:10px" aria-label="基础色" />
                <label class="check" style="margin-bottom:8px"><input v-model="form.overridePbr" type="checkbox" />覆盖 PBR 参数</label>
                <div v-if="form.overridePbr" class="row"><label class="field grow">金属度<input v-model.number="form.metalness" type="number" min="0" max="1" step=".05" /></label><label class="field grow">粗糙度<input v-model.number="form.roughness" type="number" min="0" max="1" step=".05" /></label></div>
                <button class="primary" style="width:100%;margin-top:8px" :disabled="busy" data-testid="apply-properties" @click="run(applyEntity)"><Icon name="check" />应用属性</button>
              </template>
              <div v-else class="empty-mini tall">
                <span class="icon-wrap"><Icon name="pointer" :size="20" /></span>
                <b>选择一个对象</b>
                <p>在场景大纲或三维视图中点选业务实体、模型或节点，在此查看与编辑属性。</p>
              </div>
            </template>

            <template v-else-if="rightTab === 'views'">
              <button class="primary" style="width:100%" :disabled="!loaded" @click="run(saveView)"><Icon name="camera" />保存当前镜头为视点</button>
              <p class="small faint" style="margin:8px 0 12px">第一个视点是案例加载后的初始视角。</p>
              <div v-for="(bookmark, index) in document?.bookmarks" :key="bookmark.id" class="view-row">
                <span class="view-index" :class="{ initial: index === 0 }">{{ index === 0 ? '初始' : index + 1 }}</span>
                <input :value="bookmark.name" :aria-label="`视点名称 ${bookmark.name}`" @change="run(() => renameView(bookmark.id, ($event.target as HTMLInputElement).value))" />
                <button class="ghost icon sm" title="飞到此视点" aria-label="飞到此视点" :disabled="!loaded" @click="run(() => viewer!.camera.flyTo(bookmark))"><Icon name="play" :size="12" /></button>
                <button v-if="index > 0" class="ghost icon sm" title="设为初始视点" aria-label="设为初始视点" @click="run(() => makeInitial(bookmark.id))"><Icon name="flag" :size="12" /></button>
                <button class="ghost icon sm" title="删除视点" aria-label="删除视点" @click="run(() => removeView(bookmark.id))"><Icon name="trash" :size="12" /></button>
              </div>
              <div v-if="!document?.bookmarks.length" class="empty-mini"><p>还没有视点。</p></div>
            </template>

            <template v-else-if="rightTab === 'releases'">
              <div class="publish-card" :class="{ ok: upToDate }">
                <div class="row spread"><b>{{ publishedRevision ? (upToDate ? '线上为最新草稿' : '草稿有未发布修改') : '尚未发布' }}</b><Icon :name="upToDate ? 'checkCircle' : 'info'" :size="16" /></div>
                <p class="small">{{ publishedRevision ? `当前发布 ${publishedRevision.slice(0, 18)}，来源草稿 v${publishedRelease?.sourceDraftVersion}；草稿 v${draftVersion}${dirty ? '（另有未保存修改）' : ''}${customApisChanged ? '；customApi 绑定有变更' : ''}` : '发布会校验全部资产引用与节点映射，生成不可变版本。' }}</p>
                <div class="row">
                  <button class="primary sm" :disabled="busy || !editor || upToDate" @click="publish"><Icon name="rocket" :size="13" />校验并发布</button>
                  <a v-if="publishedRevision" :href="debugHref"><button class="sm"><Icon name="code" :size="13" />API 联调</button></a>
                </div>
              </div>
              <div class="section-label">交付码 · 二开接入凭证</div>
              <div class="code-card" data-testid="delivery-code">
                <template v-if="deliveryCode">
                  <code>{{ deliveryCode }}</code>
                  <button class="ghost icon sm" :title="codeCopied ? '已复制' : '复制'" aria-label="复制交付码" @click="copyCode"><Icon :name="codeCopied ? 'check' : 'copy'" :size="13" /></button>
                  <button class="ghost icon sm" title="轮换：作废旧码并生成新码" aria-label="轮换交付码" :disabled="busy" @click="run(rotateCode)"><Icon name="refresh" :size="13" /></button>
                </template>
                <span v-else class="small faint">{{ publishedRevision ? '暂无交付码' : '发布后自动生成交付码' }}</span>
                <button v-if="!deliveryCode && publishedRevision" class="sm" :disabled="busy" @click="run(issueCode)">生成</button>
              </div>
              <p class="small faint" style="margin:6px 0 0">交付码始终指向该案例的「当前发布版本」，二开无需随发布更换。</p>
              <div class="section-label">SDK 交付接入</div>
              <pre class="snippet">import { createTwinApp } from '@twin/web-sdk';
const app = await createTwinApp({
  container, serverUrl: '{{ apiRoot() }}',
  deliveryCode: '{{ deliveryCode || '&lt;发布后生成&gt;' }}',
});{{ semantics ? `\nconst dsl = createDslSession(app.viewer);\nawait dsl.execute({ commandId: 'c1', type: 'camera.focus',\n  payload: { entityId: '${semantics.entities[0]?.id || 'ID'}' } });` : '' }}{{ customApiBindings.length ? `\n// 案例专属函数（随发布版本冻结）\nawait app.customApi.call('${customApiBindings[0].name}', { /* 参数 */ });` : '' }}</pre>
              <div class="section-label">版本历史<span class="count">{{ releases.length }}</span></div>
              <div v-for="release in releases" :key="release.revision" class="release-row">
                <div class="row spread">
                  <span class="mono small" style="color:var(--c-fg)">{{ release.revision.slice(0, 18) }}</span>
                  <span v-if="release.revision === publishedRevision" class="pill green"><span class="dot"></span>线上</span>
                </div>
                <span class="small faint">草稿 v{{ release.sourceDraftVersion }} · {{ new Date(release.createdAt).toLocaleString('zh-CN') }}{{ release.customApis?.length ? ` · customApi ${release.customApis.length}` : '' }}</span>
                <span v-if="release.customApis?.length" class="mono faint" style="font-size:11px;overflow-wrap:anywhere">{{ release.customApis.map(item => `${item.name}@v${item.version}`).join(' · ') }}</span>
                <div class="inline-actions" style="margin-top:8px">
                  <a :href="dashboardHref(release.revision)" target="_blank" rel="noopener"><button class="sm"><Icon name="monitor" :size="12" />大屏验证</button></a>
                  <button class="sm" @click="download(`${sceneId}.${release.revision}.json`, release)"><Icon name="download" :size="12" />清单</button>
                  <button v-if="role === 'admin' && release.revision !== publishedRevision" class="sm" :disabled="busy || !publishedRevision" @click="run(() => rollback(release))"><Icon name="history" :size="12" />回滚至此</button>
                </div>
              </div>
              <div v-if="!releases.length" class="empty-mini"><p>暂无发布记录。</p></div>
            </template>

            <template v-else>
              <p class="small faint" style="margin-top:0">完整场景协议（含 semantics）。引用由共享 schema 与发布校验控制。</p>
              <textarea v-model="jsonText" rows="24" class="json-editor" aria-label="场景协议 JSON"></textarea>
              <div class="inline-actions" style="margin-top:10px">
                <button class="sm" :disabled="busy" @click="run(applyJson)"><Icon name="check" :size="12" />应用 JSON</button>
                <button class="sm" @click="download(`${sceneId}.draft.json`, editor!.snapshot)"><Icon name="download" :size="12" />导出草稿</button>
              </div>
            </template>
          </div>
        </aside>
      </div>
    </template>
    <AssetPreview v-if="previewAsset" :key="previewAsset.assetRevision" :asset="previewAsset" mode="case" @close="previewAsset = null" @place="placeAsset(previewAsset!)" />
    <NodePreview v-if="nodePreview" :key="nodePreview.nodeKey" :asset="nodePreview.asset" :node-key="nodePreview.nodeKey" @close="nodePreview = null" @locate="locateNode" />
    <div class="toast-stack" aria-live="polite">
      <div v-for="item in toasts" :key="item.id" :class="item.kind" :data-testid="`toast-${item.kind}`"><Icon :name="item.kind === 'error' ? 'alert' : item.kind === 'success' ? 'checkCircle' : 'info'" />{{ item.text }}<button @click="toasts = toasts.filter(toastItem => toastItem.id !== item.id)">关闭</button></div>
    </div>
  </main>
</template>

<style scoped>
.case-editor { height: 100vh; display: flex; flex-direction: column; padding-top: var(--s-3); overflow: hidden; }
.case-bar { display: flex; align-items: center; gap: var(--s-4); width: var(--content-w); margin: 0 auto var(--s-3); padding: var(--s-2) var(--s-3); border: 1px solid var(--c-border); border-radius: var(--r-xl); background: rgba(17, 24, 39, .85); }
.back { display: grid; place-items: center; width: 34px; height: 34px; border-radius: var(--r-md); color: var(--c-fg-3); border: 1px solid var(--c-border); }
.back:hover { color: var(--c-fg); background: var(--c-surface-2); }
.case-id { display: flex; flex-direction: column; min-width: 180px; }
.crumb { color: var(--c-fg-4); font-size: 11px; }
.case-name { height: 28px; padding: 0 6px; margin-left: -6px; border-color: transparent; background: transparent; color: var(--c-fg); font-size: var(--fs-lg); font-weight: 600; }
.case-name:hover:not(:disabled) { border-color: var(--c-border-strong); }
.case-pills { display: flex; gap: 6px; flex-wrap: wrap; }
.stepper { display: flex; align-items: center; gap: var(--s-1); margin: 0 auto; padding: 4px; list-style: none; border: 1px solid var(--c-border); border-radius: var(--r-pill); background: var(--c-canvas); }
.stepper li { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 var(--s-3) 0 4px; border-radius: var(--r-pill); color: var(--c-fg-4); font-size: var(--fs-xs); font-weight: 500; }
.step-dot { display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; border: 1px solid var(--c-border-strong); font: 600 10px var(--font-mono); }
.stepper li.done { color: #6ee7b7; }
.stepper li.done .step-dot { background: rgba(52, 211, 153, .18); border-color: rgba(52, 211, 153, .5); color: #6ee7b7; }
.stepper li.current { background: linear-gradient(135deg, rgba(236, 72, 153, .2), rgba(168, 85, 247, .2)); color: var(--c-fg); }
.stepper li.current .step-dot { background: var(--g-accent); border-color: transparent; color: #fff; }
.stepper li.ready { color: var(--c-fg-2); }
.case-actions { display: flex; align-items: center; gap: 6px; }
.case-actions a.disabled { pointer-events: none; }
.divider { width: 1px; height: 20px; background: var(--c-border-strong); margin: 0 4px; }
.editor-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: 300px minmax(0, 1fr) 340px; grid-template-rows: minmax(0, 1fr); gap: var(--s-3); width: var(--content-w); margin: 0 auto; padding-bottom: var(--s-4); }
.editor-grid.debug { grid-template-columns: 270px minmax(0, 1fr) 480px; }
.side-left { grid-column: 1; grid-row: 1; }
.scene-center { grid-column: 2; grid-row: 1; }
.side-right { grid-column: 3; grid-row: 1; }
.script-overlay { position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: 2; }
.mode-switch button { gap: 6px; height: 28px; padding: 0 var(--s-3); }
.mode-switch button.active { background: var(--g-accent); color: #fff; border-color: transparent; }
.ghost-link { display: grid; place-items: center; width: 30px; height: 30px; border-radius: var(--r-md); color: var(--c-fg-4); }
.ghost-link:hover { color: var(--c-fg); background: rgba(148, 163, 184, .08); }
.model-row { display: flex; align-items: center; gap: 2px; }
.model-row .tree-item { flex: 1; min-width: 0; margin-bottom: 0; }
.model-row.selected .tree-item { background: var(--c-accent-soft); border-color: rgba(236, 72, 153, .35); color: var(--c-fg); }
.caret { width: 22px; height: 22px; flex-shrink: 0; color: var(--c-fg-4); }
.caret-space { width: 22px; flex-shrink: 0; }
.caret-space.sm { width: 22px; }
.node-tree { margin: 4px 0 var(--s-2) 12px; padding-left: 6px; border-left: 1px solid var(--c-border-strong); }
.node-tools { display: flex; gap: 4px; margin-bottom: 4px; }
.node-tools input { flex: 1; height: 28px; font-size: var(--fs-xs); }
.node-row { position: relative; display: flex; align-items: center; gap: 2px; min-height: 28px; border-radius: var(--r-sm); }
.node-row:hover { background: rgba(148, 163, 184, .06); }
.node-row.selected { background: var(--c-accent-soft); }
.node-row.selected .node-name { color: #fbcfe8; }
.node-name { flex: 1; min-width: 0; justify-content: flex-start; height: 26px; padding: 0 4px; border: 0; background: transparent; color: var(--c-fg-3); font-size: var(--fs-xs); font-weight: 400; gap: 6px; }
.node-name:hover:not(:disabled) { background: transparent; color: var(--c-fg); }
.node-name em { margin-left: auto; padding: 0 5px; border-radius: 8px; background: var(--c-muted); color: var(--c-fg-4); font: 600 10px var(--font-mono); font-style: normal; }
.node-row .row-action { position: static; opacity: 0; }
.more-row { height: 26px; font-size: var(--fs-xs); color: #f9a8d4; }
.node-row:hover .row-action, .node-row.selected .row-action { opacity: 1; }
.tab-bar button { gap: 6px; }
.count { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--c-muted); color: var(--c-fg-3); font: 600 10px var(--font-mono); letter-spacing: 0; }
.outline-group { margin-bottom: var(--s-2); }
.sem-row { position: relative; display: flex; align-items: center; }
.sem-row .tree-item { padding-right: 34px; }
.sem-row.selected .tree-item { background: var(--c-accent-soft); border-color: rgba(236, 72, 153, .35); color: var(--c-fg); }
.row-action { position: absolute; right: 4px; opacity: 0; }
.sem-row:hover .row-action, .row-action:focus-visible { opacity: 1; }
.kind-icon { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 7px; background: var(--c-violet-soft); color: #c4b5fd; flex-shrink: 0; }
.kind-icon.model { background: rgba(34, 211, 238, .1); color: #67e8f9; }
.kind-icon.lg { width: 38px; height: 38px; border-radius: 11px; }
.bind-dot { color: #6ee7b7; display: grid; place-items: center; }
.empty-mini { display: flex; flex-direction: column; align-items: center; gap: var(--s-2); padding: var(--s-4); border: 1px dashed var(--c-border-strong); border-radius: var(--r-md); color: var(--c-fg-4); text-align: center; font-size: var(--fs-xs); }
.empty-mini p { margin: 0; }
.empty-mini.tall { padding: var(--s-10) var(--s-4); border: 0; }
.empty-mini.tall b { color: var(--c-fg-2); font-size: var(--fs-md); }
.empty-mini .icon-wrap { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 13px; background: var(--c-accent-soft); color: #f9a8d4; }
.asset-tile { display: flex; align-items: center; gap: var(--s-3); padding: var(--s-2) var(--s-3); margin-bottom: 6px; border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); }
.asset-tile b { display: block; color: var(--c-fg); font-size: var(--fs-sm); font-weight: 500; }
.asset-tile small { display: block; color: var(--c-fg-4); font-size: 11px; }
.asset-glyph { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--c-surface-2); color: var(--c-fg-3); flex-shrink: 0; }
.canvas-tools { gap: var(--s-2); }
.tool-group { display: flex; gap: 2px; padding: 3px; border: 1px solid rgba(148, 163, 184, .18); border-radius: var(--r-md); background: rgba(15, 23, 42, .72); backdrop-filter: blur(10px); }
.tool-group button { width: 30px; height: 30px; border-color: transparent; background: transparent; }
.tool-group button.active { background: var(--c-accent-soft); color: #fbcfe8; }
.prop-head { display: flex; align-items: center; gap: var(--s-3); margin-bottom: var(--s-4); }
.action-row { display: flex; gap: 6px; margin-bottom: var(--s-4); }
.action-row button { flex: 1; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.mini-card { display: flex; flex-direction: column; gap: 2px; padding: var(--s-2) var(--s-3); margin-bottom: 6px; border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); font-size: var(--fs-xs); }
.mini-card b { color: var(--c-fg-2); font-weight: 500; }
.mini-card span { color: var(--c-fg-4); overflow-wrap: anywhere; }
.view-row { display: flex; align-items: center; gap: 4px; margin-bottom: 6px; }
.view-row input { flex: 1; height: 30px; font-size: var(--fs-xs); }
.view-index { display: grid; place-items: center; min-width: 34px; height: 22px; border-radius: 6px; background: var(--c-muted); color: var(--c-fg-3); font: 600 10px var(--font-mono); }
.view-index.initial { background: var(--c-accent-soft); color: #f9a8d4; }
.publish-card { padding: var(--s-4); border: 1px solid rgba(96, 165, 250, .3); border-radius: var(--r-lg); background: rgba(96, 165, 250, .06); }
.publish-card.ok { border-color: rgba(52, 211, 153, .35); background: var(--c-success-soft); }
.publish-card b { color: var(--c-fg); }
.publish-card p { margin: 6px 0 12px; color: var(--c-fg-3); }
.snippet { margin: 0; padding: var(--s-3); border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); color: #c4b5fd; font: 11px/1.6 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.code-card { display: flex; align-items: center; gap: 4px; min-height: 40px; padding: 4px 4px 4px var(--s-3); border: 1px dashed rgba(236, 72, 153, .45); border-radius: var(--r-md); background: rgba(236, 72, 153, .06); }
.code-card code { flex: 1; min-width: 0; overflow-wrap: anywhere; color: #f9a8d4; font: 600 13px var(--font-mono); letter-spacing: .02em; user-select: all; }
.code-card > span { flex: 1; }
.release-row { padding: var(--s-3); margin-bottom: var(--s-2); border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); }
.release-row > span { display: block; margin-top: 2px; }
@media (max-width: 1280px) { .stepper { display: none; } .editor-grid { grid-template-columns: 260px minmax(0, 1fr) 300px; } }
</style>

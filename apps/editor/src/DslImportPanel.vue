<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { importDslBundle, installCustomApiPackage, readCustomApiPackage, readDslBundle, type CustomApiPackageFiles, type DslBundle, type DslBundleFile, type DslImportProgress } from '@twin/sdk';
import Icon from '../../shared/Icon.vue';
import { bytes, client, message } from '../../shared/ui';

const props = defineProps<{ existing: string[] }>();
const emit = defineEmits<{ busy: [value: boolean]; cancel: []; created: [sceneId: string] }>();
const stage = ref<'pick' | 'reading' | 'review' | 'importing'>('pick');
const readMessage = ref('');
const bundle = shallowRef<DslBundle | null>(null);
const name = ref('');
const sceneId = ref('');
const license = ref(false);
const customPackage = shallowRef<CustomApiPackageFiles | null>(null);
const packageError = ref('');
const progress = ref<DslImportProgress | null>(null);
const error = ref('');
const dragging = ref(false);
const showInfo = ref(false);
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/;

async function load(files: DslBundleFile[]) {
  if (!files.length) return;
  error.value = ''; stage.value = 'reading'; emit('busy', true);
  try {
    const result = await readDslBundle(files, { onProgress: text => { readMessage.value = text; } });
    bundle.value = result;
    customPackage.value = null; packageError.value = '';
    try { customPackage.value = await readCustomApiPackage(files); }
    catch (cause) { packageError.value = message(cause); }
    if (result.scene) {
      let id = result.scene.sceneId.replace(/[^a-zA-Z0-9_.:-]/g, '-').replace(/^[^a-zA-Z0-9]+/, '') || 'dsl-case';
      let suffix = 2;
      const base = id;
      while (props.existing.includes(id)) id = `${base}-${suffix++}`;
      sceneId.value = id;
      name.value = `${result.scene.sceneId} · ${result.scene.revision}`;
    }
    stage.value = 'review';
  } catch (cause) { error.value = message(cause); stage.value = 'pick'; }
  finally { emit('busy', false); }
}
function fromInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const list = Array.from(input.files || []).map(file => ({ path: file.webkitRelativePath || file.name, file }));
  input.value = '';
  void load(list);
}
type Entry = { isFile: boolean; isDirectory: boolean; name: string; fullPath: string; file?: (ok: (file: File) => void, fail: (error: unknown) => void) => void; createReader?: () => { readEntries: (ok: (entries: Entry[]) => void, fail: (error: unknown) => void) => void } };
async function walk(entry: Entry, out: DslBundleFile[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
    out.push({ path: entry.fullPath.replace(/^\//, ''), file });
  } else if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise<Entry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, out);
    }
  }
}
async function onDrop(event: DragEvent) {
  dragging.value = false;
  const items = Array.from(event.dataTransfer?.items || []);
  const out: DslBundleFile[] = [];
  try {
    for (const item of items) {
      const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.();
      if (entry) await walk(entry, out);
      else { const file = item.getAsFile(); if (file) out.push({ path: file.name, file }); }
    }
  } catch (cause) { error.value = message(cause); return; }
  void load(out);
}
const errors = computed(() => bundle.value?.diagnostics.filter(item => item.level === 'error') || []);
const warnings = computed(() => bundle.value?.diagnostics.filter(item => item.level === 'warning') || []);
const infos = computed(() => bundle.value?.diagnostics.filter(item => item.level === 'info') || []);
const idError = computed(() => !ID.test(sceneId.value) ? '案例 ID 格式不合法' : props.existing.includes(sceneId.value) ? '案例 ID 已存在' : '');
const canImport = computed(() => Boolean(bundle.value?.valid && license.value && name.value.trim() && !idError.value));
async function start() {
  if (!bundle.value || !canImport.value) return;
  error.value = ''; stage.value = 'importing'; emit('busy', true);
  try {
    await importDslBundle(client, bundle.value, {
      sceneId: sceneId.value, name: name.value.trim(), licenseAcknowledged: true,
      onProgress: value => { progress.value = value; },
    });
    if (customPackage.value) await installCustomApiPackage(client, sceneId.value, customPackage.value);
    emit('created', sceneId.value);
  } catch (cause) { error.value = message(cause); stage.value = 'review'; }
  finally { emit('busy', false); }
}
function reset() { bundle.value = null; stage.value = 'pick'; error.value = ''; license.value = false; }
</script>

<template>
  <div class="dialog-body dsl-panel">
    <template v-if="stage === 'pick' || stage === 'reading'">
      <label class="drop-zone" :class="{ dragging, busy: stage === 'reading' }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="onDrop">
        <input type="file" webkitdirectory multiple class="sr-only" data-testid="dsl-folder" :disabled="stage === 'reading'" @change="fromInput" />
        <span class="drop-icon"><span v-if="stage === 'reading'" class="loader"></span><Icon v-else name="upload" :size="22" /></span>
        <b>{{ stage === 'reading' ? readMessage || '读取场景包…' : '拖入或选择 DSL 场景包文件夹' }}</b>
        <span class="muted small">包含 scene.json、asset-lock.json、metadata/manifests 与 GLB；可直接选择交付包根目录（含 package.manifest.json 时自动校验整包摘要）</span>
        <span v-if="stage === 'pick'" class="pill pink"><Icon name="folder" :size="12" />选择文件夹</span>
      </label>
      <div class="contract-hint">
        <div><Icon name="checkCircle" :size="14" />合同 0.1.0-draft：scene / asset-lock / registry / manifests</div>
        <div><Icon name="checkCircle" :size="14" />GLB 摘要与锁文件一致性、节点 twinNodeId 映射</div>
        <div><Icon name="checkCircle" :size="14" />实体、视角、绑定、交互引用完整性</div>
      </div>
      <div v-if="error" class="error" role="alert"><Icon name="alert" />{{ error }}</div>
    </template>

    <template v-else-if="bundle">
      <div class="review-head">
        <div class="review-title">
          <span class="source-badge"><Icon name="package" :size="18" /></span>
          <div>
            <b class="mono">{{ bundle.scene?.sceneId }}@{{ bundle.scene?.revision }}</b>
            <small>合同 {{ bundle.scene?.schemaVersion }} · {{ bundle.stats.files }} 个文件 · {{ bytes(bundle.stats.bytes) }}</small>
          </div>
        </div>
        <span class="pill" :class="bundle.valid ? 'green' : 'red'" data-testid="dsl-verdict"><Icon :name="bundle.valid ? 'checkCircle' : 'alert'" :size="12" />{{ bundle.valid ? '校验通过' : `${errors.length} 个错误` }}</span>
        <button class="ghost sm" :disabled="stage === 'importing'" @click="reset"><Icon name="refresh" :size="13" />重新选择</button>
      </div>
      <div v-if="customPackage || packageError" class="pkg-note" :class="{ bad: packageError }" data-testid="dsl-custom-api">
        <Icon :name="packageError ? 'alert' : 'zap'" :size="14" />
        <span v-if="packageError">定制接口包无法读取：{{ packageError }}</span>
        <span v-else>包含定制接口包 <b class="mono">{{ customPackage!.manifest.packageId }}@{{ customPackage!.manifest.version }}</b>（{{ customPackage!.manifest.functions.length }} 个函数），导入后自动绑定到该案例</span>
      </div>
      <div class="count-grid">
        <div><strong>{{ bundle.stats.models }}</strong><span>模型实例</span></div>
        <div><strong>{{ bundle.stats.entities }}</strong><span>业务实体</span></div>
        <div><strong>{{ bundle.stats.views }}</strong><span>视角</span></div>
        <div><strong>{{ bundle.stats.bindings }}</strong><span>数据绑定</span></div>
        <div><strong>{{ bundle.stats.interactions }}</strong><span>交互</span></div>
      </div>
      <div class="review-cols">
        <section>
          <div class="section-label">资产（{{ bundle.assets.length }}）</div>
          <div v-for="asset in bundle.assets" :key="asset.assetRef" class="asset-row">
            <span class="asset-glyph"><Icon name="assets" :size="15" /></span>
            <div class="grow">
              <b class="truncate">{{ asset.assetId }}@{{ asset.version }}</b>
              <small class="mono truncate">{{ asset.variant.id }} · {{ bytes(asset.blob?.size) }} · sha256 {{ asset.variant.sha256.slice(0, 12) }}…</small>
              <small>节点映射 {{ asset.mapping.size }} / {{ asset.manifest.nodes.length }} · glTF 节点 {{ asset.nodes.length }}</small>
            </div>
          </div>
          <div class="section-label">业务实体</div>
          <div class="entity-list">
            <div v-for="entity in bundle.scene?.entities" :key="entity.id" class="entity-row">
              <span class="mono">{{ entity.id }}</span><span class="truncate">{{ entity.name }}</span><span class="faint mono truncate small">{{ entity.renderRef.nodeId }}</span>
            </div>
          </div>
        </section>
        <section>
          <div class="section-label">校验结果</div>
          <div class="diag-list" data-testid="dsl-diagnostics">
            <div v-for="(item, index) in [...errors, ...warnings]" :key="`d${index}`" class="diag" :class="item.level">
              <Icon :name="item.level === 'error' ? 'alert' : 'info'" :size="14" />
              <div><b class="mono">{{ item.code }}</b><span>{{ item.message }}</span><small v-if="item.file" class="mono">{{ item.file }}</small></div>
            </div>
            <div v-if="!errors.length && !warnings.length" class="diag ok"><Icon name="checkCircle" :size="14" /><div><b>无错误与警告</b><span>结构、摘要与引用一致。</span></div></div>
            <button class="ghost sm" style="align-self:flex-start" @click="showInfo = !showInfo"><Icon :name="showInfo ? 'chevronDown' : 'chevronRight'" :size="13" />{{ infos.length }} 条说明</button>
            <template v-if="showInfo">
              <div v-for="(item, index) in infos" :key="`i${index}`" class="diag info"><Icon name="info" :size="14" /><div><b class="mono">{{ item.code }}</b><span>{{ item.message }}</span></div></div>
            </template>
          </div>
        </section>
      </div>
      <div class="rule"></div>
      <div class="form-grid">
        <label class="field">案例名称<input v-model="name" data-testid="dsl-case-name" maxlength="120" :disabled="stage === 'importing'" /></label>
        <label class="field">案例 ID<input v-model="sceneId" class="mono" data-testid="dsl-case-id" :disabled="stage === 'importing'" /><span v-if="idError" class="small" style="color:#fda4af">{{ idError }}</span></label>
      </div>
      <label class="check"><input v-model="license" type="checkbox" data-testid="dsl-license" :disabled="stage === 'importing'" />我确认已获得资产使用授权，并允许模型下发到浏览器</label>
      <div v-if="stage === 'importing' && progress" class="progress" role="status">
        <div class="row spread small"><span>{{ progress.message }}</span><span class="mono">{{ Math.round(progress.percent) }}%</span></div>
        <div class="bar"><i :style="{ width: `${progress.percent}%` }"></i></div>
      </div>
      <div v-if="error" class="error" role="alert" style="margin-top:12px"><Icon name="alert" />{{ error }}</div>
    </template>
  </div>
  <footer class="dialog-foot">
    <span v-if="bundle && stage === 'review' && !bundle.valid" class="small" style="color:#fda4af;margin-right:auto">请让场景侧修复错误后重新交付</span>
    <button :disabled="stage === 'importing' || stage === 'reading'" @click="emit('cancel')">取消</button>
    <button class="primary" data-testid="dsl-import" :disabled="stage !== 'review' || !canImport" @click="start">
      <span v-if="stage === 'importing'" class="loader" style="border-top-color:#fff"></span><Icon v-else name="upload" />导入并创建案例
    </button>
  </footer>
</template>

<style scoped>
.dsl-panel { min-height: 360px; }
.drop-zone { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s-2); min-height: 220px; padding: var(--s-8); border: 1.5px dashed var(--c-border-strong); border-radius: var(--r-xl); background: radial-gradient(400px 200px at 50% 0%, rgba(236, 72, 153, .08), transparent 70%), var(--c-canvas); text-align: center; cursor: pointer; transition: border-color var(--t-med) var(--ease), background var(--t-med) var(--ease); }
.drop-zone:hover, .drop-zone.dragging { border-color: rgba(236, 72, 153, .6); background: radial-gradient(400px 200px at 50% 0%, rgba(236, 72, 153, .16), transparent 70%), var(--c-canvas); }
.drop-zone.busy { cursor: progress; }
.drop-zone b { color: var(--c-fg); font-size: var(--fs-lg); font-weight: 600; }
.drop-zone .muted { max-width: 520px; }
.drop-icon { display: grid; place-items: center; width: 52px; height: 52px; border-radius: 16px; background: var(--g-accent); color: #fff; box-shadow: 0 10px 30px rgba(236, 72, 153, .35); margin-bottom: var(--s-2); }
.contract-hint { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--s-2); margin: var(--s-4) 0; }
.contract-hint div { display: flex; align-items: center; gap: 6px; padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--c-canvas); color: var(--c-fg-3); font-size: var(--fs-xs); }
.contract-hint svg { color: var(--c-success); }
.review-head { display: flex; align-items: center; gap: var(--s-3); margin-bottom: var(--s-4); }
.review-title { display: flex; align-items: center; gap: var(--s-3); margin-right: auto; }
.review-title b { display: block; color: var(--c-fg); font-size: var(--fs-lg); }
.review-title small { color: var(--c-fg-4); font-size: var(--fs-xs); }
.source-badge { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: var(--c-violet-soft); color: #c4b5fd; }
.count-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: var(--s-2); margin-bottom: var(--s-4); }
.pkg-note { display: flex; align-items: center; gap: 8px; margin-bottom: var(--s-3); padding: 8px 12px; border: 1px solid rgba(168, 85, 247, .35); border-radius: var(--r-md); background: var(--c-violet-soft); color: #e9d5ff; font-size: var(--fs-sm); }
.pkg-note.bad { border-color: rgba(244, 63, 94, .4); background: var(--c-danger-soft); color: #fda4af; }
.count-grid div { padding: var(--s-3); border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); }
.count-grid strong { display: block; color: var(--c-fg); font-size: var(--fs-xl); font-weight: 600; line-height: 1.2; font-variant-numeric: tabular-nums; }
.count-grid span { color: var(--c-fg-4); font-size: var(--fs-xs); }
.review-cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: var(--s-5); }
.asset-row { display: flex; gap: var(--s-3); padding: var(--s-3); border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); margin-bottom: 6px; }
.asset-row b { display: block; color: var(--c-fg); font-size: var(--fs-sm); font-weight: 500; }
.asset-row small { display: block; color: var(--c-fg-4); font-size: 11px; }
.asset-glyph { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--c-surface-2); color: var(--c-fg-3); flex-shrink: 0; }
.entity-list { max-height: 180px; overflow: auto; border: 1px solid var(--c-border); border-radius: var(--r-md); }
.entity-row { display: grid; grid-template-columns: 96px 1fr 140px; gap: var(--s-2); align-items: center; height: 32px; padding: 0 var(--s-3); font-size: var(--fs-xs); border-bottom: 1px solid rgba(38, 52, 73, .6); }
.entity-row:last-child { border-bottom: 0; }
.entity-row .mono:first-child { color: #f9a8d4; }
.diag-list { display: flex; flex-direction: column; gap: 6px; max-height: 330px; overflow: auto; }
.diag { display: flex; gap: var(--s-2); padding: var(--s-2) var(--s-3); border-radius: var(--r-md); font-size: var(--fs-xs); line-height: 1.5; background: var(--c-canvas); border: 1px solid var(--c-border); }
.diag svg { margin-top: 2px; }
.diag div { display: flex; flex-direction: column; min-width: 0; }
.diag b { color: var(--c-fg-2); font-size: 11px; }
.diag span { color: var(--c-fg-3); overflow-wrap: anywhere; }
.diag small { color: var(--c-fg-4); overflow-wrap: anywhere; }
.diag.error { border-color: rgba(244, 63, 94, .35); background: var(--c-danger-soft); }
.diag.error svg, .diag.error b { color: #fda4af; }
.diag.warning { border-color: rgba(251, 191, 36, .3); background: var(--c-warning-soft); }
.diag.warning svg, .diag.warning b { color: #fcd34d; }
.diag.ok svg, .diag.ok b { color: #6ee7b7; }
.diag.info svg { color: var(--c-info); }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-4); }
.progress { margin-top: var(--s-4); }
.progress .bar { height: 6px; margin-top: 6px; border-radius: 3px; background: var(--c-muted); overflow: hidden; }
.progress .bar i { display: block; height: 100%; background: var(--g-accent); transition: width var(--t-med) var(--ease); }
</style>

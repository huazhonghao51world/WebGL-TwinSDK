<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { createAssetScene, parseScene, uuid, PROJECT_ID, type AssetVersion } from '@twin/sdk';
import Icon from '../../shared/Icon.vue';
import { bytes, client, message, relativeTime } from '../../shared/ui';
import DslImportPanel from './DslImportPanel.vue';

const props = defineProps<{ mode: 'blank' | 'asset' | 'dsl'; existing: string[] }>();
const emit = defineEmits<{ close: []; created: [sceneId: string] }>();
const tab = ref(props.mode);
const name = ref('');
const sceneId = ref(`case-${uuid().slice(0, 8)}`);
const idTouched = ref(false);
const assets = ref<AssetVersion[]>([]);
const assetKey = ref('');
const busy = ref(false);
const error = ref('');
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/;
onMounted(async () => {
  try { assets.value = await client.listAssets(); assetKey.value = assets.value[0] ? `${assets.value[0].assetId}@${assets.value[0].assetRevision}` : ''; }
  catch (cause) { error.value = message(cause); }
});
watch(name, value => {
  if (idTouched.value) return;
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (slug) sceneId.value = slug.slice(0, 60);
});
const idError = computed(() => !ID.test(sceneId.value) ? '仅支持字母、数字与 _ . : -，且以字母或数字开头' : props.existing.includes(sceneId.value) ? '案例 ID 已存在' : '');
const selectedAsset = computed(() => assets.value.find(asset => `${asset.assetId}@${asset.assetRevision}` === assetKey.value));
async function create() {
  error.value = '';
  if (!name.value.trim() || idError.value) return;
  busy.value = true;
  try {
    const document = tab.value === 'asset' && selectedAsset.value
      ? createAssetScene(selectedAsset.value, sceneId.value, name.value.trim())
      : parseScene({
        schemaVersion: '1.0.0', projectId: PROJECT_ID, sceneId: sceneId.value, sceneRevision: 'draft', name: name.value.trim(),
        coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
        assets: [], entities: [], bookmarks: [], environment: { background: '#101c2c', ground: true },
      });
    await client.createScene(document);
    emit('created', sceneId.value);
  } catch (cause) { error.value = message(cause); }
  finally { busy.value = false; }
}
function onKey(event: KeyboardEvent) { if (event.key === 'Escape' && !busy.value) emit('close'); }
</script>

<template>
  <div class="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="create-title" @keydown="onKey" @click.self="!busy && emit('close')">
    <section class="dialog" :class="{ wide: tab === 'dsl' }">
      <header class="dialog-head">
        <div><h2 id="create-title">新建案例</h2><p>选择案例来源。案例创建后进入编辑器，保存草稿并发布即可联调。</p></div>
        <button class="ghost icon" aria-label="关闭" :disabled="busy" @click="emit('close')"><Icon name="x" /></button>
      </header>
      <div class="source-tabs" role="tablist">
        <button v-for="[key, icon, title, text] in [['blank','plus','空白案例','从零搭建，后续放置资产'],['asset','assets','基于资产','以资产库中的模型作为底板'],['dsl','package','导入 DSL 场景包','场景侧交付：scene + lock + GLB']]" :key="key"
          role="tab" :aria-selected="tab === key" :class="{ active: tab === key }" :data-testid="`source-${key}`" :disabled="busy" @click="tab = key as typeof tab">
          <span class="source-icon"><Icon :name="icon" :size="18" /></span><span><b>{{ title }}</b><small>{{ text }}</small></span>
        </button>
      </div>

      <template v-if="tab !== 'dsl'">
        <div class="dialog-body">
          <label class="field">案例名称<input v-model="name" autofocus placeholder="例如：泵站产线 B" data-testid="case-name" maxlength="120" /></label>
          <label class="field">案例 ID <span class="hint">（发布、交付码与联调使用，创建后不可修改）</span>
            <input v-model="sceneId" class="mono" data-testid="case-id" @input="idTouched = true" />
            <span v-if="idError" class="small" style="color:#fda4af">{{ idError }}</span>
          </label>
          <template v-if="tab === 'asset'">
            <div class="field-label" style="margin-bottom:8px">底板资产</div>
            <div v-if="!assets.length" class="notice">资产库为空，请先到「资产库」导入 GLB / FBX。</div>
            <div class="asset-pick">
              <label v-for="asset in assets" :key="`${asset.assetId}@${asset.assetRevision}`" class="asset-option" :class="{ active: assetKey === `${asset.assetId}@${asset.assetRevision}` }">
                <input v-model="assetKey" type="radio" name="base-asset" :value="`${asset.assetId}@${asset.assetRevision}`" class="sr-only" />
                <span class="asset-glyph"><Icon name="assets" :size="16" /></span>
                <span class="grow"><b class="truncate">{{ asset.name }}</b><small class="mono">{{ asset.assetId }} · {{ asset.report.triangles.toLocaleString() }} 面 · {{ bytes(asset.report.bytes) }}</small></span>
                <span class="faint small">{{ relativeTime(asset.createdAt) }}</span>
              </label>
            </div>
          </template>
          <div v-if="error" class="error" role="alert"><Icon name="alert" />{{ error }}</div>
        </div>
        <footer class="dialog-foot">
          <button :disabled="busy" @click="emit('close')">取消</button>
          <button class="primary" data-testid="confirm-create" :disabled="busy || !name.trim() || !!idError || (tab === 'asset' && !selectedAsset)" @click="create">
            <span v-if="busy" class="loader" style="border-top-color:#fff"></span>创建并进入编辑
          </button>
        </footer>
      </template>
      <DslImportPanel v-else :existing="existing" @busy="busy = $event" @cancel="emit('close')" @created="emit('created', $event)" />
    </section>
  </div>
</template>

<style scoped>
.source-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--s-2); padding: var(--s-4) var(--s-6) 0; }
.source-tabs button { justify-content: flex-start; height: auto; padding: var(--s-3); gap: var(--s-3); border-radius: var(--r-lg); background: var(--c-canvas); text-align: left; white-space: normal; }
.source-tabs button b { display: block; color: var(--c-fg); font-size: var(--fs-sm); font-weight: 600; }
.source-tabs button small { display: block; color: var(--c-fg-4); font-size: 11px; font-weight: 400; }
.source-tabs button.active { border-color: rgba(236, 72, 153, .55); background: linear-gradient(135deg, rgba(236, 72, 153, .12), rgba(168, 85, 247, .1)); }
.source-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: var(--c-surface-2); color: #f9a8d4; flex-shrink: 0; }
.asset-pick { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow: auto; }
.asset-option { display: flex; align-items: center; gap: var(--s-3); padding: var(--s-2) var(--s-3); border: 1px solid var(--c-border); border-radius: var(--r-md); background: var(--c-canvas); cursor: pointer; transition: border-color var(--t-fast) var(--ease); }
.asset-option:hover { border-color: var(--c-border-strong); }
.asset-option.active { border-color: rgba(236, 72, 153, .55); background: var(--c-accent-soft); }
.asset-option b { display: block; color: var(--c-fg); font-size: var(--fs-sm); font-weight: 500; }
.asset-option small { display: block; color: var(--c-fg-4); font-size: 11px; }
.asset-glyph { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--c-surface-2); color: var(--c-fg-3); }
</style>

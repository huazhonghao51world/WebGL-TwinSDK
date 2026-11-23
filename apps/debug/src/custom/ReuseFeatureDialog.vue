<script setup lang="ts">
/**
 * Pins a library function version into a case under a call name.
 * Fixed target case (workbench "从功能库引入") or fixed function (asset library "复用到案例").
 */
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import type { FeatureLibraryEntry, SceneSummary } from '@twin/sdk';
import Icon from '../../../shared/Icon.vue';
import { client, message } from '../../../shared/ui';

const props = defineProps<{ targetSceneId?: string; feature?: FeatureLibraryEntry }>();
const emit = defineEmits<{ close: []; done: [payload: { sceneId: string; name: string; featureId: string; version: number }] }>();
const library = shallowRef<FeatureLibraryEntry[]>([]);
const scenes = shallowRef<SceneSummary[]>([]);
const query = ref('');
const featureId = ref(props.feature?.latest.featureId || '');
const version = ref(props.feature?.latest.version || 0);
const sceneId = ref(props.targetSceneId || '');
const name = ref(props.feature?.latest.name || '');
const busy = ref(false);
const error = ref('');
const taken = shallowRef<string[]>([]);

onMounted(async () => {
  try {
    const [features, cases] = await Promise.all([props.feature ? Promise.resolve([props.feature]) : client.listFeatures(), props.targetSceneId ? Promise.resolve([]) : client.listScenes()]);
    library.value = features; scenes.value = cases;
  } catch (cause) { error.value = message(cause); }
});
const sceneName = (id: string) => scenes.value.find(scene => scene.sceneId === id)?.name || id;
const filtered = computed(() => {
  const text = query.value.trim().toLowerCase();
  return library.value.filter(entry => !text || `${entry.latest.title} ${entry.latest.name} ${entry.latest.category} ${entry.latest.description}`.toLowerCase().includes(text));
});
const selected = computed(() => library.value.find(entry => entry.latest.featureId === featureId.value) || null);
const usedHere = computed(() => selected.value?.usedBy.find(use => use.sceneId === sceneId.value) || null);
watch(sceneId, async id => {
  taken.value = [];
  if (!id) return;
  try { taken.value = (await client.customApis(id)).bindings.map(binding => binding.name); }
  catch (cause) { error.value = message(cause); }
}, { immediate: true });
function pick(entry: FeatureLibraryEntry) {
  featureId.value = entry.latest.featureId; version.value = entry.latest.version; name.value = entry.latest.name;
}
const nameError = computed(() => !/^[a-zA-Z_$][a-zA-Z0-9_$]{0,63}$/.test(name.value) ? '调用名需为 JavaScript 标识符'
  : taken.value.includes(name.value) && usedHere.value?.name !== name.value ? '目标案例已有同名 customApi，请换一个调用名' : '');
async function submit() {
  if (!selected.value || !sceneId.value || nameError.value) return;
  busy.value = true; error.value = '';
  try {
    const current = await client.customApis(sceneId.value);
    // Re-pinning the same function replaces its previous binding instead of duplicating it.
    const bindings = current.bindings.filter(binding => binding.featureId !== featureId.value && binding.name !== name.value);
    bindings.push({ name: name.value, featureId: featureId.value, version: version.value });
    await client.setCustomApis(sceneId.value, bindings);
    emit('done', { sceneId: sceneId.value, name: name.value, featureId: featureId.value, version: version.value });
  } catch (cause) { error.value = message(cause); }
  finally { busy.value = false; }
}
</script>

<template>
  <div class="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="reuse-title" @click.self="!busy && emit('close')">
    <section class="dialog reuse" data-testid="reuse-dialog">
      <header class="dialog-head">
        <div><h2 id="reuse-title">{{ feature ? '复用到其他案例' : '从专属功能库引入' }}</h2><p>函数在定制 SDK（代码）中实现；案例以「函数@版本」固定引用，函数发布新版本不影响已引用的案例，需在案例中手动升级。</p></div>
        <button class="ghost icon" aria-label="关闭" :disabled="busy" @click="emit('close')"><Icon name="x" /></button>
      </header>
      <div class="dialog-body">
        <div v-if="error" class="error" role="alert" style="margin-bottom:12px"><Icon name="alert" />{{ error }}</div>
        <template v-if="!feature">
          <div class="input-icon" style="margin-bottom:8px"><Icon name="search" /><input v-model="query" style="width:100%" placeholder="搜索函数名称 / 调用名 / 分类" aria-label="搜索函数" /></div>
          <ul class="pick-list">
            <li v-for="entry in filtered" :key="entry.latest.featureId">
              <button :class="{ on: entry.latest.featureId === featureId }" :data-testid="`reuse-pick-${entry.latest.name}`" @click="pick(entry)">
                <span class="glyph"><Icon name="zap" :size="14" /></span>
                <span class="grow" style="min-width:0"><b class="truncate">{{ entry.latest.title }}</b><small class="mono truncate">{{ entry.latest.name }} · v{{ entry.latest.version }}{{ entry.latest.originSceneIds.length ? ' · 来源 ' + entry.latest.originSceneIds.join(', ') : '' }}</small></span>
                <span class="pill">{{ entry.latest.category }}</span>
              </button>
            </li>
            <li v-if="!filtered.length" class="empty">定制 SDK 中暂无函数。在代码仓 packages/custom-sdk 中开发并注册后会出现在这里。</li>
          </ul>
        </template>
        <div v-if="selected" class="form-grid">
          <label v-if="!targetSceneId" class="field">目标案例
            <select v-model="sceneId" data-testid="reuse-scene" aria-label="目标案例">
              <option value="" disabled>选择案例</option>
              <option v-for="scene in scenes" :key="scene.sceneId" :value="scene.sceneId">{{ scene.name }}（{{ scene.sceneId }}）</option>
            </select>
          </label>
          <label class="field">版本
            <select v-model.number="version" aria-label="版本">
              <option v-for="item in selected.versions" :key="item.version" :value="item.version">v{{ item.version }} · {{ item.changelog || '无说明' }}</option>
            </select>
          </label>
          <label class="field">调用名<input v-model.trim="name" class="mono" data-testid="reuse-name" aria-label="调用名" /></label>
        </div>
        <p v-if="nameError" class="small" style="color:#fda4af;margin:0">{{ nameError }}</p>
        <p v-else-if="usedHere" class="small faint" style="margin:0">目标案例当前引用 v{{ usedHere.version }}（{{ usedHere.name }}），确认后将替换为所选版本。</p>
        <p v-if="selected && sceneId" class="small faint" style="margin:8px 0 0">引入后写入「{{ targetSceneId ? '当前案例' : sceneName(sceneId) }}」草稿绑定，重新发布后交付侧生效。</p>
      </div>
      <footer class="dialog-foot">
        <button :disabled="busy" @click="emit('close')">取消</button>
        <button class="primary" data-testid="reuse-submit" :disabled="busy || !selected || !sceneId || Boolean(nameError)" @click="submit"><Icon name="link" />{{ busy ? '处理中…' : '确认引用' }}</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.reuse { width: min(620px, 94vw); }
.pick-list { list-style: none; margin: 0 0 12px; padding: 0; max-height: 280px; overflow: auto; border: 1px solid var(--c-border); border-radius: var(--r-md); }
.pick-list li + li { border-top: 1px solid var(--c-border); }
.pick-list button { width: 100%; height: auto; justify-content: flex-start; gap: 10px; padding: 8px 10px; border: 0; border-radius: 0; background: none; text-align: left; }
.pick-list button.on { background: var(--c-accent-soft); box-shadow: inset 2px 0 0 var(--c-accent); }
.pick-list b { display: block; color: var(--c-fg); font-weight: 500; }
.pick-list small { display: block; color: var(--c-fg-4); font-size: 11px; }
.pick-list .empty { padding: 20px; text-align: center; color: var(--c-fg-4); font-size: var(--fs-sm); }
.glyph { display: grid; place-items: center; width: 28px; height: 28px; flex-shrink: 0; border-radius: 8px; background: var(--c-violet-soft); color: #c4b5fd; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.field select, .field input { width: 100%; }
</style>

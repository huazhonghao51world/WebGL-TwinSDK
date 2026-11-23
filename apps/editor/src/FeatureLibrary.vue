<script setup lang="ts">
/** 专属功能库: functions implemented in @twin/custom-sdk, grouped by the case they were developed for, bindable to any case. */
import { computed, onMounted, ref, shallowRef } from 'vue';
import type { CustomFeatureMeta, FeatureLibraryEntry, SceneSummary } from '@twin/sdk';
import Icon from '../../shared/Icon.vue';
import ReuseFeatureDialog from '../../debug/src/custom/ReuseFeatureDialog.vue';
import { client, message } from '../../shared/ui';
import { caseHref } from './route';

const library = shallowRef<FeatureLibraryEntry[]>([]);
const scenes = shallowRef<SceneSummary[]>([]);
const loading = ref(true);
const error = ref('');
const notice = ref('');
const query = ref('');
const category = ref('');
const detail = shallowRef<FeatureLibraryEntry | null>(null);
const detailVersion = ref(0);
const reuse = shallowRef<FeatureLibraryEntry | null>(null);

async function refresh() {
  loading.value = true;
  try {
    const [features, cases] = await Promise.all([client.listFeatures(), client.listScenes()]);
    library.value = features; scenes.value = cases; error.value = '';
  } catch (cause) { error.value = message(cause); }
  finally { loading.value = false; }
}
onMounted(refresh);
const sceneName = (id: string) => scenes.value.find(scene => scene.sceneId === id)?.name || id;
const categories = computed(() => [...new Set(library.value.map(entry => entry.latest.category))].sort());
const groups = computed(() => {
  const text = query.value.trim().toLowerCase();
  const map = new Map<string, FeatureLibraryEntry[]>();
  for (const entry of library.value) {
    const feature = entry.latest;
    if (category.value && feature.category !== category.value) continue;
    const origins = feature.originSceneIds.length ? feature.originSceneIds : ['__common'];
    if (text && !`${feature.title} ${feature.name} ${feature.featureId} ${feature.description} ${feature.category} ${origins.map(sceneName).join(' ')}`.toLowerCase().includes(text)) continue;
    for (const origin of origins) map.set(origin, [...(map.get(origin) || []), entry]);
  }
  return [...map.entries()].map(([sceneId, entries]) => ({ sceneId, name: sceneId === '__common' ? '通用（未指定来源案例）' : sceneName(sceneId), entries }));
});
const total = computed(() => library.value.length);
const detailFeature = computed<CustomFeatureMeta | null>(() => detail.value?.versions.find(item => item.version === detailVersion.value) || detail.value?.latest || null);
function openDetail(entry: FeatureLibraryEntry) { detail.value = entry; detailVersion.value = entry.latest.version; }
async function reused(payload: { sceneId: string; name: string; version: number }) {
  reuse.value = null;
  notice.value = `已将 ${payload.name}@v${payload.version} 绑定到案例「${sceneName(payload.sceneId)}」草稿，该案例重新发布后交付侧生效。`;
  await refresh();
}
</script>
<template>
  <section data-testid="feature-library">
    <div v-if="error" class="error" role="alert" style="margin-bottom:16px"><Icon name="alert" />{{ error }}<button @click="error = ''">关闭</button></div>
    <div v-if="notice" class="success" style="margin-bottom:16px"><Icon name="checkCircle" />{{ notice }}<button @click="notice = ''">关闭</button></div>
    <section class="list-toolbar">
      <div class="input-icon" style="width:320px"><Icon name="search" /><input v-model="query" style="width:100%;height:36px" placeholder="搜索函数名称 / 调用名 / 来源案例" aria-label="搜索专属功能" /></div>
      <select v-model="category" style="height:36px" aria-label="分类"><option value="">全部分类</option><option v-for="item in categories" :key="item" :value="item">{{ item }}</option></select>
      <span class="grow"></span>
      <span class="small faint">{{ total }} 个函数 · {{ groups.length }} 个来源案例</span>
      <button class="ghost icon" title="刷新" aria-label="刷新" @click="refresh"><Icon name="refresh" /></button>
    </section>
    <div v-if="loading" class="card card-pad"><div class="skeleton" style="height:20px"></div></div>
    <div v-else-if="!groups.length" class="card"><div class="empty-state">
      <span class="icon-wrap"><Icon name="zap" :size="22" /></span>
      <h3>{{ library.length ? '没有匹配的函数' : '专属功能库为空' }}</h3>
      <p>函数在代码仓 <code>packages/custom-sdk/src/features</code> 中用 <code>defineCustomApi</code> 实现，并在 <code>registry.ts</code> 注册；构建后出现在这里，可绑定到任意案例。</p>
    </div></div>
    <section v-for="group in groups" :key="group.sceneId" class="origin">
      <header class="origin-head">
        <Icon name="cases" :size="14" /><b>{{ group.name }}</b><span v-if="group.sceneId !== '__common'" class="mono faint small">{{ group.sceneId }}</span>
        <span class="grow"></span>
        <a v-if="group.sceneId !== '__common'" :href="caseHref(group.sceneId)" class="small">打开来源案例 →</a>
      </header>
      <div class="fn-grid">
        <article v-for="entry in group.entries" :key="group.sceneId + entry.latest.featureId" class="fn-card" :data-testid="`feature-${entry.latest.name}`">
          <div class="row" style="gap:10px">
            <span class="glyph"><Icon name="zap" :size="16" /></span>
            <div style="min-width:0;flex:1"><b class="truncate">{{ entry.latest.title }}</b><code class="truncate">customApi.{{ entry.latest.name }}</code></div>
            <span class="pill violet">v{{ entry.latest.version }}</span>
          </div>
          <p class="desc">{{ entry.latest.description || '暂无说明' }}</p>
          <div class="chips">
            <span class="pill">{{ entry.latest.category }}</span>
            <span class="pill" :class="entry.latest.origin === 'package' ? 'violet' : 'cyan'" :title="entry.latest.source">{{ entry.latest.origin === 'package' ? `接口包 ${entry.latest.package?.packageId}@${entry.latest.package?.packageVersion}` : '定制 SDK' }}</span>
            <span v-for="param in entry.latest.params.slice(0, 4)" :key="param.name" class="chip mono">{{ param.name }}{{ param.required ? '' : '?' }}: {{ param.type }}</span>
            <span v-if="entry.latest.params.length > 4" class="chip">+{{ entry.latest.params.length - 4 }}</span>
          </div>
          <footer>
            <span class="small faint truncate">{{ entry.usedBy.length ? `${entry.usedBy.length} 个案例引用` : '暂无引用' }} · {{ entry.latest.featureId }}</span>
            <span class="grow"></span>
            <button class="sm" @click="openDetail(entry)"><Icon name="eye" :size="12" />详情</button>
            <button class="sm primary" :data-testid="`reuse-${entry.latest.name}`" @click="reuse = entry"><Icon name="link" :size="12" />复用到案例</button>
          </footer>
        </article>
      </div>
    </section>

    <div v-if="detail && detailFeature" class="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="fn-detail-title" @click.self="detail = null">
      <section class="dialog detail">
        <header class="dialog-head">
          <div><h2 id="fn-detail-title">{{ detailFeature.title }} <code class="sig">customApi.{{ detailFeature.name }}</code></h2><p>{{ detailFeature.description || '暂无说明' }}</p></div>
          <button class="ghost icon" aria-label="关闭" @click="detail = null"><Icon name="x" /></button>
        </header>
        <div class="dialog-body detail-body">
          <div class="detail-main">
            <div class="row" style="gap:8px;margin-bottom:12px">
              <select v-model.number="detailVersion" aria-label="版本"><option v-for="item in detail.versions" :key="item.version" :value="item.version">v{{ item.version }}</option></select>
              <span class="small faint">{{ detailFeature.changelog || '无版本说明' }}</span>
            </div>
            <div class="section-label">参数</div>
            <table class="dparams">
              <tr v-for="param in detailFeature.params" :key="param.name"><td><code>{{ param.name }}{{ param.required ? '' : '?' }}</code></td><td class="mono">{{ param.type }}</td><td>{{ param.description }}<span v-if="param.default !== undefined" class="faint"> · 默认 {{ JSON.stringify(param.default) }}</span></td></tr>
            </table>
            <p v-if="!detailFeature.params.length" class="small faint">无参数</p>
            <div class="section-label">返回</div><p class="small">{{ detailFeature.returns || '—' }}</p>
            <div class="section-label">二开调用</div>
            <pre class="snippet">await app.customApi.call('{{ detailFeature.name }}', { {{ detailFeature.params.map(param => param.name).join(', ') }} });</pre>
            <div class="section-label">实现</div>
            <p class="small"><code>{{ detailFeature.source || '@twin/custom-sdk' }}</code> · {{ detailFeature.featureId }}@v{{ detailFeature.version }}</p>
          </div>
          <aside class="detail-side">
            <div class="section-label">来源案例</div>
            <a v-for="id in detailFeature.originSceneIds" :key="id" :href="caseHref(id)" class="use"><span class="truncate">{{ sceneName(id) }}</span><code>{{ id }}</code></a>
            <p v-if="!detailFeature.originSceneIds.length" class="small faint">通用</p>
            <div class="section-label">引用案例</div>
            <a v-for="use in detail.usedBy" :key="use.sceneId + use.name" :href="caseHref(use.sceneId)" class="use"><span class="truncate">{{ sceneName(use.sceneId) }}</span><code>{{ use.name }}@v{{ use.version }}</code></a>
            <p v-if="!detail.usedBy.length" class="small faint">暂无</p>
            <div class="section-label">版本历史</div>
            <div v-for="item in detail.versions" :key="item.version" class="small hist"><b>v{{ item.version }}</b> {{ item.changelog || '—' }}</div>
          </aside>
        </div>
        <footer class="dialog-foot">
          
          <button class="primary" @click="reuse = detail; detail = null"><Icon name="link" />复用到案例</button>
        </footer>
      </section>
    </div>
    <ReuseFeatureDialog v-if="reuse" :feature="reuse" @close="reuse = null" @done="reused" />
  </section>
</template>

<style scoped>
.list-toolbar { display: flex; align-items: center; gap: var(--s-3); margin-bottom: var(--s-4); }
.origin { margin-bottom: var(--s-5, 24px); }
.origin-head { display: flex; align-items: center; gap: 8px; margin-bottom: var(--s-3); color: var(--c-fg-2); }
.origin-head b { color: var(--c-fg); font-weight: 600; }
.fn-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: var(--s-3); }
.fn-card { display: flex; flex-direction: column; gap: 10px; padding: var(--s-4); border: 1px solid var(--c-border); border-radius: var(--r-lg, 14px); background: var(--c-surface, rgba(15, 23, 42, .6)); transition: border-color .15s, transform .15s; }
.fn-card:hover { border-color: rgba(168, 85, 247, .45); transform: translateY(-1px); }
.fn-card b { display: block; color: var(--c-fg); font-weight: 600; }
.fn-card code { display: block; font-size: var(--fs-xs); color: #f9a8d4; }
.glyph { display: grid; place-items: center; width: 34px; height: 34px; flex-shrink: 0; border-radius: 10px; background: linear-gradient(135deg, rgba(168, 85, 247, .25), rgba(236, 72, 153, .2)); color: #f5d0fe; }
.desc { margin: 0; min-height: 40px; font-size: var(--fs-sm); line-height: 1.55; color: var(--c-fg-3); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { padding: 1px 7px; border-radius: 6px; background: rgba(148, 163, 184, .1); color: var(--c-fg-3); font-size: 11px; }
.fn-card footer { display: flex; align-items: center; gap: 6px; padding-top: 10px; border-top: 1px solid var(--c-border); }
.detail { width: min(900px, 96vw); }
.sig { margin-left: 8px; font-size: var(--fs-sm); color: #f9a8d4; font-weight: 400; }
.detail-body { display: grid; grid-template-columns: 1fr 280px; gap: var(--s-4); }
.dparams { width: 100%; border-collapse: collapse; font-size: var(--fs-xs); }
.dparams td { padding: 5px 8px 5px 0; vertical-align: top; color: var(--c-fg-3); border-bottom: 1px solid var(--c-border); }
.dparams td:nth-child(2) { color: #c4b5fd; }
.dparams code, .detail-main code { color: #f9a8d4; }
.detail-main .section-label { margin: 14px 0 6px; font-size: 11px; font-weight: 600; color: var(--c-fg-4); letter-spacing: .04em; }
.snippet { margin: 0; padding: 10px 12px; border-radius: var(--r-md); background: #0b1020; border: 1px solid var(--c-border); font: var(--fs-xs) var(--font-mono); color: #e2e8f0; white-space: pre-wrap; }
.detail-side { max-height: 470px; overflow: auto; scrollbar-width: thin; }
.detail-side .section-label { margin: 12px 0 6px; font-size: 11px; font-weight: 600; color: var(--c-fg-4); letter-spacing: .04em; }
.detail-side .section-label:first-child { margin-top: 0; }
.param { display: flex; flex-direction: column; padding: 4px 0; }
.param code { font-size: var(--fs-xs); color: #c4b5fd; }
.param small { color: var(--c-fg-4); font-size: 11px; }
.use { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0; font-size: var(--fs-xs); }
.use code { color: #c4b5fd; }
.hist { padding: 3px 0; color: var(--c-fg-2); }
</style>

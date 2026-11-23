<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { API_DOCS, detectApis, type ApiDoc } from './examples/api-docs';

const props = defineProps<{ open: boolean; code: string; title: string }>();
const emit = defineEmits<{ close: [] }>();
const mode = ref<'current' | 'all'>('current');
const search = ref('');
const activeKey = ref('');

const detected = computed(() => detectApis(props.code));
const all = computed(() => {
  const query = search.value.trim().toLowerCase();
  return API_DOCS.filter(doc => !query || [doc.key, doc.signature, doc.desc, doc.group, doc.wdpapi || ''].some(text => text.toLowerCase().includes(query)));
});
const list = computed<ApiDoc[]>(() => (mode.value === 'current' ? detected.value : all.value));
const groups = computed(() => {
  const map = new Map<string, ApiDoc[]>();
  for (const doc of list.value) map.set(doc.group, [...(map.get(doc.group) || []), doc]);
  return [...map];
});
const active = computed(() => list.value.find(doc => doc.key === activeKey.value) || list.value[0] || null);
watch(() => [props.open, props.code], () => {
  if (!props.open) return;
  mode.value = detected.value.length ? 'current' : 'all';
  activeKey.value = list.value[0]?.key || '';
});
function keydown(event: KeyboardEvent) { if (event.key === 'Escape') { event.stopPropagation(); emit('close'); } }
</script>

<template>
  <div v-if="open" class="api-mask" data-testid="api-doc-dialog" tabindex="-1" @keydown="keydown" @click.self="emit('close')">
    <section class="api-dialog" role="dialog" aria-label="API 说明">
      <header>
        <strong>API 说明</strong>
        <span class="muted">{{ title }}</span>
        <span class="spacer"></span>
        <div class="tabs">
          <button :class="{ on: mode === 'current' }" @click="mode = 'current'; activeKey = detected[0]?.key || ''">当前示例 <em>{{ detected.length }}</em></button>
          <button :class="{ on: mode === 'all' }" data-testid="api-doc-all" @click="mode = 'all'; activeKey = all[0]?.key || ''">全部接口 <em>{{ API_DOCS.length }}</em></button>
        </div>
        <button class="close" aria-label="关闭" @click="emit('close')">×</button>
      </header>
      <div class="body">
        <nav>
          <input v-if="mode === 'all'" v-model="search" placeholder="搜索接口 / wdpapi 名称" aria-label="搜索接口" data-testid="api-doc-search" />
          <p v-if="!list.length" class="muted small">{{ mode === 'current' ? '当前代码未调用已收录的接口。' : '没有匹配的接口。' }}</p>
          <section v-for="[group, docs] in groups" :key="group">
            <div class="group">{{ group }}</div>
            <button v-for="doc in docs" :key="doc.key" :class="{ active: active?.key === doc.key }" :data-testid="`api-doc-${doc.key}`" @click="activeKey = doc.key">{{ doc.key }}</button>
          </section>
        </nav>
        <article v-if="active" data-testid="api-doc-detail">
          <h3>{{ active.key }}</h3>
          <code class="signature">{{ active.signature }}</code>
          <p>{{ active.desc }}</p>
          <p v-if="active.wdpapi" class="small muted">对应 wdpapi：<code>{{ active.wdpapi }}</code></p>
          <template v-if="active.params?.length">
            <h4>参数</h4>
            <table>
              <thead><tr><th>参数</th><th>类型</th><th>必填</th><th>默认值</th><th>取值</th><th>说明</th></tr></thead>
              <tbody>
                <tr v-for="param in active.params" :key="param.name">
                  <td><code>{{ param.name }}</code></td><td>{{ param.type }}</td><td>{{ param.required ? '是' : '否' }}</td>
                  <td>{{ param.default ?? '—' }}</td><td>{{ param.values ?? '—' }}</td><td>{{ param.desc }}</td>
                </tr>
              </tbody>
            </table>
          </template>
          <h4>返回值</h4>
          <p>{{ active.returns }}</p>
          <div v-if="active.exit" class="exit" data-testid="api-doc-exit"><h4>退出 / 恢复</h4><p>{{ active.exit }}</p></div>
          <template v-if="active.errors?.length"><h4>错误</h4><ul><li v-for="item in active.errors" :key="item">{{ item }}</li></ul></template>
          <template v-if="active.notes?.length"><h4>说明</h4><ul><li v-for="item in active.notes" :key="item">{{ item }}</li></ul></template>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.api-mask { position: fixed; inset: 0; z-index: 400; display: flex; align-items: center; justify-content: center; background: rgba(2, 6, 23, .7); backdrop-filter: blur(6px); }
.api-dialog { width: min(1180px, 94vw); height: min(780px, 90vh); display: flex; flex-direction: column; background: linear-gradient(180deg, #161f33, #111827); border: 1px solid rgba(148, 163, 184, .16); border-radius: var(--r-xl); box-shadow: var(--shadow-3); overflow: hidden; }
header { display: flex; align-items: center; gap: var(--s-3); padding: var(--s-3) var(--s-4); border-bottom: 1px solid var(--c-border); }
header strong { color: var(--c-fg); }
.spacer { flex: 1; }
.muted { color: var(--c-fg-3); }
.small { font-size: var(--fs-xs); }
.tabs { display: flex; gap: 4px; }
.tabs button { height: 28px; font-size: var(--fs-xs); }
.tabs button.on { background: var(--c-accent-soft); border-color: rgba(236, 72, 153, .45); color: #fbcfe8; }
.tabs em { font-style: normal; color: var(--c-fg-4); margin-left: 4px; }
.close { width: 30px; height: 30px; padding: 0; font-size: 18px; line-height: 1; }
.body { flex: 1; display: grid; grid-template-columns: 280px 1fr; min-height: 0; }
nav { border-right: 1px solid var(--c-border); overflow: auto; padding: var(--s-2); background: rgba(15, 23, 42, .5); }
nav input { width: 100%; margin-bottom: var(--s-2); }
.group { margin: var(--s-3) 4px 4px; font-size: 11px; font-weight: 600; letter-spacing: .08em; color: var(--c-fg-4); }
nav button { display: block; width: 100%; height: 28px; text-align: left; border: 0; background: none; padding: 0 var(--s-2); font-family: var(--font-mono); font-size: var(--fs-xs); font-weight: 400; color: var(--c-fg-3); border-radius: var(--r-sm); }
nav button:hover:not(:disabled) { background: rgba(148, 163, 184, .07); color: var(--c-fg); }
nav button.active { background: var(--c-accent-soft); color: #fbcfe8; }
article { overflow: auto; padding: var(--s-4) var(--s-5); font-size: var(--fs-sm); line-height: 1.65; color: var(--c-fg-2); }
h3 { margin: 0 0 6px; font-family: var(--font-mono); color: #f9a8d4; }
h4 { margin: var(--s-4) 0 6px; font-size: var(--fs-sm); color: #c4b5fd; }
.signature { display: block; padding: var(--s-2) var(--s-3); background: var(--c-bg); border: 1px solid var(--c-border); border-radius: var(--r-md); color: #fde68a; white-space: pre-wrap; }
table { width: 100%; border-collapse: collapse; font-size: var(--fs-xs); }
th, td { border: 1px solid var(--c-border); padding: 6px var(--s-2); vertical-align: top; text-align: left; }
th { background: var(--c-canvas); color: var(--c-fg-3); font-weight: 500; }
td code { color: #67e8f9; }
.exit { margin-top: var(--s-3); padding: 4px var(--s-3) var(--s-2); border-left: 3px solid var(--c-warning); background: var(--c-warning-soft); border-radius: var(--r-sm); }
.exit h4 { color: #fcd34d; }
ul { margin: 0; padding-left: 18px; }
</style>
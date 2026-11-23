<script setup lang="ts">
/**
 * AI code-writing assistant for the API debug console. Writes runnable scripts into the code box from a prompt,
 * keeps the previous code for one-click undo, and reports keep / discard / edit / run outcomes plus 👍/👎
 * to the agent backend as `codegen` turns. Never runs code by itself.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { TwinViewer } from '@twin/sdk';
import Icon from '../../shared/Icon.vue';
import { siteUrl } from '../../shared/ui';
import { apiReference } from './examples/api-docs';
import { findExample } from './examples/catalog';
import type { RunResult } from './runner';

const code = defineModel<string>({ required: true });
const props = defineProps<{ viewer: TwinViewer | null; sceneId: string; lastRun: RunResult | null }>();
const emit = defineEmits<{ run: [] }>();

type Phase = 'idle' | 'generating' | 'review';
const phase = ref<Phase>('idle');
const prompt = ref('');
const modify = ref(false);
const focused = ref(false);
const error = ref<{ text: string; config: boolean } | null>(null);
const result = ref<{ turnId: string; explanation: string; lines: number; ms: number; model: string } | null>(null);
const rating = ref<'satisfied' | 'unsatisfied' | null>(null);
const edited = ref(false);
const showExplain = ref(true);
const input = ref<HTMLTextAreaElement>();
let previous = '';
let generated = '';
let controller: AbortController | null = null;
let reportedRun: string | null = null;
let reference: string | null = null;
const HISTORY_KEY = 'twin-codegen-history';
const history = ref<string[]>(JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'));
const sessionKey = computed(() => `twin-codegen-session:${props.sceneId}`);

const hasDsl = computed(() => { try { return Boolean(props.viewer?.scene.getDocument().semantics); } catch { return false; } });
const suggestions = computed(() => [
  ...(hasDsl.value ? ['依次聚焦所有业务实体，每个停留 1 秒，最后回到初始视角', '高亮所有空调设备并临时隐藏屋顶，3 秒后恢复会话', '列出全部业务实体及其能力和绑定的数据点']
    : ['依次飞到每个视点，最后回到初始视角', '给每个模型实体上方加一个显示名称的 POI', '统计场景实体数量、三角面数和当前帧率']),
  '在场景中心绘制一个半径 20 米的扫描范围圈',
]);
const showSuggest = computed(() => focused.value && !prompt.value.trim() && phase.value !== 'generating');

function context(): string {
  const viewer = props.viewer;
  if (!viewer || viewer.getState() !== 'ready') return `案例 ${props.sceneId}（场景尚未就绪）`;
  const doc = viewer.scene.getDocument();
  const lines = [`案例 ID：${doc.sceneId}；名称：${doc.name}；坐标系：右手系 Y 轴向上，单位米。`];
  lines.push(`模型实体（共 ${doc.entities.length}）：${doc.entities.slice(0, 40).map(entity => `${entity.entityId}「${entity.name}」${entity.kind}${entity.businessId ? ` customId=${entity.businessId}` : ''}`).join('；')}`);
  if (doc.bookmarks.length) lines.push(`视点（第一个为初始视点）：${doc.bookmarks.map(view => `${view.id}「${view.name}」`).join('、')}`);
  if (doc.semantics) {
    const semantics = doc.semantics;
    lines.push(`DSL 合同 ${semantics.contract}；业务实体（共 ${semantics.entities.length}）：${semantics.entities.slice(0, 60).map(entity => `${entity.id}「${entity.name}」kind=${entity.kind} 能力=[${entity.capabilities.join(',')}]`).join('；')}`);
    if (semantics.views.length) lines.push(`DSL 视角：${semantics.views.map(view => view.id).join('、')}`);
    if (semantics.bindings.length) lines.push(`数据绑定：${semantics.bindings.slice(0, 20).map(binding => `${String(binding.pointId)}→${String((binding.target as { entityId?: string })?.entityId)}`).join('；')}`);
  } else lines.push('该案例没有 DSL semantics，请直接使用 viewer 接口。');
  return lines.join('\n');
}
function referenceText(): string {
  if (reference) return reference;
  const samples = ['dsl.inspect', 'camera.focusEntity', 'poi.add'].map(id => findExample(id)).filter(Boolean)
    .map(example => `#### 示例：${example!.title}\n\`\`\`js\n${example!.code.trim()}\n\`\`\``).join('\n');
  reference = `${apiReference(60000)}\n### 参考写法\n${samples}`;
  return reference;
}
async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.message || `HTTP ${response.status}`), { code: data.code });
  return data as T;
}
const event = (action: 'accept' | 'discard' | 'run' | 'edit', extra: Record<string, unknown> = {}) => {
  if (result.value) void post(`/agent/codegen/${result.value.turnId}/events`, { action, ...extra }).catch(() => {});
};

async function generate(text = prompt.value) {
  const request = text.trim();
  if (!request || phase.value === 'generating') return;
  if (phase.value === 'review') keep(false);
  error.value = null;
  phase.value = 'generating';
  controller = new AbortController();
  history.value = [request, ...history.value.filter(item => item !== request)].slice(0, 6);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value));
  try {
    const data = await post<{ sessionId: string; turnId: string; code: string; explanation: string; model: string; durationMs: number }>('/agent/codegen', {
      sceneId: props.sceneId, sessionId: sessionStorage.getItem(sessionKey.value) || undefined,
      prompt: request, code: code.value, modify: modify.value && Boolean(code.value.trim()), context: context(), reference: referenceText(),
    }, controller.signal);
    sessionStorage.setItem(sessionKey.value, data.sessionId);
    previous = code.value;
    generated = `${data.code.trimEnd()}\n`;
    code.value = generated;
    result.value = { turnId: data.turnId, explanation: data.explanation, lines: generated.split('\n').length - 1, ms: data.durationMs, model: data.model };
    rating.value = null; edited.value = false; reportedRun = props.lastRun?.runId || null; showExplain.value = true;
    prompt.value = '';
    phase.value = 'review';
  } catch (cause) {
    phase.value = result.value && code.value === generated ? 'review' : 'idle';
    if ((cause as Error).name === 'AbortError') return;
    const codeName = (cause as { code?: string }).code;
    error.value = { text: codeName === 'E_CAPABILITY_UNAVAILABLE' ? '大模型网关未配置' : (cause as Error).message, config: codeName === 'E_CAPABILITY_UNAVAILABLE' };
  } finally { controller = null; }
}
function cancel() { controller?.abort(); }
/** Keep the generated code and close the review strip (the record stays for statistics). */
function keep(report = true) {
  if (report) event('accept');
  phase.value = 'idle';
}
function discard() {
  event('discard');
  code.value = previous;
  phase.value = 'idle';
  result.value = null;
}
function runNow() {
  event('accept');
  emit('run');
}
function rate(value: 'satisfied' | 'unsatisfied') {
  if (!result.value) return;
  rating.value = rating.value === value ? null : value;
  void post(`/agent/codegen/${result.value.turnId}/feedback`, { rating: rating.value, reasons: rating.value === 'unsatisfied' ? ['wrong_result'] : [] }).catch(() => {});
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void generate(); }
  else if (event.key === 'Escape') { if (phase.value === 'generating') cancel(); else input.value?.blur(); }
}
function autoGrow() {
  const element = input.value;
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
}
function pick(text: string) { prompt.value = text; void nextTick(() => { autoGrow(); input.value?.focus(); }); }
function focus() { input.value?.focus(); }
function globalKey(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); focus(); }
}

watch(code, value => {
  if (phase.value === 'review' && result.value && !edited.value && value !== generated) { edited.value = true; event('edit'); }
});
watch(() => props.lastRun, run => {
  if (!run || !result.value || run.runId === reportedRun) return;
  if (code.value !== generated && !edited.value) return;
  reportedRun = run.runId;
  event('run', { ok: run.ok, durationMs: Math.round(run.durationMs), ...(run.error ? { error: run.error.message } : {}) });
});
watch(prompt, () => nextTick(autoGrow));
onMounted(() => window.addEventListener('keydown', globalKey));
onBeforeUnmount(() => { controller?.abort(); window.removeEventListener('keydown', globalKey); });
defineExpose({ focus });
</script>

<template>
  <div class="assist" :class="[phase, { focused }]" data-testid="code-assist">
    <div class="assist-box">
      <span class="spark"><Icon name="sparkles" :size="15" /></span>
      <textarea ref="input" v-model="prompt" rows="1" data-testid="assist-input" aria-label="AI 写代码提示词"
        :placeholder="phase === 'generating' ? 'AI 正在编写代码…' : '描述想联调的效果，AI 帮你写代码（Ctrl+K）'"
        :disabled="phase === 'generating'" @keydown="onKey" @focus="focused = true" @blur="focused = false" @input="autoGrow"></textarea>
      <label v-if="code.trim()" class="mod" :title="modify ? '在当前代码基础上修改' : '忽略当前代码，重新编写'">
        <input v-model="modify" type="checkbox" :disabled="phase === 'generating'" data-testid="assist-modify" />改当前代码
      </label>
      <button v-if="phase === 'generating'" class="ghost icon sm" title="停止 (Esc)" aria-label="停止生成" @click="cancel"><Icon name="stop" :size="13" /></button>
      <button v-else class="icon sm send" :disabled="!prompt.trim()" title="生成 (Enter)" aria-label="生成代码" data-testid="assist-send" @mousedown.prevent @click="generate()"><Icon name="send" :size="13" /></button>
    </div>
    <div v-if="phase === 'generating'" class="progress" role="status"><i></i><span>结合当前案例与 API 参考编写中…</span></div>
    <div v-if="showSuggest" class="suggest" @mousedown.prevent>
      <span class="faint">Enter 生成 · Shift+Enter 换行 · 试试：</span>
      <button v-for="text in [...history.slice(0, 2), ...suggestions].slice(0, 5)" :key="text" class="chip" @click="pick(text)">{{ text }}</button>
    </div>
    <div v-if="error" class="assist-error" role="alert">
      <Icon name="alert" :size="13" /><span>{{ error.text }}</span>
      <a v-if="error.config" :href="siteUrl('editor', '/#/agent')" target="_blank" rel="noopener">前往 Agent 管理配置模型</a>
      <button class="ghost sm" @click="error = null">关闭</button>
    </div>
    <div v-if="phase === 'review' && result" class="review" data-testid="assist-review">
      <div class="review-row">
        <span class="badge"><Icon name="sparkles" :size="12" />AI 已写入 {{ result.lines }} 行<template v-if="edited"> · 已手动修改</template></span>
        <span class="faint small">{{ (result.ms / 1000).toFixed(1) }}s · {{ result.model }}</span>
        <span class="grow"></span>
        <button class="ghost icon sm" :class="{ on: rating === 'satisfied' }" title="有用" aria-label="有用" data-testid="assist-up" @click="rate('satisfied')"><Icon name="thumbUp" :size="13" /></button>
        <button class="ghost icon sm" :class="{ on: rating === 'unsatisfied', bad: rating === 'unsatisfied' }" title="不对" aria-label="不对" @click="rate('unsatisfied')"><Icon name="thumbDown" :size="13" /></button>
        <button class="sm" data-testid="assist-discard" title="恢复生成前的代码" @click="discard"><Icon name="undo" :size="12" />撤销</button>
        <button class="sm" data-testid="assist-keep" @click="keep()"><Icon name="check" :size="12" />保留</button>
        <button class="primary sm" data-testid="assist-run" @click="runNow"><Icon name="play" :size="11" />运行</button>
      </div>
      <p v-if="result.explanation && showExplain" class="explain">{{ result.explanation }}<button class="ghost sm" @click="showExplain = false">收起</button></p>
    </div>
  </div>
</template>

<style scoped>
.assist { position: relative; margin: var(--s-2) var(--s-3) 0; }
.assist-box { display: flex; align-items: flex-start; gap: 6px; padding: 5px 5px 5px 10px; border: 1px solid var(--c-border-strong); border-radius: var(--r-lg); background: var(--c-canvas); transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease); }
.assist.focused .assist-box, .assist.generating .assist-box { border-color: rgba(236, 72, 153, .55); box-shadow: 0 0 0 3px rgba(236, 72, 153, .12); }
.spark { display: grid; place-items: center; height: 26px; color: #f9a8d4; flex-shrink: 0; }
.assist.generating .spark { animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .35; } }
textarea { flex: 1; min-height: 26px; max-height: 120px; padding: 4px 2px; border: 0; background: transparent; resize: none; color: var(--c-fg); font-family: var(--font-sans); font-size: var(--fs-sm); line-height: 18px; overflow-y: auto; box-shadow: none !important; }
textarea:focus-visible { box-shadow: none !important; }
.mod { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 6px; border-radius: var(--r-sm); color: var(--c-fg-4); font-size: 11px; white-space: nowrap; cursor: pointer; }
.mod input { width: 13px; height: 13px; }
.send { background: var(--g-accent); border-color: transparent; color: #fff; }
.send:disabled { background: var(--c-surface-2); color: var(--c-fg-4); }
.progress { position: relative; display: flex; align-items: center; gap: 8px; margin-top: 6px; color: var(--c-fg-3); font-size: 11px; }
.progress i { width: 64px; height: 3px; border-radius: 2px; background: linear-gradient(90deg, transparent, #ec4899, #a855f7, transparent); background-size: 200% 100%; animation: shimmer 1.1s linear infinite; }
.suggest { position: absolute; z-index: 20; left: 0; right: 0; top: calc(100% + 4px); display: flex; flex-wrap: wrap; gap: 6px; padding: var(--s-2); border: 1px solid var(--c-border-strong); border-radius: var(--r-md); background: var(--c-surface); box-shadow: var(--shadow-2); font-size: 11px; }
.chip { height: 24px; padding: 0 var(--s-2); border-radius: var(--r-pill); font-size: 11px; font-weight: 400; color: var(--c-fg-2); white-space: normal; text-align: left; }
.assist-error { display: flex; align-items: center; gap: 6px; margin-top: 6px; padding: 4px var(--s-2); border-radius: var(--r-sm); background: var(--c-danger-soft); color: #fecdd3; font-size: var(--fs-xs); }
.assist-error a { color: #f9a8d4; }
.assist-error button { margin-left: auto; height: 22px; }
.review { margin-top: 6px; padding: 6px var(--s-2); border: 1px solid rgba(168, 85, 247, .35); border-radius: var(--r-md); background: linear-gradient(135deg, rgba(236, 72, 153, .08), rgba(168, 85, 247, .08)); }
.review-row { display: flex; align-items: center; gap: 4px; }
.review-row button.sm { height: 26px; }
.badge { display: inline-flex; align-items: center; gap: 4px; color: #f9a8d4; font-size: var(--fs-xs); font-weight: 600; }
.on { color: #6ee7b7 !important; background: var(--c-success-soft) !important; }
.on.bad { color: #fda4af !important; background: var(--c-danger-soft) !important; }
.explain { display: flex; align-items: flex-start; gap: 6px; margin: 6px 0 0; color: var(--c-fg-3); font-size: var(--fs-xs); line-height: 1.6; white-space: pre-wrap; }
.explain button { height: 20px; margin-left: auto; flex-shrink: 0; }
</style>

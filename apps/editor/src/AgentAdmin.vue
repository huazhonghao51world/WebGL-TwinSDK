<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import type { Role } from '@twin/sdk';
import { describeStep, RATING_OPTIONS, REASON_OPTIONS, type AgentStepLike } from '../../../packages/agent/src/labels.js';
import coverage from '../../../packages/agent/src/coverage.json';

/**
 * Agent 管理：场景 AI 助手的对话记录、用户评价、人工复核与大模型网关配置。
 * 数据来自平台 platform.sqlite 的 agent_sessions / agent_turns / agent_llm_calls / agent_config。
 */
const props = defineProps<{ role: Role }>();

interface Turn {
  id: string; sessionId: string; seq: number; at: number; sceneId: string; deliveryCode: string; origin: string;
  question: string; reply: string; mode: string; kind?: string; model: string; outcome: string; rounds: number; stepCount: number; failedSteps: number;
  tools: string[]; durationMs: number; llmCalls: number; llmMs: number; promptTokens: number; completionTokens: number; error: string | null;
  rating: string | null; ratingReasons: string[]; ratingComment: string; ratedAt: number | null;
  review: string | null; reviewNote: string; reviewedBy: string | null; reviewedAt: number | null;
}
interface SdkCall { api: string; args?: unknown; ok: boolean; ms?: number; depth?: number; result?: unknown; error?: string }
interface TurnDetail extends Turn {
  steps: Array<AgentStepLike & { sdkCalls?: SdkCall[] }>;
  calls: Array<{ at: number; model: string; latencyMs: number; status: string; promptTokens: number; completionTokens: number; finishReason: string; toolCalls: number; error: string | null }>;
}
interface Session {
  id: string; sceneId: string; deliveryCode: string; origin: string; clientIp: string; userAgent: string; sdkVersion: string; client: string;
  startedAt: number; lastAt: number; turnCount: number; satisfied: number; unsatisfied: number; failed: number; firstQuestion: string;
}
interface Stats {
  turns: number; sessions: number; rated: number; reviewed: number;
  ratings: Record<string, number>; reviews: Record<string, number>; outcomes: Record<string, number>; modes: Record<string, number>; kinds?: Record<string, number>; reasons: Record<string, number>;
  satisfactionRate: number | null; achievementRate: number | null; completionRate: number | null;
  durationMs: { avg: number; p90: number }; tokens: { prompt: number; completion: number; llmCalls: number };
  tools: Array<{ name: string; calls: number; failures: number }>;
  sdkApis: Array<{ api: string; calls: number; failures: number; tools: string[] }>;
  daily: Array<{ day: string; turns: number; satisfied: number; unsatisfied: number; failed: number }>;
}
interface LlmConfig { baseUrl: string; model: string; enabled: boolean; temperature: number; reasoningEffort: string; hasKey: boolean; keyMasked: string; ready: boolean; updatedAt: number | null; updatedBy: string | null }

const RATING_TEXT: Record<string, string> = Object.fromEntries(RATING_OPTIONS.map(o => [o.value, o.label]));
const REASON_TEXT: Record<string, string> = Object.fromEntries(REASON_OPTIONS.map(o => [o.value, o.label]));
const REVIEW_OPTIONS = [{ value: 'achieved', label: '已实现' }, { value: 'partial', label: '部分实现' }, { value: 'failed', label: '未实现' }] as const;
const REVIEW_TEXT: Record<string, string> = Object.fromEntries(REVIEW_OPTIONS.map(o => [o.value, o.label]));
const OUTCOME_TEXT: Record<string, string> = { completed: '完成', truncated: '步骤超限', error: '出错', cancelled: '取消' };
const PRESETS = [
  { key: 'all', label: '全部', query: {} },
  { key: 'unsatisfied', label: '用户：不符合', query: { rating: 'unsatisfied' } },
  { key: 'partial', label: '用户：部分满足', query: { rating: 'partial' } },
  { key: 'truncated', label: '步骤超限', query: { outcome: 'truncated' } },
  { key: 'error', label: '出错', query: { outcome: 'error' } },
  { key: 'unreviewed', label: '待复核', query: { review: 'none' } },
  { key: 'failed', label: '复核：未实现', query: { review: 'failed' } },
] as const;

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin', cache: 'no-store', ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> || {}) },
  });
  const text = await response.text();
  let body: { code?: string; message?: string } | null = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  if (!response.ok) throw new Error(body?.message ? `${body.code}: ${body.message}` : `HTTP ${response.status}`);
  return body as T;
}
const query = (params: Record<string, unknown>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '' && value !== null) search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};
const time = (at: number | null) => (at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '—');
const pct = (value: number | null) => (value === null ? '—' : `${Math.round(value * 1000) / 10}%`);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const json = (value: unknown) => JSON.stringify(value, null, 2);
const stepText = (step: AgentStepLike) => { try { return describeStep(step); } catch { return step.name; } };

const view = ref<'overview' | 'turns' | 'sessions' | 'executors' | 'config'>('overview');
const error = ref('');
const notice = ref('');
const busy = ref(false);
async function run(task: () => Promise<void>) {
  error.value = '';
  busy.value = true;
  try { await task(); } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); } finally { busy.value = false; }
}

/* ---------------------------------------------------------------- filters shared by overview / turns */
const range = ref<'1' | '7' | '30' | 'all'>('7');
const sceneFilter = ref('');
/** scene = 场景助手对话；codegen = API 联调代码生成。 */
const kindFilter = ref<'' | 'scene' | 'codegen'>('');
const KIND_TEXT: Record<string, string> = { scene: '场景助手', codegen: '联调代码生成' };
const rangeQuery = computed(() => ({
  from: range.value === 'all' ? undefined : Date.now() - Number(range.value) * 86400000,
  sceneId: sceneFilter.value.trim() || undefined,
  kind: kindFilter.value || undefined,
}));

/* ---------------------------------------------------------------- overview */
const stats = ref<Stats | null>(null);
async function loadStats() { stats.value = await api<Stats>(`/agent/stats${query(rangeQuery.value)}`); }
const maxDaily = computed(() => Math.max(1, ...(stats.value?.daily || []).map(d => d.turns)));

/* ---------------------------------------------------------------- turns */
const preset = ref<(typeof PRESETS)[number]['key']>('all');
const filters = reactive({ q: '', tool: '', mode: '', api: '' });
const page = reactive({ offset: 0, limit: 30, total: 0 });
const turns = ref<Turn[]>([]);
const detail = ref<TurnDetail | null>(null);
const reviewNote = ref('');
const turnQuery = computed(() => ({
  ...rangeQuery.value, ...PRESETS.find(p => p.key === preset.value)!.query,
  q: filters.q.trim() || undefined, tool: filters.tool || undefined, mode: filters.mode || undefined, api: filters.api || undefined,
}));
async function loadTurns(reset = false) {
  if (reset) page.offset = 0;
  const result = await api<{ total: number; items: Turn[] }>(`/agent/turns${query({ ...turnQuery.value, limit: page.limit, offset: page.offset })}`);
  turns.value = result.items;
  page.total = result.total;
}
async function openTurn(id: string) {
  detail.value = await api<TurnDetail>(`/agent/turns/${id}`);
  reviewNote.value = detail.value.reviewNote;
}
async function review(value: string | null) {
  if (!detail.value) return;
  detail.value = await api<TurnDetail>(`/agent/turns/${detail.value.id}/review`, { method: 'POST', body: JSON.stringify({ review: value, note: reviewNote.value }) });
  const row = turns.value.find(turn => turn.id === detail.value!.id);
  if (row) Object.assign(row, { review: detail.value.review, reviewNote: detail.value.reviewNote });
  notice.value = value ? `已标记为「${REVIEW_TEXT[value]}」` : '已清除复核标记';
}
const exportUrl = computed(() => `/api/agent/export${query(turnQuery.value)}`);
const toolNames = computed(() => (stats.value?.tools || []).map(tool => tool.name));
const calledApis = computed(() => (stats.value?.sdkApis || []).map(item => item.api));

/* ---------------------------------------------------------------- executor coverage (packages/agent/src/coverage.json) */
type CoverageApi = (typeof coverage.apis)[number];
const categories = coverage.categories as Record<string, { label: string; applicable: boolean; description: string }>;
const STATUS_TEXT: Record<string, string> = { covered: '已覆盖', ...Object.fromEntries(Object.entries(categories).map(([key, value]) => [key, value.label])) };
const STATUS_CLASS: Record<string, string> = { covered: 'green', planned: 'amber' };
const coverageFilter = reactive({ status: '', namespace: '', q: '' });
const namespaces = computed(() => {
  const groups = new Map<string, { total: number; covered: number; planned: number; other: number }>();
  for (const api of coverage.apis) {
    const entry = groups.get(api.namespace) || { total: 0, covered: 0, planned: 0, other: 0 };
    entry.total++;
    if (api.status === 'covered') entry.covered++;
    else if (api.status === 'planned') entry.planned++;
    else entry.other++;
    groups.set(api.namespace, entry);
  }
  return [...groups.entries()].map(([name, value]) => ({ name, ...value })).sort((a, b) => b.total - a.total);
});
const runtimeByApi = computed(() => new Map((stats.value?.sdkApis || []).map(item => [item.api, item])));
const runtimeByTool = computed(() => new Map((stats.value?.tools || []).map(item => [item.name, item])));
const filteredApis = computed(() => coverage.apis.filter((api: CoverageApi) =>
  (!coverageFilter.status || api.status === coverageFilter.status)
  && (!coverageFilter.namespace || api.namespace === coverageFilter.namespace)
  && (!coverageFilter.q || `${api.api} ${api.doc} ${api.reason} ${api.tools.join(' ')}`.toLowerCase().includes(coverageFilter.q.toLowerCase()))));
const notApplicable = computed(() => coverage.surfaceCount - coverage.applicable);
async function showTurnsForApi(api: string) {
  filters.api = api;
  preset.value = 'all';
  view.value = 'turns';
}

/* ---------------------------------------------------------------- sessions */
const sessions = ref<Session[]>([]);
const sessionTotal = ref(0);
const sessionDetail = ref<(Session & { sceneRevision: string; turns: Turn[] }) | null>(null);
async function loadSessions() {
  const result = await api<{ total: number; items: Session[] }>(`/agent/sessions${query({ ...rangeQuery.value, limit: 100 })}`);
  sessions.value = result.items;
  sessionTotal.value = result.total;
}
async function openSession(id: string) { sessionDetail.value = await api(`/agent/sessions/${id}`); }
async function jumpToTurn(id: string) { view.value = 'turns'; await openTurn(id); }

/* ---------------------------------------------------------------- model config (admin) */
const isAdmin = computed(() => props.role === 'admin');
const config = ref<LlmConfig | null>(null);
const form = reactive({ baseUrl: '', model: '', apiKey: '', clearKey: false, enabled: true, temperature: 0.1, reasoningEffort: 'auto' });
const models = ref<string[]>([]);
async function loadConfig() {
  config.value = await api<LlmConfig>('/agent/config');
  Object.assign(form, { baseUrl: config.value.baseUrl, model: config.value.model, apiKey: '', clearKey: false, enabled: config.value.enabled, temperature: config.value.temperature, reasoningEffort: config.value.reasoningEffort || 'auto' });
}
async function fetchModels() {
  models.value = (await api<{ models: string[] }>('/agent/models', { method: 'POST', body: JSON.stringify({ baseUrl: form.baseUrl, ...(form.apiKey ? { apiKey: form.apiKey } : {}) }) })).models;
  if (models.value.length && !models.value.includes(form.model)) form.model = models.value[0];
  notice.value = models.value.length ? `连接成功，共 ${models.value.length} 个模型` : '接口未返回模型列表，请手动填写模型名';
}
async function saveConfig() {
  config.value = await api<LlmConfig>('/agent/config', { method: 'PUT', body: JSON.stringify({ ...form, apiKey: form.apiKey || undefined }) });
  form.apiKey = '';
  form.clearKey = false;
  notice.value = `已保存：${config.value.model}${config.value.ready ? '（已启用）' : '（未就绪）'}`;
}

async function refresh() {
  notice.value = '';
  await run(async () => {
    if (view.value === 'overview') await loadStats();
    if (view.value === 'turns') { await loadTurns(); if (!stats.value) await loadStats(); }
    if (view.value === 'sessions') await loadSessions();
    if (view.value === 'executors') await loadStats();
    if (view.value === 'config' && isAdmin.value) await loadConfig();
  });
}
watch(view, refresh);
watch([range, sceneFilter, kindFilter], () => refresh());
watch([preset, () => filters.tool, () => filters.mode, () => filters.api], () => { if (view.value === 'turns') run(() => loadTurns(true)); });
onMounted(refresh);
</script>

<template>
  <div class="agent-admin page"><div class="page-inner">
    <section class="page-head agent-head">
      <div><span class="eyebrow">Scene Agent</span><h1>Agent 管理</h1><p>场景 AI 助手的会话、用户反馈、人工复核、执行器覆盖与模型配置。</p></div>
      <span class="pill violet">{{ role }}</span>
    </section>
    <div class="toolbar">
      <div class="tab-bar agent-tabs">
        <button :class="{ active: view === 'overview' }" @click="view = 'overview'">概览</button>
        <button :class="{ active: view === 'turns' }" data-testid="agent-tab-turns" @click="view = 'turns'">对话记录</button>
        <button :class="{ active: view === 'sessions' }" @click="view = 'sessions'">会话</button>
        <button :class="{ active: view === 'executors' }" data-testid="agent-tab-executors" @click="view = 'executors'">执行器</button>
        <button :class="{ active: view === 'config' }" data-testid="agent-tab-config" @click="view = 'config'">模型配置</button>
      </div>
      <div class="row">
        <select v-model="range" aria-label="时间范围"><option value="1">近 24 小时</option><option value="7">近 7 天</option><option value="30">近 30 天</option><option value="all">全部</option></select>
        <select v-model="kindFilter" aria-label="记录类别" data-testid="agent-kind-filter"><option value="">全部类别</option><option value="scene">场景助手对话</option><option value="codegen">联调代码生成</option></select>
        <input v-model.lazy="sceneFilter" placeholder="场景 ID（可选）" aria-label="场景过滤" style="width:160px" />
        <button :disabled="busy" @click="refresh">刷新</button>
      </div>
    </div>
    <div v-if="error" class="toast-row" style="padding-top:10px"><div class="error" role="alert">{{ error }} <button @click="error = ''">关闭</button></div></div>
    <div v-if="notice" class="toast-row" style="padding-top:10px"><div class="success">{{ notice }} <button @click="notice = ''">关闭</button></div></div>

    <!-- ------------------------------------------------------------ 概览 -->
    <main v-if="view === 'overview'" class="agent-main">
      <template v-if="stats">
        <section class="stats-bar agent-stats">
          <div class="stat"><span>对话轮次</span><strong data-testid="agent-stat-turns">{{ stats.turns }}</strong><small>{{ stats.sessions }} 个会话<template v-if="stats.kinds"> · 场景 {{ stats.kinds.scene }} / 代码生成 {{ stats.kinds.codegen }}</template></small></div>
          <div class="stat"><span>用户满意率</span><strong>{{ pct(stats.satisfactionRate) }}</strong><small>已评价 {{ stats.rated }} 轮</small></div>
          <div class="stat"><span>人工复核实现率</span><strong>{{ pct(stats.achievementRate) }}</strong><small>已复核 {{ stats.reviewed }} 轮</small></div>
          <div class="stat"><span>执行完成率</span><strong>{{ pct(stats.completionRate) }}</strong><small>超限 {{ stats.outcomes.truncated }} · 出错 {{ stats.outcomes.error }}</small></div>
          <div class="stat"><span>耗时</span><strong>{{ seconds(stats.durationMs.avg) }}</strong><small>P90 {{ seconds(stats.durationMs.p90) }}</small></div>
          <div class="stat"><span>Token</span><strong>{{ (stats.tokens.prompt + stats.tokens.completion).toLocaleString() }}</strong><small>{{ stats.tokens.llmCalls }} 次模型调用</small></div>
        </section>
        <div class="agent-grid">
          <section class="panel">
            <div class="panel-title"><h2>用户评价</h2></div>
            <div class="panel-body">
              <div v-for="option in RATING_OPTIONS" :key="option.value" class="bar-row"><span>{{ option.label }}</span><div class="bar"><i :style="{ width: `${(stats.ratings[option.value] / Math.max(1, stats.rated)) * 100}%` }" :class="`is-${option.value}`"></i></div><b>{{ stats.ratings[option.value] }}</b></div>
              <div class="bar-row"><span>未评价</span><div class="bar"><i :style="{ width: `${((stats.turns - stats.rated) / Math.max(1, stats.turns)) * 100}%` }"></i></div><b>{{ stats.turns - stats.rated }}</b></div>
              <div class="section-label">不满意原因</div>
              <div v-for="option in REASON_OPTIONS" :key="option.value" class="bar-row"><span>{{ option.label }}</span><div class="bar"><i class="is-unsatisfied" :style="{ width: `${(stats.reasons[option.value] / Math.max(1, ...Object.values(stats.reasons))) * 100}%` }"></i></div><b>{{ stats.reasons[option.value] }}</b></div>
            </div>
          </section>
          <section class="panel">
            <div class="panel-title"><h2>人工复核 / 执行结局</h2></div>
            <div class="panel-body">
              <div v-for="option in REVIEW_OPTIONS" :key="option.value" class="bar-row"><span>{{ option.label }}</span><div class="bar"><i :class="`is-${option.value}`" :style="{ width: `${(stats.reviews[option.value] / Math.max(1, stats.reviewed)) * 100}%` }"></i></div><b>{{ stats.reviews[option.value] }}</b></div>
              <div class="bar-row"><span>待复核</span><div class="bar"><i :style="{ width: `${((stats.turns - stats.reviewed) / Math.max(1, stats.turns)) * 100}%` }"></i></div><b>{{ stats.turns - stats.reviewed }}</b></div>
              <div class="section-label">执行结局</div>
              <div v-for="(label, key) in OUTCOME_TEXT" :key="key" class="bar-row"><span>{{ label }}</span><div class="bar"><i :class="key === 'completed' ? 'is-achieved' : 'is-failed'" :style="{ width: `${(stats.outcomes[key] / Math.max(1, stats.turns)) * 100}%` }"></i></div><b>{{ stats.outcomes[key] }}</b></div>
              <p class="small muted">大模型 {{ stats.modes.llm }} 轮 · 本地规则 {{ stats.modes.local }} 轮</p>
            </div>
          </section>
          <section class="panel">
            <div class="panel-title"><h2>工具调用（失败率高的优先改进）</h2></div>
            <div class="panel-body">
              <table class="agent-table"><thead><tr><th>工具</th><th>调用</th><th>失败</th><th>失败率</th></tr></thead>
                <tbody><tr v-for="tool in stats.tools" :key="tool.name"><td>{{ tool.name }}</td><td>{{ tool.calls }}</td><td>{{ tool.failures }}</td><td :class="{ 'is-bad': tool.failures / tool.calls > 0.2 }">{{ pct(tool.failures / tool.calls) }}</td></tr></tbody>
              </table>
              <p v-if="!stats.tools.length" class="small muted">暂无数据</p>
            </div>
          </section>
          <section class="panel">
            <div class="panel-title"><h2>每日趋势</h2></div>
            <div class="panel-body">
              <div v-for="day in stats.daily" :key="day.day" class="bar-row"><span class="mono">{{ day.day.slice(5) }}</span><div class="bar"><i :style="{ width: `${(day.turns / maxDaily) * 100}%` }"></i></div><b>{{ day.turns }}</b><small class="muted">满意 {{ day.satisfied }} · 不满意 {{ day.unsatisfied }} · 失败 {{ day.failed }}</small></div>
              <p v-if="!stats.daily.length" class="small muted">暂无数据</p>
            </div>
          </section>
        </div>
      </template>
    </main>

    <!-- ------------------------------------------------------------ 对话记录 -->
    <main v-if="view === 'turns'" class="agent-main agent-split">
      <section class="panel">
        <div class="panel-body">
          <div class="row wrap" style="gap:6px;margin-bottom:10px">
            <button v-for="item in PRESETS" :key="item.key" :class="{ active: preset === item.key }" :data-testid="`agent-preset-${item.key}`" @click="preset = item.key">{{ item.label }}</button>
          </div>
          <div class="row wrap" style="gap:8px;margin-bottom:10px">
            <input v-model="filters.q" placeholder="搜索问题 / 回复 / 备注" style="flex:1;min-width:160px" @keydown.enter="run(() => loadTurns(true))" />
            <select v-model="filters.tool" aria-label="工具"><option value="">全部工具</option><option v-for="name in toolNames" :key="name" :value="name">{{ name }}</option></select>
            <select v-model="filters.mode" aria-label="模式"><option value="">全部模式</option><option value="llm">大模型</option><option value="local">本地规则</option></select>
            <select v-model="filters.api" aria-label="SDK 接口" data-testid="agent-filter-api"><option value="">全部 SDK 接口</option><option v-if="filters.api && !calledApis.includes(filters.api)" :value="filters.api">{{ filters.api }}</option><option v-for="name in calledApis" :key="name" :value="name">{{ name }}</option></select>
            <button @click="run(() => loadTurns(true))">查询</button>
            <a :href="exportUrl" download>导出 JSONL</a>
          </div>
          <table class="agent-table is-clickable">
            <thead><tr><th>时间</th><th>类别</th><th>问题</th><th>结局</th><th>用户评价</th><th>复核</th><th>步骤</th><th>耗时</th></tr></thead>
            <tbody>
              <tr v-for="turn in turns" :key="turn.id" :class="{ selected: detail?.id === turn.id }" :data-testid="`agent-turn-${turn.id}`" @click="run(() => openTurn(turn.id))">
                <td class="mono small">{{ time(turn.at) }}</td>
                <td><span class="pill" :class="turn.kind === 'codegen' ? 'violet' : 'cyan'">{{ KIND_TEXT[turn.kind || 'scene'] }}</span></td>
                <td class="agent-question">{{ turn.question }}</td>
                <td><span class="pill" :class="turn.outcome === 'completed' ? 'green' : 'red'">{{ OUTCOME_TEXT[turn.outcome] }}</span></td>
                <td><span v-if="turn.rating" class="pill" :class="turn.rating === 'satisfied' ? 'green' : turn.rating === 'partial' ? 'amber' : 'red'">{{ RATING_TEXT[turn.rating] }}</span><span v-else class="muted small">—</span></td>
                <td><span v-if="turn.review" class="pill" :class="turn.review === 'achieved' ? 'green' : turn.review === 'partial' ? 'amber' : 'red'">{{ REVIEW_TEXT[turn.review] }}</span><span v-else class="muted small">待复核</span></td>
                <td>{{ turn.stepCount }}<span v-if="turn.failedSteps" class="is-bad"> / ✗{{ turn.failedSteps }}</span></td>
                <td>{{ seconds(turn.durationMs) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!turns.length" class="small muted">没有符合条件的记录</p>
          <div class="row spread" style="margin-top:10px">
            <span class="small muted">共 {{ page.total }} 条</span>
            <div class="row"><button :disabled="page.offset === 0" @click="page.offset = Math.max(0, page.offset - page.limit); run(() => loadTurns())">上一页</button><button :disabled="page.offset + page.limit >= page.total" @click="page.offset += page.limit; run(() => loadTurns())">下一页</button></div>
          </div>
        </div>
      </section>
      <section class="panel agent-detail">
        <div v-if="!detail" class="panel-body muted">选择左侧一条记录查看执行详情并复核</div>
        <div v-else class="panel-body" data-testid="agent-turn-detail">
          <div class="row spread"><h2>第 {{ detail.seq }} 轮 · {{ time(detail.at) }}</h2><a @click.prevent="run(() => openSession(detail!.sessionId)).then(() => { view = 'sessions'; })" href="#">查看整段会话 →</a></div>
          <p class="small muted">场景 {{ detail.sceneId }} · 交付码 {{ detail.deliveryCode }} · {{ detail.origin || '未知来源' }} · {{ detail.mode === 'llm' ? `大模型 ${detail.model}` : '本地规则' }}</p>
          <div class="section-label">用户问题</div><div class="agent-bubble is-user">{{ detail.question }}</div>
          <div class="section-label">助手回复</div><div class="agent-bubble">{{ detail.reply }}</div>
          <p v-if="detail.error" class="error">{{ detail.error }}</p>
          <div class="section-label">执行步骤（{{ detail.steps.length }}）· {{ OUTCOME_TEXT[detail.outcome] }} · {{ detail.rounds }} 轮 · {{ seconds(detail.durationMs) }}</div>
          <details v-for="(step, index) in detail.steps" :key="index" class="agent-step" :class="{ 'is-error': !step.ok }">
            <summary>{{ step.ok ? '✓' : '✗' }} {{ stepText(step) }} <small class="muted">{{ step.name }}{{ step.ms !== undefined ? ` · ${step.ms} ms` : '' }}</small></summary>
            <div class="small muted">参数（大模型给出）</div><pre>{{ json(step.args) }}</pre>
            <div class="small muted">结果（回传大模型）</div><pre>{{ json(step.result) }}</pre>
            <div class="small muted">实际调用的 SDK 公开接口（{{ step.sdkCalls?.length || 0 }}，按完成顺序）</div>
            <table v-if="step.sdkCalls?.length" class="agent-table sdk-calls" data-testid="agent-sdk-calls">
              <thead><tr><th>#</th><th>接口</th><th>入参</th><th>返回 / 错误</th><th>耗时</th></tr></thead>
              <tbody>
                <tr v-for="(call, i) in step.sdkCalls" :key="i" :class="{ 'is-error-row': !call.ok }">
                  <td>{{ i + 1 }}</td>
                  <td class="mono"><a href="#" @click.prevent="coverageFilter.q = call.api; view = 'executors'">{{ call.api }}</a></td>
                  <td><pre>{{ json(call.args) }}</pre></td>
                  <td><pre :class="{ 'is-bad': !call.ok }">{{ call.ok ? json(call.result) : call.error }}</pre></td>
                  <td>{{ call.ms }} ms</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="small muted">无（该步骤未调用 SDK，或记录来自 0.2.0 及更早版本）</p>
          </details>
          <div class="section-label">大模型调用（{{ detail.calls.length }}）· prompt {{ detail.promptTokens }} / completion {{ detail.completionTokens }} tokens · {{ seconds(detail.llmMs) }}</div>
          <table v-if="detail.calls.length" class="agent-table"><thead><tr><th>时间</th><th>耗时</th><th>状态</th><th>tokens</th><th>工具调用</th></tr></thead>
            <tbody><tr v-for="(call, index) in detail.calls" :key="index"><td class="mono small">{{ time(call.at) }}</td><td>{{ call.latencyMs }} ms</td><td :class="{ 'is-bad': call.status !== 'ok' }">{{ call.status }}{{ call.error ? `：${call.error}` : '' }}</td><td>{{ call.promptTokens }}/{{ call.completionTokens }}</td><td>{{ call.toolCalls }}</td></tr></tbody>
          </table>
          <div class="section-label">用户评价</div>
          <p v-if="detail.rating"><span class="pill" :class="detail.rating === 'satisfied' ? 'green' : detail.rating === 'partial' ? 'amber' : 'red'">{{ RATING_TEXT[detail.rating] }}</span>
            <span v-for="reason in detail.ratingReasons" :key="reason" class="pill">{{ REASON_TEXT[reason] || reason }}</span>
            <span class="small muted"> {{ time(detail.ratedAt) }}</span></p>
          <p v-else class="small muted">用户未评价</p>
          <p v-if="detail.ratingComment" class="agent-bubble">{{ detail.ratingComment }}</p>
          <div class="section-label">人工复核：AI 是否实现了用户意图</div>
          <textarea v-model="reviewNote" rows="2" placeholder="复核备注：问题原因、需要补的工具/提示词…" style="width:100%"></textarea>
          <div class="row wrap" style="gap:6px;margin-top:6px">
            <button v-for="option in REVIEW_OPTIONS" :key="option.value" :class="{ active: detail.review === option.value }" :data-testid="`agent-review-${option.value}`" :disabled="busy" @click="run(() => review(option.value))">{{ option.label }}</button>
            <button :disabled="busy || !detail.review" @click="run(() => review(null))">清除</button>
          </div>
          <p v-if="detail.review" class="small muted">{{ detail.reviewedBy }} · {{ time(detail.reviewedAt) }}</p>
        </div>
      </section>
    </main>

    <!-- ------------------------------------------------------------ 会话 -->
    <main v-if="view === 'sessions'" class="agent-main agent-split">
      <section class="panel">
        <div class="panel-body">
          <table class="agent-table is-clickable">
            <thead><tr><th>最近活动</th><th>首个问题</th><th>轮次</th><th>满意 / 不满意 / 失败</th><th>来源</th></tr></thead>
            <tbody>
              <tr v-for="session in sessions" :key="session.id" :class="{ selected: sessionDetail?.id === session.id }" @click="run(() => openSession(session.id))">
                <td class="mono small">{{ time(session.lastAt) }}</td>
                <td class="agent-question">{{ session.firstQuestion || '（无提问）' }}</td>
                <td>{{ session.turnCount }}</td>
                <td>{{ session.satisfied }} / <span :class="{ 'is-bad': session.unsatisfied }">{{ session.unsatisfied }}</span> / <span :class="{ 'is-bad': session.failed }">{{ session.failed }}</span></td>
                <td class="small">{{ session.deliveryCode }}<br><span class="muted">{{ session.origin || session.clientIp }}</span></td>
              </tr>
            </tbody>
          </table>
          <p class="small muted">共 {{ sessionTotal }} 个会话（最多显示 100 个）</p>
        </div>
      </section>
      <section class="panel agent-detail">
        <div v-if="!sessionDetail" class="panel-body muted">选择左侧会话回放完整对话</div>
        <div v-else class="panel-body">
          <h2>会话回放</h2>
          <p class="small muted">{{ time(sessionDetail.startedAt) }} 开始 · 场景 {{ sessionDetail.sceneId }}（{{ sessionDetail.sceneRevision || '—' }}）· SDK {{ sessionDetail.sdkVersion || '—' }} · {{ sessionDetail.client || '—' }}<br>{{ sessionDetail.origin }} · {{ sessionDetail.clientIp }}</p>
          <div v-for="turn in sessionDetail.turns" :key="turn.id" class="agent-replay">
            <div class="agent-bubble is-user">{{ turn.question }}</div>
            <div class="agent-bubble">{{ turn.reply }}</div>
            <div class="row wrap small" style="gap:6px">
              <span class="pill" :class="turn.outcome === 'completed' ? 'green' : 'red'">{{ OUTCOME_TEXT[turn.outcome] }}</span>
              <span v-if="turn.rating" class="pill" :class="turn.rating === 'satisfied' ? 'green' : turn.rating === 'partial' ? 'amber' : 'red'">用户：{{ RATING_TEXT[turn.rating] }}</span>
              <span v-if="turn.review" class="pill">复核：{{ REVIEW_TEXT[turn.review] }}</span>
              <span class="muted">{{ turn.stepCount }} 步 · {{ seconds(turn.durationMs) }}</span>
              <a href="#" @click.prevent="run(() => jumpToTurn(turn.id))">详情 / 复核 →</a>
            </div>
          </div>
        </div>
      </section>
    </main>

    <!-- ------------------------------------------------------------ 执行器覆盖看板 -->
    <main v-if="view === 'executors'" class="agent-main">
      <section class="stats-bar agent-stats">
        <div class="stat"><span>SDK 公开接口</span><strong>{{ coverage.surfaceCount }}</strong><small>TwinViewer 全部公开方法</small></div>
        <div class="stat"><span>已被执行器覆盖</span><strong data-testid="coverage-covered">{{ coverage.covered }}</strong><small>占全量 {{ pct(coverage.covered / coverage.surfaceCount) }}</small></div>
        <div class="stat"><span>有效覆盖率</span><strong data-testid="coverage-rate">{{ pct(coverage.covered / coverage.applicable) }}</strong><small>{{ coverage.covered }} / {{ coverage.applicable }}（排除不适用）</small></div>
        <div class="stat"><span>待接入</span><strong>{{ coverage.byStatus.planned || 0 }}</strong><small>适合 AI，尚未编写执行器</small></div>
        <div class="stat"><span>不适用</span><strong>{{ notApplicable }}</strong><small>交互 / 内部 / 已有等价</small></div>
        <div class="stat"><span>执行器</span><strong>{{ coverage.executors.length }}</strong><small>大模型可调用的工具</small></div>
      </section>
      <div class="agent-grid">
        <section class="panel">
          <div class="panel-title"><h2>按命名空间</h2></div>
          <div class="panel-body">
            <div v-for="ns in namespaces" :key="ns.name" class="bar-row ns-row" @click="coverageFilter.namespace = coverageFilter.namespace === ns.name ? '' : ns.name" :class="{ selected: coverageFilter.namespace === ns.name }">
              <span class="mono">{{ ns.name }}</span>
              <div class="bar stacked"><i class="is-achieved" :style="{ width: `${(ns.covered / ns.total) * 100}%` }"></i><i class="is-partial" :style="{ width: `${(ns.planned / ns.total) * 100}%` }"></i></div>
              <b>{{ ns.covered }}/{{ ns.total }}</b><small class="muted">待接入 {{ ns.planned }}</small>
            </div>
            <p class="small muted"><span class="legend is-achieved"></span>已覆盖　<span class="legend is-partial"></span>待接入　<span class="legend"></span>不适用 · 点击筛选</p>
          </div>
        </section>
        <section class="panel">
          <div class="panel-title"><h2>执行器 → SDK 接口（含委托的执行器）</h2></div>
          <div class="panel-body exec-list">
            <table class="agent-table"><thead><tr><th>执行器</th><th>使用的 SDK 接口</th><th>线上调用 / 失败</th></tr></thead>
              <tbody><tr v-for="executor in coverage.executors" :key="executor.tool">
                <td class="mono">{{ executor.tool }}<div v-if="executor.delegates.length" class="small muted">委托：{{ executor.delegates.join('、') }}</div></td>
                <td class="small">{{ executor.effectiveApis.join('、') || '（仅读取案例目录）' }}</td>
                <td>{{ runtimeByTool.get(executor.tool)?.calls || 0 }} / <span :class="{ 'is-bad': runtimeByTool.get(executor.tool)?.failures }">{{ runtimeByTool.get(executor.tool)?.failures || 0 }}</span></td>
              </tr></tbody>
            </table>
            <p class="small muted">案例目录（所有执行器共用）：{{ coverage.catalogApis.join('、') }}</p>
          </div>
        </section>
      </div>
      <section class="panel" style="margin-top:14px">
        <div class="panel-body">
          <div class="row wrap" style="gap:8px;margin-bottom:10px">
            <select v-model="coverageFilter.status" aria-label="状态" data-testid="coverage-status"><option value="">全部状态</option><option value="covered">已覆盖</option><option v-for="(value, key) in categories" :key="key" :value="key">{{ value.label }}</option></select>
            <select v-model="coverageFilter.namespace" aria-label="命名空间"><option value="">全部命名空间</option><option v-for="ns in namespaces" :key="ns.name" :value="ns.name">{{ ns.name }}</option></select>
            <input v-model="coverageFilter.q" placeholder="搜索接口 / 说明 / 执行器" style="flex:1;min-width:200px" />
            <span class="small muted">{{ filteredApis.length }} 个接口 · 数据来源 packages/agent/src/coverage.json（npm run sdk:surface 生成，测试保证与源码一致）</span>
          </div>
          <table class="agent-table" data-testid="coverage-table">
            <thead><tr><th>SDK 接口</th><th>状态</th><th>覆盖的执行器 / 未覆盖原因</th><th>线上调用</th><th>签名与说明</th></tr></thead>
            <tbody>
              <tr v-for="api in filteredApis" :key="api.api">
                <td class="mono">{{ api.api }}</td>
                <td><span class="pill" :class="STATUS_CLASS[api.status] || ''" :title="categories[api.status]?.description">{{ STATUS_TEXT[api.status] || api.status }}</span></td>
                <td class="small">{{ api.tools.length ? api.tools.join('、') : api.reason }}</td>
                <td><a v-if="runtimeByApi.get(api.api)" href="#" @click.prevent="showTurnsForApi(api.api)">{{ runtimeByApi.get(api.api)!.calls }} 次<span v-if="runtimeByApi.get(api.api)!.failures" class="is-bad"> / ✗{{ runtimeByApi.get(api.api)!.failures }}</span></a><span v-else class="muted small">—</span></td>
                <td class="small"><code class="sig">{{ api.signature }}</code><div v-if="api.doc" class="muted">{{ api.doc }}</div></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- ------------------------------------------------------------ 模型配置 -->
    <main v-if="view === 'config'" class="agent-main">
      <section class="panel agent-config">
        <div class="panel-body">
          <template v-if="!isAdmin"><p class="notice">模型配置仅 admin 角色可查看和修改。</p></template>
          <form v-else @submit.prevent="run(saveConfig)">
            <p class="small muted">支持任意 OpenAI 兼容接口（/chat/completions、/models）。Key 只保存在平台数据库，消费侧浏览器通过交付码令牌调用平台网关，不接触 Key。</p>
            <p v-if="config" class="small"><span class="pill" :class="config.ready ? 'green' : 'amber'">{{ config.ready ? '已就绪' : '未就绪' }}</span>
              <span v-if="config.updatedAt" class="muted"> 最近修改：{{ config.updatedBy }} · {{ time(config.updatedAt) }}</span></p>
            <label class="field">API 地址<input v-model.trim="form.baseUrl" data-testid="agent-config-baseurl" placeholder="https://api.deepseek.com/v1" autocomplete="off" /></label>
            <label class="field">API Key<input v-model.trim="form.apiKey" type="password" autocomplete="new-password" :placeholder="config?.hasKey ? `已保存 ${config.keyMasked}，留空保持不变` : '本地模型可留空'" /></label>
            <label v-if="config?.hasKey" class="field"><span><input v-model="form.clearKey" type="checkbox" /> 清除已保存的 Key</span></label>
            <label class="field">模型
              <div class="row">
                <select v-if="models.length" v-model="form.model" style="flex:1"><option v-for="name in models" :key="name" :value="name">{{ name }}</option></select>
                <input v-else v-model.trim="form.model" data-testid="agent-config-model" placeholder="先获取模型列表，或直接填写模型名" style="flex:1" />
                <button type="button" :disabled="busy || !form.baseUrl" @click="run(fetchModels)">获取模型</button>
              </div>
            </label>
            <label class="field">温度 {{ form.temperature }}<input v-model.number="form.temperature" type="range" min="0" max="1" step="0.05" /></label>
                        <label class="field">推理强度 reasoning_effort
                          <select v-model="form.reasoningEffort">
                            <option value="auto">自动（调用工具时发送 none，推荐）</option>
                            <option value="omit">不发送（供应商不支持该参数时选择）</option>
                            <option value="none">none</option>
                            <option value="minimal">minimal</option>
                            <option value="low">low</option>
                            <option value="medium">medium</option>
                            <option value="high">high</option>
                          </select>
                        </label>            <label class="field"><span><input v-model="form.enabled" type="checkbox" /> 启用大模型（关闭后消费侧降级为本地规则）</span></label>
            <div class="row"><button class="primary" type="submit" data-testid="agent-config-save" :disabled="busy || !form.model">保存</button></div>
          </form>
        </div>
      </section>
    </main>
  </div>
  </div>
</template>

<style scoped>
.agent-main { padding: 16px 0 24px; }
.agent-head { margin-bottom: 8px; }
.agent-admin :deep(.toolbar) { border: 1px solid var(--c-border); border-radius: var(--r-lg); }
.agent-admin :deep(.stats-bar) { padding: 0; }
.agent-admin :deep(.toast-row) { padding: 10px 0 0; }
.agent-tabs { display: flex; gap: 6px; border: 0; }
.agent-tabs button { flex: none; white-space: nowrap; padding: 6px 18px; }
.agent-stats { margin-bottom: 14px; grid-template-columns: repeat(6, minmax(0, 1fr)); }
.agent-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.agent-split { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(360px, 1fr); gap: 14px; align-items: start; }
.agent-detail { position: sticky; top: 10px; max-height: calc(100vh - 140px); overflow: auto; }
.agent-config { max-width: 720px; }
.agent-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.agent-table th, .agent-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); vertical-align: top; }
.agent-table th { font-weight: 600; opacity: 0.7; white-space: nowrap; }
.agent-table.is-clickable tbody tr { cursor: pointer; }
.agent-table.is-clickable tbody tr:hover, .agent-table tr.selected { background: rgba(236, 72, 153, 0.12); }
.agent-question { max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.is-bad { color: #fb7185; }
.bar-row { display: grid; grid-template-columns: 90px 1fr 44px auto; align-items: center; gap: 8px; margin: 6px 0; font-size: 13px; }
.bar { height: 8px; border-radius: 4px; background: rgba(255, 255, 255, 0.08); overflow: hidden; }
.bar i { display: block; height: 100%; background: #a855f7; }
.bar i.is-satisfied, .bar i.is-achieved { background: #34d399; }
.bar i.is-partial { background: #fbbf24; }
.bar i.is-unsatisfied, .bar i.is-failed { background: #f43f5e; }
.agent-bubble { padding: 8px 10px; border-radius: 6px; background: rgba(255, 255, 255, 0.06); white-space: pre-wrap; margin: 4px 0 8px; }
.agent-bubble.is-user { background: rgba(168, 85, 247, 0.18); }
.agent-step { margin: 4px 0; padding: 4px 8px; border-left: 3px solid #34d399; background: rgba(255, 255, 255, 0.03); }
.agent-step.is-error { border-left-color: #f43f5e; }
.agent-step summary { cursor: pointer; }
.agent-step pre { max-height: 220px; overflow: auto; font-size: 12px; margin: 2px 0 6px; white-space: pre-wrap; word-break: break-all; }
.agent-replay { padding: 8px 0; border-bottom: 1px dashed rgba(255, 255, 255, 0.1); }
.sdk-calls { margin: 4px 0 8px; }
.sdk-calls pre { max-height: 120px; margin: 0; }
.sdk-calls .is-error-row { background: rgba(255, 90, 90, 0.08); }
.bar.stacked { display: flex; }
.ns-row { cursor: pointer; border-radius: 4px; }
.ns-row:hover, .ns-row.selected { background: rgba(236, 72, 153, 0.12); }
.legend { display: inline-block; width: 10px; height: 10px; border-radius: 2px; background: rgba(255, 255, 255, 0.15); vertical-align: middle; }
.legend.is-achieved { background: #34d399; }
.legend.is-partial { background: #fbbf24; }
.exec-list { max-height: 520px; overflow: auto; }
.sig { display: block; white-space: pre-wrap; word-break: break-all; font-size: 11px; opacity: 0.85; }
</style>

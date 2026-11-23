<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import * as sdk from '@twin/sdk';
import { TwinError, type Bookmark, type CustomApiBinding, type Role, type SceneDocument, type SceneSummary, type TwinViewer, type ViewerEvents } from '@twin/sdk';
import ViewerPane from '../../shared/ViewerPane.vue';
import CodeEditor from './CodeEditor.vue';
import CodeAssist from './CodeAssist.vue';
import ApiDocDialog from './ApiDocDialog.vue';
import { detectApis, findDoc } from './examples/api-docs';
import { client, message, siteUrl } from '../../shared/ui';
import Icon from '../../shared/Icon.vue';
import { groups, findExample, type Example } from './examples/catalog';
import { ExampleRunner, format, rememberDefaultLimits, type LogEntry, type RunResult } from './runner';

defineProps<{ role: Role }>();

type CaseId = 'pump' | 'empty' | `scene:${string}`;
const EVENT_NAMES: Array<keyof ViewerEvents> = [
  'viewer.ready', 'viewer.error', 'viewer.contextLost', 'viewer.contextRestored', 'scene.loading', 'scene.progress', 'scene.loaded',
  'scene.unloaded', 'entity.click', 'entity.dblclick', 'entity.mouseenter', 'entity.mouseout', 'selection.changed', 'entity.transformed',
  'camera.changed', 'camera.transitionEnded', 'animation.started', 'animation.finished', 'animation.cancelled', 'measurement.changed',
  'picking.boxSelected',
];
const NOISY = new Set<string>(['camera.changed', 'entity.mouseenter', 'entity.mouseout', 'scene.progress']);

const params = new URLSearchParams(location.search);
const caseId = ref<CaseId>((params.get('case') as CaseId) || 'pump');
const scenes = ref<SceneSummary[]>([]);
const document = shallowRef<SceneDocument | null>(null);
const loadedCase = ref<CaseId | null>(null);
const caseBusy = ref(false);
const caseError = ref('');
const viewer = shallowRef<TwinViewer | null>(null);
const viewerReady = ref(false);
let baseline: SceneDocument | null = null;
let publishedApis: CustomApiBinding[] = [];
let publishedResolve: ((featureId: string, version: number) => sdk.CustomApiImplementation<never> | undefined) | undefined;
let initialPose: Bookmark | null = null;

const search = ref('');
const collapsed = ref(new Set<string>());
const current = ref<Example & { group?: string }>(findExample(params.get('api') || '') || groups.flatMap(group => group.examples).find(example => !example.needsDsl)!);
const code = ref(current.value.code);
const running = ref(false);
const lastRun = ref<RunResult | null>(null);
const cleaned = ref<string[]>([]);
const logs = ref<LogEntry[]>([]);
const events = ref<Array<{ id: number; time: string; name: string; text: string }>>([]);
const showNoisy = ref(false);
const pauseEvents = ref(false);
const tab = ref<'log' | 'events'>('log');
const overlay = ref<HTMLElement>();
const copied = ref(false);
const docOpen = ref(false);
const level = ref<'all' | 'info' | 'result' | 'warn' | 'error'>('all');
const LEVELS = [['all', 'All'], ['info', 'Log'], ['result', 'Result'], ['warn', 'Warn'], ['error', 'Error']] as const;
const visibleLogs = computed(() => level.value === 'all' ? logs.value : logs.value.filter(entry => entry.level === level.value));

const LAYOUT_KEY = 'twin-debug-layout';
const layout = ref({ left: 280, right: 520, editor: 58, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}') as object });
const body = ref<HTMLElement>();
const side = ref<HTMLElement>();
const dragging = ref(false);
function startDrag(kind: 'left' | 'right' | 'editor', event: PointerEvent) {
  event.preventDefault();
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  dragging.value = true;
  const move = (e: PointerEvent) => {
    const rect = body.value!.getBoundingClientRect();
    if (kind === 'left') layout.value.left = Math.min(Math.max(e.clientX - rect.left, 180), rect.width * 0.4);
    else if (kind === 'right') layout.value.right = Math.min(Math.max(rect.right - e.clientX, 320), rect.width * 0.65);
    else {
      const box = side.value!.getBoundingClientRect();
      layout.value.editor = Math.min(Math.max((e.clientY - box.top) / box.height * 100, 15), 85);
    }
  };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    dragging.value = false;
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout.value));
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
}
function resetLayout() { layout.value = { left: 280, right: 520, editor: 58 }; localStorage.removeItem(LAYOUT_KEY); }
let eventSeq = 1;
let offEvents: Array<() => void> = [];

const runner = new ExampleRunner(entry => {
  logs.value.push(entry);
  if (logs.value.length > 400) logs.value.splice(0, logs.value.length - 400);
}, () => overlay.value!);

const filtered = computed(() => {
  const query = search.value.trim().toLowerCase();
  return groups.map(group => ({
    ...group,
    examples: group.examples.filter(example => !query || [example.id, example.title, example.api, group.title].some(text => text.toLowerCase().includes(query))),
  })).filter(group => group.examples.length);
});
const dirty = computed(() => code.value !== current.value.code);
const hasSemantics = ref(false);
const assistScene = computed(() => loadedCase.value === 'empty' ? 'debug-empty' : loadedCase.value?.startsWith('scene:') ? loadedCase.value.slice(6) : 'line-a');
const caseLabel = computed(() => caseId.value === 'pump' ? '泵站产线' : caseId.value === 'empty' ? '空场景' : `已发布：${caseId.value.slice(6)}`);
const caseWarning = computed(() => current.value.needsPump && loadedCase.value !== 'pump' ? '该示例依赖泵站产线案例中的设备 device-0001…0004'
  : current.value.needsDsl && !hasSemantics.value ? '该示例需要 DSL 场景包导入的案例：在案例中心导入并发布后，于上方选择该案例' : '');

async function buildDocument(id: CaseId): Promise<SceneDocument> {
  if (id === 'pump' || id === 'empty') {
    const release = await client.release('line-a');
    if (id === 'pump') return release.document;
    return { ...release.document, sceneId: 'debug-empty', name: '空场景（联调）', entities: [] };
  }
  return (await client.release(id.slice(6))).document;
}
async function loadCase() {
  caseBusy.value = true;
  caseError.value = '';
  try {
    await runner.cleanup(viewer.value, null);
    viewerReady.value = false;
    baseline = null;
    document.value = await buildDocument(caseId.value);
    loadedCase.value = caseId.value;
    const url = new URL(location.href);
    url.searchParams.set('case', caseId.value);
    history.replaceState(null, '', url);
  } catch (cause) {
    caseError.value = message(cause);
    caseBusy.value = false;
  }
}
function created(instance: TwinViewer) {
  viewer.value = instance;
  rememberDefaultLimits(instance);
  for (const off of offEvents) off();
  offEvents = EVENT_NAMES.map(name => instance.events.on(name, (payload: unknown) => {
    if (pauseEvents.value || (NOISY.has(name) && !showNoisy.value)) return;
    console.log(`%c[twin-sdk:event] ${name}`, 'color:#9cc0ff;font-weight:600', payload);
    events.value.unshift({ id: eventSeq++, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), name, text: format(payload) });
    if (events.value.length > 300) events.value.length = 300;
  }));
}
function loaded(instance: TwinViewer) {
  baseline = instance.scene.getDocument();
  hasSemantics.value = Boolean(baseline.semantics);
  publishedApis = [];
  const source = loadedCase.value === 'pump' ? 'line-a' : loadedCase.value?.startsWith('scene:') ? loadedCase.value.slice(6) : null;
  if (source) {
    client.customApis(source, 'published').then(result => {
      publishedApis = result.bindings;
      if (publishedApis.length) runner.log('info', `customApi（发布版本冻结）：${publishedApis.map(item => `${item.name}@v${item.version}`).join(', ')}`);
      return sdk.customApiResolver(instance, result.definitions, (hash, signal) => client.object(hash, signal)).then(loaded => {
        publishedResolve = loaded.resolve;
        for (const error of loaded.errors) runner.log('error', error);
      });
    }).catch(() => {});
  }
  if (hasSemantics.value && !params.get('api') && !dirty.value && !current.value.needsDsl) {
    const first = findExample('dsl.entities');
    if (first) { current.value = first; code.value = first.code; }
  }
  const bookmark = baseline.bookmarks[0];
  if (bookmark) instance.camera.setPose(bookmark);
  else if (baseline.entities.length) void instance.camera.focus(undefined, 0);
  initialPose = instance.camera.getPose();
  viewerReady.value = true;
  caseBusy.value = false;
  runner.log('info', `案例已加载：${caseLabel.value}（${baseline.sceneId}@${baseline.sceneRevision}，${baseline.entities.length} 个实体${baseline.semantics ? `，DSL ${baseline.semantics.contract} · ${baseline.semantics.entities.length} 个业务实体` : ''}）`);
}
function viewerError(cause: unknown) {
  caseError.value = message(cause);
  caseBusy.value = false;
}
async function resetCase() {
  if (!viewer.value || !baseline) return;
  caseBusy.value = true;
  try {
    cleaned.value = await runner.cleanup(viewer.value, baseline);
    if (initialPose) viewer.value.camera.setPose(initialPose);
    runner.log('info', '案例已重置', cleaned.value.length ? `清理：${cleaned.value.join(', ')}` : '');
  } catch (cause) { runner.log('error', cause); }
  finally { caseBusy.value = false; }
}

function select(example: Example) {
  if (dirty.value && !confirm('当前代码已修改，切换示例会丢弃修改。继续吗？')) return;
  current.value = example;
  code.value = example.code;
  const url = new URL(location.href);
  url.searchParams.set('api', example.id);
  history.replaceState(null, '', url);
}
function toggleGroup(id: string) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  collapsed.value = next;
}
async function run(): Promise<RunResult | null> {
  if (!viewer.value || !viewerReady.value) { runner.log('warn', '请先加载案例'); return null; }
  running.value = true;
  try {
    cleaned.value = await runner.cleanup(viewer.value, baseline);
    if (caseWarning.value) runner.log('warn', caseWarning.value);
    runner.log('info', `▶ ${current.value.title}  (${current.value.api})`);
    const result = await runner.run(code.value, viewer.value, client, { caseId: loadedCase.value, sceneId: baseline?.sceneId },
      (target, log) => sdk.createCustomApi(target, publishedApis, { log, resolve: publishedResolve }));
    lastRun.value = result;
    return result;
  } finally { running.value = false; }
}
function resetCode() { code.value = current.value.code; }
async function copy() {
  // navigator.clipboard is undefined on plain-http LAN pages (non-secure context)
  try { await navigator.clipboard.writeText(code.value); }
  catch { runner.log('warn', '浏览器不允许写剪贴板（非 https / localhost 页面），请手动选中复制'); return; }
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 1200);
}

onMounted(async () => {
  try {
    scenes.value = (await client.listScenes()).filter(scene => scene.publishedRevision);
  } catch (cause) { caseError.value = message(cause); }
  await loadCase();
  if (import.meta.env.VITE_TEST_HOOKS === '1') {
    window.__twinDebug = {
      getViewer: () => viewer.value,
      isReady: () => viewerReady.value && !caseBusy.value,
      examples: () => groups.flatMap(group => group.examples.map(example => ({ id: example.id, expectError: Boolean(example.expectError), needsPump: Boolean(example.needsPump), needsDsl: Boolean(example.needsDsl) }))),
      runExample: async (id: string) => {
        const example = findExample(id);
        if (!example) throw new Error(`Unknown example ${id}`);
        current.value = example;
        code.value = example.code;
        const result = await run();
        const error = result?.error;
        return { ok: Boolean(result?.ok), code: error instanceof TwinError ? error.code : error ? error.message : null, durationMs: result?.durationMs || 0 };
      },
      reset: resetCase,
      cleanup: async () => { cleaned.value = await runner.cleanup(viewer.value, baseline); return cleaned.value; },
      /** Public viewer methods without an API doc entry (must stay empty). */
      undocumented: () => {
        const instance = viewer.value!;
        const missing: string[] = [];
        for (const name of ['getState', 'getCapabilities', 'whenFrameRendered', 'dispose']) if (!findDoc(name)) missing.push(name);
        const walk = (prefix: string, value: Record<string, unknown>) => {
          for (const [key, member] of Object.entries(value)) {
            const path = `${prefix}.${key}`;
            if (typeof member === 'function') { if (!findDoc(path)) missing.push(path); }
            else if (member && typeof member === 'object' && path === 'scene.covering') walk(path, member as Record<string, unknown>);
          }
        };
        for (const ns of ['scene', 'hierarchy', 'selection', 'outline', 'camera', 'animations', 'clipping', 'coordinates', 'picking', 'tools', 'measurements', 'annotations', 'authoring', 'viewport', 'diagnostics', 'environment', 'motion']) {
          walk(ns, (instance as unknown as Record<string, Record<string, unknown>>)[ns]);
        }
        return missing;
      },
      /** Examples whose code references no documented API. */
      examplesWithoutDocs: () => groups.flatMap(group => group.examples).filter(example => !detectApis(example.code).length).map(example => example.id),
    };
  }
});
onBeforeUnmount(() => {
  for (const off of offEvents) off();
  runner.dispose();
});
</script>

<template>
  <div class="debug-shell" :class="{ dragging }">
    <header class="debug-top">
      <a class="back" :href="siteUrl('editor', '/#/cases')" title="返回案例中心" aria-label="返回案例中心"><Icon name="chevronLeft" :size="18" /></a>
      <div class="title-block"><span class="eyebrow">Step 5 · API 联调</span><strong>案例联调台</strong></div>
      <div class="case-bar">
        <label for="case-select" class="sr-only">场景案例</label>
        <div class="select-wrap"><Icon name="cases" :size="14" />
          <select id="case-select" v-model="caseId" data-testid="case-select" :disabled="caseBusy">
            <option value="pump">泵站产线（line-a）</option>
            <option value="empty">空场景</option>
            <option v-for="scene in scenes" :key="scene.sceneId" :value="`scene:${scene.sceneId}`">{{ scene.contract ? '[DSL] ' : '' }}{{ scene.name }}（{{ scene.sceneId }}）</option>
          </select>
        </div>
        <button class="primary" data-testid="load-case" :disabled="caseBusy" @click="loadCase"><Icon name="play" :size="13" />加载案例</button>
        <button data-testid="reset-case" :disabled="caseBusy || !viewerReady" @click="resetCase"><Icon name="refresh" :size="13" />重置</button>
        <span class="status" :class="{ ok: viewerReady && !caseBusy }" data-testid="case-status">
          <span class="status-dot"></span>{{ caseBusy ? '加载中…' : viewerReady ? `已加载：${caseLabel}` : '未加载' }}
        </span>
        <span v-if="hasSemantics && viewerReady" class="pill violet"><Icon name="fileCode" :size="11" />DSL 案例</span>
      </div>
      <a v-if="caseId.startsWith('scene:')" :href="siteUrl('editor', `/#/cases/${encodeURIComponent(caseId.slice(6))}`)" class="edit-link"><Icon name="edit" :size="13" />回到编辑</a>
      <button class="ghost sm" title="恢复默认窗格尺寸" @click="resetLayout"><Icon name="grid" :size="13" />重置布局</button>
    </header>

    <div ref="body" class="debug-body">
      <aside class="catalog" :style="{ width: `${layout.left}px` }">
        <input v-model="search" class="search" placeholder="搜索 API / 示例" aria-label="搜索 API" data-testid="api-search" />
        <nav class="tree">
          <section v-for="group in filtered" :key="group.id">
            <button class="group" @click="toggleGroup(group.id)">
              <span>{{ collapsed.has(group.id) && !search ? '▸' : '▾' }}</span>{{ group.title }}<em>{{ group.examples.length }}</em>
            </button>
            <ul v-show="!collapsed.has(group.id) || search">
              <li v-for="example in group.examples" :key="example.id">
                <button :class="{ active: example.id === current.id }" :data-testid="`example-${example.id}`" :title="example.api" @click="select(example)">
                  {{ example.title }}
                  <span v-if="example.expectError" class="tag error">错误</span>
                  <span v-else-if="example.needsDsl" class="tag dsl">DSL</span>
                  <span v-else-if="example.needsPump" class="tag">泵站</span>
                </button>
              </li>
            </ul>
          </section>
        </nav>
      </aside>
      <div class="splitter v" data-testid="split-left" @pointerdown="startDrag('left', $event)"></div>

      <section class="stage">
        <ViewerPane :document="document" @created="created" @loaded="loaded" @error="viewerError">
          <div ref="overlay" class="overlay" data-testid="overlay"></div>
        </ViewerPane>
        <div v-if="caseError" class="case-error" role="alert">{{ caseError }}</div>
      </section>
      <div class="splitter v" data-testid="split-right" @pointerdown="startDrag('right', $event)"></div>

      <aside ref="side" class="side" :style="{ width: `${layout.right}px` }">
        <section class="editor" :style="{ height: `${layout.editor}%` }">
          <div class="panel-title">
            <strong>脚本编辑</strong>
            <span class="spacer"></span>
            <button class="primary" data-testid="run" :disabled="!viewerReady || caseBusy" @click="run">{{ running ? '重新运行' : '运行' }}</button>
            <button :disabled="!dirty" @click="resetCode">重置代码</button>
            <button class="doc" data-testid="api-doc" title="查看当前示例用到的接口：参数、取值、返回值、退出 / 恢复方式" @click="docOpen = true">API 说明</button>
            <button @click="copy">{{ copied ? '已复制' : '复制' }}</button>
          </div>
          <div class="editor-head">
            <h2>{{ current.title }}<span v-if="dirty" class="dirty">已修改</span></h2>
            <code class="api">{{ current.api }}</code>
            <p class="desc">{{ current.description }}</p>
            <p v-if="caseWarning" class="warn">{{ caseWarning }}</p>
          </div>
          <CodeAssist v-model="code" :viewer="viewer" :scene-id="assistScene" :last-run="lastRun" @run="run" />
          <div class="code"><CodeEditor v-model="code" @run="run" /></div>
          <p class="hint">Ctrl+Enter 运行 · 可用：<code>viewer</code> <code>platform</code> <code>log()</code> <code>sleep(ms)</code> <code>signal</code> <code>overlay</code> <code>ctx</code> <code>sdk</code> · 输出同步打印到 F12 控制台</p>
        </section>
        <div class="splitter h" data-testid="split-editor" @pointerdown="startDrag('editor', $event)"></div>

        <section class="output">
          <div class="panel-title">
            <button :class="{ on: tab === 'log' }" @click="tab = 'log'">回调日志 <em>{{ logs.length }}</em></button>
            <button :class="{ on: tab === 'events' }" data-testid="events-tab" @click="tab = 'events'">SDK 事件 <em>{{ events.length }}</em></button>
            <span class="spacer"></span>
            <template v-if="tab === 'events'">
              <label><input v-model="showNoisy" type="checkbox" /> 高频</label>
              <label><input v-model="pauseEvents" type="checkbox" /> 暂停</label>
              <button @click="events = []">清空</button>
            </template>
            <button v-else @click="logs = []">清空</button>
          </div>
          <div class="run-meta" data-testid="run-meta" v-if="lastRun">
            <span :class="lastRun.ok ? 'ok' : 'bad'">{{ lastRun.ok ? '成功' : '失败' }}</span>
            <span>耗时 {{ lastRun.durationMs.toFixed(1) }} ms</span>
            <span v-if="lastRun.requestId" :title="lastRun.requestId">请求 {{ lastRun.requestId.slice(0, 8) }}</span>
            <span :title="lastRun.runId">运行 {{ lastRun.runId.slice(0, 8) }}</span>
          </div>
          <div v-if="tab === 'log'" class="levels">
            <button v-for="[value, label] in LEVELS" :key="value" :class="{ on: level === value }" @click="level = value">{{ label }}</button>
          </div>
          <div v-if="tab === 'log'" class="log" data-testid="log">
            <div v-if="cleaned.length" class="entry muted">已清理：{{ cleaned.join(', ') }}</div>
            <div v-for="entry in visibleLogs" :key="entry.id" class="entry" :class="entry.level">
              <time>{{ entry.time }}</time><pre>{{ entry.text }}</pre>
              <img v-if="entry.image" :src="entry.image" alt="截图预览" />
            </div>
            <div v-if="!visibleLogs.length" class="empty">Empty</div>
          </div>
          <div v-else class="log" data-testid="events">
            <div v-for="entry in events" :key="entry.id" class="entry event">
              <time>{{ entry.time }}</time><b>{{ entry.name }}</b><pre>{{ entry.text }}</pre>
            </div>
            <div v-if="!events.length" class="empty">Empty</div>
          </div>
        </section>
      </aside>
    </div>
    <ApiDocDialog :open="docOpen" :code="code" :title="current.title" @close="docOpen = false" />
  </div>
</template>

<style scoped>
.debug-shell { height: 100vh; display: flex; flex-direction: column; padding-top: var(--s-3); overflow: hidden; }
.back { flex-shrink: 0; display: grid; place-items: center; width: 34px; height: 34px; border-radius: var(--r-md); color: var(--c-fg-3); border: 1px solid var(--c-border); }
.back:hover { color: var(--c-fg); background: var(--c-surface-2); }
.debug-shell.dragging { user-select: none; cursor: col-resize; }
.debug-top { flex-shrink: 0; display: flex; align-items: center; gap: var(--s-4); width: var(--content-w); margin: 0 auto var(--s-3); padding: var(--s-2) var(--s-3) var(--s-2) var(--s-4); border: 1px solid var(--c-border); border-radius: var(--r-xl); background: rgba(17, 24, 39, .85); }
.title-block { display: flex; flex-direction: column; line-height: 1.25; min-width: 120px; }
.title-block .eyebrow { font-size: 10px; color: #f9a8d4; }
.title-block strong { color: var(--c-fg); font-size: var(--fs-lg); font-weight: 600; }
.case-bar { display: flex; align-items: center; gap: var(--s-2); flex: 1; min-width: 0; }
.select-wrap { position: relative; display: flex; align-items: center; }
.select-wrap svg { position: absolute; left: 10px; color: var(--c-fg-4); pointer-events: none; }
.select-wrap select { min-width: 300px; padding-left: 32px; }
.status { display: inline-flex; align-items: center; gap: 6px; color: var(--c-fg-4); font-size: var(--fs-xs); white-space: nowrap; }
.status.ok { color: #6ee7b7; }
.edit-link { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 var(--s-3); border-radius: var(--r-md); color: var(--c-fg-3); font-size: var(--fs-xs); font-weight: 500; }
.edit-link:hover { background: rgba(148, 163, 184, .08); color: var(--c-fg); }
.debug-body { flex: 1; display: flex; min-height: 0; width: var(--content-w); margin: 0 auto var(--s-4); border: 1px solid var(--c-border); border-radius: var(--r-xl); overflow: hidden; background: var(--c-surface); }
.splitter { flex-shrink: 0; background: var(--c-border); transition: background var(--t-fast) var(--ease); touch-action: none; }
.splitter:hover, .dragging .splitter:active { background: var(--c-accent); }
.splitter.v { width: 3px; cursor: col-resize; }
.splitter.h { height: 3px; cursor: row-resize; }
.catalog { flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; background: rgba(15, 23, 42, .6); }
.search { margin: var(--s-3); }
.tree { overflow: auto; padding: 0 var(--s-2) var(--s-4); scrollbar-width: thin; scrollbar-color: #334155 transparent; }
.tree ul { list-style: none; margin: 0 0 var(--s-1); padding: 0; }
.group { width: 100%; justify-content: flex-start; height: 32px; padding: 0 var(--s-2); border: 0; background: none; color: var(--c-fg-2); font-weight: 600; font-size: var(--fs-sm); gap: 6px; }
.group:hover:not(:disabled) { background: rgba(148, 163, 184, .06); }
.group em { margin-left: auto; font-style: normal; color: var(--c-fg-4); font: 600 10px var(--font-mono); }
.tree li button { width: 100%; justify-content: flex-start; height: 30px; padding: 0 var(--s-2) 0 26px; border: 0; background: none; color: var(--c-fg-3); font-size: var(--fs-sm); font-weight: 400; gap: 6px; border-radius: var(--r-sm); }
.tree li button:hover:not(:disabled) { background: rgba(148, 163, 184, .07); color: var(--c-fg); }
.tree li button.active { background: var(--c-accent-soft); color: #fbcfe8; box-shadow: inset 2px 0 0 var(--c-accent); }
.tag { margin-left: auto; height: 18px; display: inline-flex; align-items: center; padding: 0 6px; border-radius: 5px; background: rgba(34, 211, 238, .12); color: #67e8f9; font-size: 10px; font-weight: 600; }
.tag.error { background: var(--c-danger-soft); color: #fda4af; }
.tag.dsl { background: var(--c-violet-soft); color: #c4b5fd; }
.stage { flex: 1; position: relative; min-width: 200px; background: radial-gradient(ellipse at 50% 30%, #17213a, #0b1020 70%); }
.stage :deep(.viewer-pane) { position: absolute; inset: 0; }
.dragging .stage { pointer-events: none; }
.overlay { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.case-error { position: absolute; left: var(--s-3); right: var(--s-3); bottom: var(--s-3); padding: var(--s-2) var(--s-3); border: 1px solid rgba(244, 63, 94, .4); border-radius: var(--r-md); background: rgba(76, 5, 25, .85); color: #fecdd3; font-size: var(--fs-sm); }
.side { flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; background: rgba(15, 23, 42, .6); }
.editor { display: flex; flex-direction: column; min-height: 0; }
.panel-title { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 var(--s-3); border-bottom: 1px solid var(--c-border); font-size: var(--fs-sm); }
.panel-title > strong { color: var(--c-fg); font-weight: 600; }
.panel-title button { height: 28px; padding: 0 var(--s-2); font-size: var(--fs-xs); }
.panel-title em { font-style: normal; color: var(--c-fg-4); margin-left: 4px; font: 600 10px var(--font-mono); }
.panel-title button.on { background: var(--c-accent-soft); border-color: rgba(236, 72, 153, .45); color: #fbcfe8; }
.panel-title label { display: flex; gap: 4px; align-items: center; color: var(--c-fg-4); font-size: var(--fs-xs); }
button.doc { background: rgba(34, 211, 238, .1); border-color: rgba(34, 211, 238, .35); color: #a5f3fc; }
.editor-head { padding: var(--s-3) var(--s-4) var(--s-2); }
.editor-head h2 { margin: 0 0 4px; font-size: var(--fs-lg); }
.dirty { margin-left: var(--s-2); font-size: 11px; color: var(--c-warning); font-weight: 500; }
.api { font-size: var(--fs-xs); color: #f9a8d4; }
.desc { margin: 6px 0 0; font-size: var(--fs-sm); color: var(--c-fg-3); line-height: 1.6; }
.warn { margin: 6px 0 0; padding: 6px var(--s-2); border-radius: var(--r-sm); background: var(--c-warning-soft); color: #fde68a; font-size: var(--fs-xs); }
.code { flex: 1; min-height: 0; margin: 0 var(--s-3); border-radius: var(--r-md); overflow: hidden; border: 1px solid var(--c-border-strong); }
.hint { margin: 0; padding: var(--s-2) var(--s-4); font-size: 11px; color: var(--c-fg-4); }
.hint code { color: #c4b5fd; }
.output { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.run-meta { display: flex; gap: var(--s-3); padding: 6px var(--s-4); font-size: var(--fs-xs); color: var(--c-fg-4); }
.run-meta .ok { color: #6ee7b7; font-weight: 600; }
.run-meta .bad { color: #fda4af; font-weight: 600; }
.levels { display: flex; border-bottom: 1px solid var(--c-border); }
.levels button { flex: 1; height: 32px; border: 0; border-radius: 0; background: none; border-bottom: 2px solid transparent; color: var(--c-fg-4); font-size: var(--fs-xs); }
.levels button.on { color: var(--c-fg); border-bottom-color: var(--c-accent); }
.spacer { flex: 1; }
.log { flex: 1; overflow: auto; padding: var(--s-2) var(--s-3); font-family: var(--font-mono); font-size: var(--fs-xs); scrollbar-width: thin; scrollbar-color: #334155 transparent; }
.empty { color: var(--c-fg-4); text-align: center; margin-top: 30px; font-family: var(--font-sans); }
.entry { display: grid; grid-template-columns: 64px 1fr; gap: var(--s-2); padding: 4px 0; border-bottom: 1px dashed rgba(51, 65, 85, .6); }
.entry time { color: var(--c-fg-4); }
.entry pre { margin: 0; white-space: pre-wrap; word-break: break-all; color: var(--c-fg-2); }
.entry img { grid-column: 2; max-width: 100%; border: 1px solid var(--c-border); border-radius: var(--r-sm); }
.entry.result pre { color: #6ee7b7; }
.entry.warn pre { color: #fcd34d; }
.entry.error pre { color: #fda4af; }
.entry.muted { display: block; color: var(--c-fg-4); }
.entry.event b { color: #c4b5fd; font-weight: 500; }
.entry.event pre { grid-column: 2; }
</style>
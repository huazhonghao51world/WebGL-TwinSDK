<script setup lang="ts">
/**
 * API workbench bound to an existing viewer (no viewer of its own): example catalog, script editor,
 * logs and SDK events. Renders two panels (catalog + main) so a host grid can place them around its canvas.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import * as sdk from '@twin/sdk';
import { TwinError, type CaseCustomApis, type CustomApiBinding, type CustomApiDefinition, type SceneDocument, type TwinViewer, type ViewerEvents } from '@twin/sdk';
import CodeEditor from './CodeEditor.vue';
import CodeAssist from './CodeAssist.vue';
import ApiDocDialog from './ApiDocDialog.vue';
import ReuseFeatureDialog from './custom/ReuseFeatureDialog.vue';
import Icon from '../../shared/Icon.vue';
import { client, copyText, message } from '../../shared/ui';
import { groups, findExample, type Example } from './examples/catalog';
import { ExampleRunner, format, rememberDefaultLimits, type LogEntry, type RunResult } from './runner';

const props = defineProps<{ viewer: TwinViewer | null; ready: boolean; baseline: SceneDocument | null; sceneId: string; overlay: () => HTMLElement | null }>();
const emit = defineEmits<{ customApis: [bindings: CustomApiBinding[]] }>();
const EVENT_NAMES: Array<keyof ViewerEvents> = [
  'scene.loaded', 'entity.click', 'entity.dblclick', 'selection.changed', 'camera.transitionEnded', 'camera.modeChanged',
  'animation.started', 'animation.finished', 'measurement.changed', 'picking.boxSelected', 'tools.pointPicked', 'motion.ended', 'viewer.error',
];
const hasSemantics = computed(() => Boolean(props.baseline?.semantics));
const search = ref('');
const collapsed = ref(new Set<string>());
const firstExample = () => (hasSemantics.value ? findExample('dsl.entities') : null) || groups.flatMap(group => group.examples).find(example => !example.needsDsl)!;
const current = ref<Example>(firstExample());
const code = ref(current.value.code);
const running = ref(false);
const lastRun = ref<RunResult | null>(null);
const cleaned = ref<string[]>([]);
const logs = ref<LogEntry[]>([]);
const events = ref<Array<{ id: number; time: string; name: string; text: string }>>([]);
const tab = ref<'log' | 'events'>('log');
const docOpen = ref(false);
const copied = ref(false);
let eventSeq = 1;
let offEvents: Array<() => void> = [];
const fallbackOverlay = document.createElement('div');
const runner = new ExampleRunner(entry => {
  logs.value.push(entry);
  if (logs.value.length > 400) logs.value.splice(0, logs.value.length - 400);
}, () => props.overlay() || fallbackOverlay);

const filtered = computed(() => {
  const query = search.value.trim().toLowerCase();
  return groups.map(group => ({
    ...group,
    examples: group.examples.filter(example => !query || [example.id, example.title, example.api, group.title].some(text => text.toLowerCase().includes(query))),
  })).filter(group => group.examples.length);
});
/* ---------------- customApi: functions implemented in @twin/custom-sdk, bound to this case ---------------- */
const caseApis = shallowRef<CaseCustomApis | null>(null);
const latestVersions = ref(new Map<string, number>());
const apiError = ref('');
const fnMode = ref(false);
const fnBound = shallowRef<CustomApiDefinition | null>(null);
const fnBase = ref('');
const reuseOpen = ref(false);
const uploading = ref(false);
const packageInput = ref<HTMLInputElement | null>(null);
let resolve: ((featureId: string, version: number) => sdk.CustomApiImplementation<never> | undefined) | undefined;
const packageErrors = ref<string[]>([]);
const resolverVersion = ref(0);
/** Loads package-shipped implementations (dynamic import) for the bound definitions. */
async function refreshResolver() {
  const viewer = props.viewer;
  if (!viewer) return;
  const result = await sdk.customApiResolver(viewer, definitions.value, (hash, signal) => client.object(hash, signal));
  resolve = result.resolve;
  packageErrors.value = result.errors;
  for (const error of result.errors) runner.log('error', error);
  resolverVersion.value++;
}
async function uploadPackage(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []).map(file => ({ path: file.webkitRelativePath || file.name, file }));
  input.value = '';
  if (!files.length) return;
  uploading.value = true;
  try {
    const found = await sdk.readCustomApiPackage(files);
    if (!found) throw new Error('所选目录中没有 customApi 包（需要 schema 为 twin-custom-api-package/1 的 manifest.json 及其入口文件）');
    const installed = await sdk.installCustomApiPackage(client, props.sceneId, found);
    for (const warning of installed.package.warnings) runner.log('warn', `${installed.package.packageId}: ${warning}`);
    await loadCustomApis();
    runner.log('result', `已上传 ${installed.package.packageId}@${installed.package.version}（${installed.package.manifest.functions.length} 个函数）并绑定到本案例草稿；重新发布后交付侧生效`);
    const first = definitions.value.find(item => item.name === installed.package.manifest.functions[0].name);
    if (first) { fnBase.value = code.value; openFunction(first); }
  } catch (cause) { runner.log('error', message(cause)); }
  finally { uploading.value = false; }
}
const bindings = computed(() => caseApis.value?.bindings || []);
const definitions = computed(() => caseApis.value?.definitions || []);
async function loadCustomApis() {
  try {
    const [apis, library] = await Promise.all([client.customApis(props.sceneId), client.listFeatures()]);
    caseApis.value = apis;
    latestVersions.value = new Map(library.map(entry => [entry.latest.featureId, entry.latest.version]));
    apiError.value = '';
    emit('customApis', apis.bindings);
    await refreshResolver();
  } catch (cause) { apiError.value = message(cause); }
}
watch(() => props.viewer, viewer => { if (viewer && caseApis.value) void refreshResolver(); });
onMounted(loadCustomApis);
function confirmLeave(): boolean { return !dirty.value || confirm('当前代码已修改，切换会丢弃修改。继续吗？'); }
/** Trial-call script generated from the declared parameters; users edit the arguments and run. */
function callSnippet(definition: CustomApiDefinition): string {
  const args = definition.params.map(param => {
    const sample = param.default !== undefined ? param.default
      : param.name === 'entityId' && props.baseline?.entities[1] ? props.baseline.entities[1].entityId
      : ({ string: '', number: 0, boolean: false, object: {}, array: [], entityId: props.baseline?.entities[0]?.entityId || '', nodeRef: { entityId: props.baseline?.entities[0]?.entityId || '' }, any: null } as Record<string, unknown>)[param.type];
    const note = [param.required ? '' : '可选', param.description].filter(Boolean).join(' · ');
    const line = `  ${param.name}: ${JSON.stringify(sample)},${note ? ` // ${note}` : ''}`;
    return !param.required && param.default === undefined ? `  // ${line.trimStart()}` : line;
  });
  return `// ${definition.title}（${definition.featureId}@v${definition.version}，实现见 ${definition.source || '@twin/custom-sdk'}）\n`
    + `const result = await customApi.call('${definition.name}', {${args.length ? `\n${args.join('\n')}\n` : ' '}});\nreturn result;\n`;
}
function openFunction(definition: CustomApiDefinition) {
  if (fnBound.value?.name === definition.name && fnMode.value) return;
  if (!confirmLeave()) return;
  fnMode.value = true;
  fnBound.value = definition;
  code.value = callSnippet(definition);
  fnBase.value = code.value;
}
function customApiFactory(viewer: TwinViewer, log: (...values: unknown[]) => void) {
  return sdk.createCustomApi(viewer, bindings.value, { log, resolve });
}
const missingImpl = computed(() => { resolverVersion.value; return fnBound.value ? !(resolve || sdk.findCustomApi)(fnBound.value.featureId, fnBound.value.version) : false; });
const upgradeTo = computed(() => {
  const bound = fnBound.value;
  const latest = bound ? latestVersions.value.get(bound.featureId) : undefined;
  return bound && latest && latest > bound.version ? latest : null;
});
async function changeBindings(next: CustomApiBinding[], note: string) {
  try {
    caseApis.value = await client.setCustomApis(props.sceneId, next);
    emit('customApis', caseApis.value.bindings);
    await refreshResolver();
    runner.log('info', note);
  } catch (cause) { runner.log('error', message(cause)); }
}
async function unbind() {
  const bound = fnBound.value;
  if (!bound || !confirm(`从本案例移除 customApi「${bound.name}」？函数仍在专属功能库中，可再次引入。`)) return;
  await changeBindings(bindings.value.filter(binding => binding.name !== bound.name), `已解除绑定 ${bound.name}（重新发布后交付侧生效）`);
  fnBase.value = code.value;
  closeFunction();
}
async function upgrade() {
  const bound = fnBound.value;
  if (!bound || !upgradeTo.value) return;
  await changeBindings(bindings.value.map(binding => binding.name === bound.name ? { name: binding.name, featureId: binding.featureId, version: upgradeTo.value! } : binding), `${bound.name} 已升级到 v${upgradeTo.value}（重新发布后交付侧生效）`);
  const fresh = definitions.value.find(item => item.name === bound.name);
  if (fresh) { fnBound.value = fresh; code.value = callSnippet(fresh); fnBase.value = code.value; }
}
function closeFunction() {
  if (!confirmLeave()) return;
  fnMode.value = false; fnBound.value = null;
  code.value = current.value.code;
}
async function reused(payload: { name: string }) {
  reuseOpen.value = false;
  await loadCustomApis();
  runner.log('info', `已引入 ${payload.name}（写入案例草稿绑定，重新发布后交付侧生效）`);
  const added = definitions.value.find(item => item.name === payload.name);
  if (added) { fnBase.value = code.value; openFunction(added); }
}
async function copyCall() {
  if (!fnBound.value) return;
  await copyText(`await app.customApi.call('${fnBound.value.name}', { /* 参数 */ });`);
  copied.value = true; setTimeout(() => { copied.value = false; }, 1200);
}

const dirty = computed(() => code.value !== (fnMode.value ? fnBase.value : current.value.code));
const warning = computed(() => current.value.needsPump && props.sceneId !== 'line-a' ? '该示例依赖泵站产线（line-a）中的设备 device-0001…0004'
  : current.value.needsDsl && !hasSemantics.value ? '该示例需要 DSL 场景包导入的案例' : '');

watch(() => props.viewer, viewer => {
  for (const off of offEvents) off();
  offEvents = [];
  if (!viewer) return;
  rememberDefaultLimits(viewer);
  offEvents = EVENT_NAMES.map(name => viewer.events.on(name, (payload: unknown) => {
    events.value.unshift({ id: eventSeq++, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), name, text: format(payload) });
    if (events.value.length > 200) events.value.length = 200;
  }));
}, { immediate: true });
watch(hasSemantics, value => { if (value && !dirty.value && !current.value.needsDsl && !fnMode.value) select(firstExample()); });

function select(example: Example) {
  if (!fnMode.value && example.id === current.value.id) return;
  if (!confirmLeave()) return;
  fnMode.value = false; fnBound.value = null;
  current.value = example; code.value = example.code;
}
function toggleGroup(id: string) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  collapsed.value = next;
}
async function run() {
  if (!props.viewer || !props.ready) { runner.log('warn', '场景尚未就绪'); return; }
  running.value = true;
  try {
    cleaned.value = await runner.cleanup(props.viewer, props.baseline);
    const ctx = { caseId: `scene:${props.sceneId}`, sceneId: props.sceneId, mode: 'editor-draft' };
    if (fnMode.value && fnBound.value) runner.log('info', `▶ customApi.${fnBound.value.name}  (${fnBound.value.featureId}@v${fnBound.value.version})`);
    else {
      if (warning.value) runner.log('warn', warning.value);
      runner.log('info', `▶ ${current.value.title}  (${current.value.api})`);
    }
    lastRun.value = await runner.run(code.value, props.viewer, client, ctx, customApiFactory);
  } finally { running.value = false; }
}/** Undo every side effect of the scripts (called by the host when leaving the debug mode). */
async function restore(): Promise<string[]> {
  cleaned.value = await runner.cleanup(props.viewer, props.baseline);
  return cleaned.value;
}
async function copy() {
  try { await navigator.clipboard.writeText(code.value); copied.value = true; setTimeout(() => { copied.value = false; }, 1200); }
  catch { runner.log('warn', '浏览器不允许写剪贴板（非 https / localhost 页面），请手动复制'); }
}
defineExpose({ restore });
onBeforeUnmount(() => { for (const off of offEvents) off(); runner.dispose(); });
</script>

<template>
  <aside class="panel wb-catalog" data-testid="wb-catalog">
    <div class="panel-title"><h3><Icon name="code" :size="14" /> API 目录</h3><span class="small faint">{{ groups.reduce((sum, group) => sum + group.examples.length, 0) }}</span></div>
    <div class="wb-search"><div class="input-icon"><Icon name="search" /><input v-model="search" style="width:100%" placeholder="搜索 API / 示例" aria-label="搜索 API" /></div></div>
    <nav class="wb-tree">
      <section class="fn-section" data-testid="wb-custom-apis">
        <div class="fn-section-head">
          <span class="fn-label"><Icon name="zap" :size="13" />案例专属 customApi<em>{{ bindings.length }}</em></span>
          <button class="ghost icon sm" title="从专属功能库引入（绑定定制 SDK 中的函数）" aria-label="引入 customApi" data-testid="wb-fn-import" @click="reuseOpen = true"><Icon name="plus" :size="13" /></button>
          <button class="ghost icon sm" :title="uploading ? '上传中…' : '上传接口包目录（manifest.json + 入口 js，或含 customApi/ 的 DSL 包）'" aria-label="上传接口包" data-testid="wb-fn-upload" :disabled="uploading" @click="packageInput?.click()"><Icon name="upload" :size="13" /></button>
          <input ref="packageInput" type="file" webkitdirectory multiple class="sr-only" data-testid="wb-fn-package" @change="uploadPackage" />
        </div>
        <p v-if="apiError" class="fn-hint bad">{{ apiError }}</p>
        <ul>
          <li v-for="item in definitions" :key="item.name">
            <button :class="{ active: fnMode && fnBound?.name === item.name }" :data-testid="`wb-fn-${item.name}`" :title="`${item.featureId}@v${item.version}`" @click="openFunction(item)">
              <span class="truncate">{{ item.title }}</span>
              <span v-if="(latestVersions.get(item.featureId) || 0) > item.version" class="tag up" title="定制 SDK 中有更新的版本">↑</span>
              <span class="tag fn">v{{ item.version }}</span>
            </button>
          </li>
        </ul>
        <p v-if="!definitions.length" class="fn-hint">本案例未绑定专属函数。点 <b>+</b> 从专属功能库引入，或点上传按钮导入场景侧交付的接口包。</p>
      </section>
      <div class="sdk-label">公共 SDK</div>
      <section v-for="group in filtered" :key="group.id">
        <button class="wb-group" @click="toggleGroup(group.id)">
          <Icon :name="collapsed.has(group.id) && !search ? 'chevronRight' : 'chevronDown'" :size="13" />{{ group.title }}<em>{{ group.examples.length }}</em>
        </button>
        <ul v-show="!collapsed.has(group.id) || search">
          <li v-for="example in group.examples" :key="example.id">
            <button :class="{ active: !fnMode && example.id === current.id }" :data-testid="`wb-example-${example.id}`" :title="example.api" @click="select(example)">
              <span class="truncate">{{ example.title }}</span>
              <span v-if="example.expectError" class="tag error">错误</span>
              <span v-else-if="example.needsDsl" class="tag dsl">DSL</span>
              <span v-else-if="example.needsPump" class="tag">泵站</span>
            </button>
          </li>
        </ul>
      </section>
    </nav>
  </aside>
  <aside class="panel wb-main" data-testid="wb-main">
    <template v-if="fnMode && fnBound">
      <div class="panel-title">
        <h3 class="truncate"><span class="fn-badge">customApi</span>{{ fnBound.title }}<span v-if="dirty" class="dirty">已修改</span></h3>
        <div class="row" style="gap:4px">
          <button class="primary sm" data-testid="wb-run" :disabled="!ready || running" @click="run"><Icon name="play" :size="11" />{{ running ? '运行中' : '运行' }}</button>
          <button class="sm" :disabled="!dirty" @click="code = fnBase">重置</button>
          <button class="ghost icon sm" title="关闭，返回示例" aria-label="关闭函数" @click="closeFunction"><Icon name="x" :size="13" /></button>
        </div>
      </div>
      <div class="wb-head fn-doc" data-testid="wb-fn-doc">
        <div class="fn-meta">
          <code>customApi.{{ fnBound.name }}</code>
          <span class="faint">{{ fnBound.featureId }} · 绑定 v{{ fnBound.version }}</span>
          <span class="grow"></span>
          <button v-if="upgradeTo" class="ghost sm" data-testid="wb-fn-upgrade" @click="upgrade">升级到 v{{ upgradeTo }}</button>
          <button class="ghost sm" :title="copied ? '已复制' : '复制二开调用代码'" @click="copyCall"><Icon :name="copied ? 'check' : 'copy'" :size="12" />调用代码</button>
          <button class="ghost sm danger" data-testid="wb-fn-unbind" @click="unbind"><Icon name="trash" :size="12" />解绑</button>
        </div>
        <p>{{ fnBound.description || '暂无说明' }}</p>
        <p v-if="missingImpl" class="warn">{{ fnBound.origin === 'package' ? `接口包 ${fnBound.package?.packageId}@${fnBound.package?.packageVersion} 中没有可运行的 ${fnBound.featureName}@v${fnBound.version}：${packageErrors.join('；') || '加载失败'}` : `当前前端构建不包含 ${fnBound.featureId}@v${fnBound.version} 的实现，请更新定制 SDK 后重启。` }}</p>
        <table v-if="fnBound.params.length" class="fn-params">
          <tr v-for="param in fnBound.params" :key="param.name"><td><code>{{ param.name }}{{ param.required ? '' : '?' }}</code></td><td class="mono">{{ param.type }}</td><td>{{ param.description }}<span v-if="param.default !== undefined" class="faint"> · 默认 {{ JSON.stringify(param.default) }}</span></td></tr>
        </table>
        <p class="faint">返回：{{ fnBound.returns || '—' }} · 实现：<code>{{ fnBound.source || '@twin/custom-sdk' }}</code></p>
      </div>
    </template>
    <template v-else>
    <div class="panel-title">
      <h3 class="truncate">{{ current.title }}<span v-if="dirty" class="dirty">已修改</span></h3>
      <div class="row" style="gap:4px">
        <button class="primary sm" data-testid="wb-run" :disabled="!ready || running" @click="run"><Icon name="play" :size="11" />{{ running ? '运行中' : '运行' }}</button>
        <button class="sm" :disabled="!dirty" @click="code = current.code">重置</button>
        <button class="sm" @click="docOpen = true">说明</button>
        <button class="ghost icon sm" :title="copied ? '已复制' : '复制'" aria-label="复制代码" @click="copy"><Icon :name="copied ? 'check' : 'copy'" :size="13" /></button>
      </div>
    </div>
    <div class="wb-head"><code>{{ current.api }}</code><p>{{ current.description }}</p><p v-if="warning" class="warn">{{ warning }}</p></div>
    </template>
    <CodeAssist v-model="code" :viewer="viewer" :scene-id="sceneId" :last-run="lastRun" @run="run" />
    <div class="wb-code"><CodeEditor v-model="code" @run="run" /></div>
    <div class="wb-out">
      <div class="wb-tabs">
        <button :class="{ on: tab === 'log' }" @click="tab = 'log'">回调日志<em>{{ logs.length }}</em></button>
        <button :class="{ on: tab === 'events' }" @click="tab = 'events'">SDK 事件<em>{{ events.length }}</em></button>
        <span v-if="lastRun" class="run-meta" data-testid="wb-run-meta"><b :class="lastRun.ok ? 'ok' : 'bad'">{{ lastRun.ok ? '成功' : '失败' }}</b>{{ lastRun.durationMs.toFixed(0) }} ms</span>
        <span class="grow"></span>
        <button class="ghost sm" @click="tab === 'log' ? (logs = []) : (events = [])">清空</button>
      </div>
      <div v-if="tab === 'log'" class="wb-log" data-testid="wb-log">
        <div v-if="cleaned.length" class="entry muted">已清理：{{ cleaned.join(', ') }}</div>
        <div v-for="entry in logs" :key="entry.id" class="entry" :class="entry.level"><time>{{ entry.time }}</time><pre>{{ entry.text }}</pre><img v-if="entry.image" :src="entry.image" alt="截图预览" /></div>
        <div v-if="!logs.length" class="empty">Ctrl+Enter 运行 · 脚本直接作用于当前编辑中的场景，不会重载</div>
      </div>
      <div v-else class="wb-log">
        <div v-for="entry in events" :key="entry.id" class="entry event"><time>{{ entry.time }}</time><pre><b>{{ entry.name }}</b> {{ entry.text }}</pre></div>
        <div v-if="!events.length" class="empty">暂无事件</div>
      </div>
    </div>
    <ApiDocDialog :open="docOpen" :code="code" :title="current.title" @close="docOpen = false" />
    <ReuseFeatureDialog v-if="reuseOpen" :target-scene-id="sceneId" @close="reuseOpen = false" @done="reused" />
  </aside>
</template>

<style scoped>
.wb-catalog { grid-column: 1; grid-row: 1; }
.wb-main { grid-column: 3; grid-row: 1; }
.panel-title h3 { display: flex; align-items: center; gap: 6px; min-width: 0; }
.wb-search { padding: var(--s-3) var(--s-3) var(--s-2); }
.wb-tree { flex: 1; overflow: auto; padding: 0 var(--s-2) var(--s-3); scrollbar-width: thin; scrollbar-color: #334155 transparent; }
.wb-tree ul { list-style: none; margin: 0 0 4px; padding: 0; }
.wb-group { width: 100%; justify-content: flex-start; height: 30px; padding: 0 6px; border: 0; background: none; color: var(--c-fg-2); font-weight: 600; gap: 6px; }
.wb-group em { margin-left: auto; font: 600 10px var(--font-mono); font-style: normal; color: var(--c-fg-4); }
.wb-tree li button { width: 100%; justify-content: flex-start; height: 28px; padding: 0 6px 0 24px; border: 0; background: none; color: var(--c-fg-3); font-weight: 400; gap: 6px; border-radius: var(--r-sm); }
.wb-tree li button:hover:not(:disabled) { background: rgba(148, 163, 184, .07); color: var(--c-fg); }
.wb-tree li button.active { background: var(--c-accent-soft); color: #fbcfe8; box-shadow: inset 2px 0 0 var(--c-accent); }
.tag { margin-left: auto; flex-shrink: 0; height: 18px; display: inline-flex; align-items: center; padding: 0 6px; border-radius: 5px; background: rgba(34, 211, 238, .12); color: #67e8f9; font-size: 10px; font-weight: 600; }
.tag.error { background: var(--c-danger-soft); color: #fda4af; }
.tag.dsl { background: var(--c-violet-soft); color: #c4b5fd; }
.dirty { margin-left: 6px; color: var(--c-warning); font-size: 11px; font-weight: 500; }
.wb-head { padding: var(--s-2) var(--s-4) 0; }
.wb-head code { font-size: var(--fs-xs); color: #f9a8d4; }
.wb-head p { margin: 4px 0 0; font-size: var(--fs-xs); color: var(--c-fg-3); line-height: 1.6; }
.wb-head .warn { padding: 4px var(--s-2); border-radius: var(--r-sm); background: var(--c-warning-soft); color: #fde68a; }
.wb-code { flex: 1.2; min-height: 160px; margin: var(--s-2) var(--s-3); border: 1px solid var(--c-border-strong); border-radius: var(--r-md); overflow: hidden; }
.wb-out { flex: 1; min-height: 140px; display: flex; flex-direction: column; border-top: 1px solid var(--c-border); }
.wb-tabs { display: flex; align-items: center; gap: 4px; padding: 6px var(--s-3); border-bottom: 1px solid var(--c-border); }
.wb-tabs button { height: 26px; padding: 0 var(--s-2); font-size: var(--fs-xs); border-color: transparent; background: transparent; color: var(--c-fg-3); }
.wb-tabs button.on { background: var(--c-accent-soft); border-color: rgba(236, 72, 153, .4); color: #fbcfe8; }
.wb-tabs em { margin-left: 4px; font: 600 10px var(--font-mono); font-style: normal; color: var(--c-fg-4); }
.run-meta { display: inline-flex; gap: 6px; margin-left: 6px; font-size: var(--fs-xs); color: var(--c-fg-4); }
.run-meta .ok { color: #6ee7b7; }
.run-meta .bad { color: #fda4af; }
.wb-log { flex: 1; overflow: auto; padding: 4px var(--s-3); font: var(--fs-xs) var(--font-mono); scrollbar-width: thin; scrollbar-color: #334155 transparent; }
.entry { display: grid; grid-template-columns: 60px 1fr; gap: 6px; padding: 3px 0; border-bottom: 1px dashed rgba(51, 65, 85, .6); }
.entry time { color: var(--c-fg-4); }
.entry pre { margin: 0; white-space: pre-wrap; word-break: break-all; color: var(--c-fg-2); }
.entry img { grid-column: 2; max-width: 100%; }
.entry.result pre { color: #6ee7b7; }
.entry.warn pre { color: #fcd34d; }
.entry.error pre { color: #fda4af; }
.entry.muted { display: block; color: var(--c-fg-4); }
.entry.event b { color: #c4b5fd; font-weight: 500; }
.empty { margin-top: 24px; text-align: center; color: var(--c-fg-4); font-family: var(--font-sans); }
.fn-section { margin: 0 0 var(--s-2); padding: 6px; border: 1px solid rgba(168, 85, 247, .28); border-radius: var(--r-md); background: linear-gradient(180deg, rgba(168, 85, 247, .08), rgba(236, 72, 153, .03)); }
.fn-section ul { list-style: none; margin: 4px 0 0; padding: 0; }
.fn-section li button { padding-left: 10px !important; }
.fn-section-head { display: flex; align-items: center; gap: 2px; }
.fn-label { flex: 1; display: inline-flex; align-items: center; gap: 6px; padding-left: 4px; color: #e9d5ff; font-weight: 600; font-size: var(--fs-xs); }
.fn-label em, .sdk-label em { font: 600 10px var(--font-mono); font-style: normal; color: var(--c-fg-4); }
.fn-hint { margin: 4px 4px 2px; font-size: 11px; line-height: 1.6; color: var(--c-fg-4); }
.fn-hint.bad { color: #fda4af; }
.sdk-label { padding: 6px 6px 2px; font-size: 11px; font-weight: 600; letter-spacing: .04em; color: var(--c-fg-4); }
.tag.fn { background: var(--c-violet-soft); color: #c4b5fd; font-family: var(--font-mono); }
.tag.up { margin-left: auto; background: var(--c-warning-soft); color: #fde68a; }
.tag.up + .tag.fn { margin-left: 4px; }
.tag.new { background: var(--c-accent-soft); color: #fbcfe8; }
.fn-badge { margin-right: 8px; padding: 1px 6px; border-radius: 5px; background: linear-gradient(90deg, rgba(168, 85, 247, .3), rgba(236, 72, 153, .3)); color: #fce7f3; font: 600 10px var(--font-mono); }
.fn-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: var(--fs-xs); }
.fn-meta .grow { flex: 1; }
.fn-meta .danger { color: #fda4af; }
.changelog { width: 100%; height: 28px; margin-top: 6px; font-size: var(--fs-xs); }
.fn-doc { max-height: 210px; overflow: auto; scrollbar-width: thin; }
.fn-doc p { overflow-wrap: anywhere; }
.fn-params { width: 100%; margin-top: 6px; border-collapse: collapse; font-size: var(--fs-xs); }
.fn-params td { padding: 3px 6px 3px 0; vertical-align: top; color: var(--c-fg-3); border-bottom: 1px dashed rgba(51, 65, 85, .6); }
.fn-params td:first-child { white-space: nowrap; }
.fn-params td:nth-child(2) { color: #c4b5fd; white-space: nowrap; }
</style>

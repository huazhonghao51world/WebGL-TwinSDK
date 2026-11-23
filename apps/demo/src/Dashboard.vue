<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  Poi, TwinError, type Anchor, type AssetVersion, type Entity, type NodeMetadata, type NodeRef, type PlaybackState,
  type Role, type SceneDocument, type SceneSummary, type TwinViewer, type ViewerMetrics,
} from '@twin/sdk';
import ViewerPane from '../../shared/ViewerPane.vue';
import { client, download, message, number } from '../../shared/ui';
import { SimulatedFeed, type DeviceReading, type Snapshot } from './simulator';

interface ActiveAlarm { customId: string; name: string; severity: 'warning' | 'critical'; since: number }
defineProps<{ role: Role }>();
const query = new URLSearchParams(location.search);
const scenes = ref<SceneSummary[]>([]);
const sceneId = ref(query.get('scene') || 'line-a');
const requestedRevision = ref(query.get('revision') || 'published');
const document = shallowRef<SceneDocument | null>(null);
const assetVersions = shallowRef<AssetVersion[]>([]);
const clipName = ref('');
const selected = ref<NodeRef | null>(null);
const search = ref('');
const nodes = ref<NodeMetadata[]>([]);
const metrics = shallowRef<ViewerMetrics | null>(null);
const error = ref('');
const notice = ref('');
const busy = ref(false);
const loaded = ref(false);
const fullViewport = ref(false);
const clipping = ref(false);
const clippingOffset = ref(0);
const measuring = ref(false);
const measured = ref<number | null>(null);
const isolated = ref(false);
const mode = ref<'live' | 'paused' | 'replay'>('live');
const historyLength = ref(0);
const historyIndex = ref(0);
const receivedRate = ref(0);
const temperature = ref<number>();
const rpm = ref<number>();
const anchor = shallowRef<Anchor | null>(null);
const alarms = shallowRef<ActiveAlarm[]>([]);
const trend = ref<number[]>([]);
const playback = shallowRef<PlaybackState>({ kind: 'none', entityId: null, name: '', timeMs: 0, durationMs: 0, playing: false, rate: 1 });
const viewerKey = ref(0);
const editorUrl = import.meta.env.VITE_EDITOR_URL || 'http://127.0.0.1:5186';
const ALARM_COLORS = { warning: 'ffb74eff', critical: 'ff566dff' } as const;
/** Devices whose business values are mapped onto POI labels and highlights; the stress lab keeps the first few to stay light. */
const VISUALISED_DEVICES = 8;
let viewer: TwinViewer | null = null;
let feed: SimulatedFeed | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let previousProduced = 0;
let previousTime = performance.now();
let latest = new Map<string, DeviceReading>();
const alarmStates = new Map<string, ActiveAlarm>();
const pois = new Map<string, Entity>();
let applying = false;
const entity = computed(() => document.value?.entities.find(item => item.entityId === selected.value?.entityId) || null);
const visibleEntities = computed(() => (document.value?.entities || []).filter(item =>
  `${item.name} ${item.businessId || ''}`.toLowerCase().includes(search.value.toLowerCase())).slice(0, 150));
const chart = computed(() => trend.value.map((value, index) => `${index / Math.max(1, trend.value.length - 1) * 260},${90 - Math.min(100, Math.max(20, value)) / 100 * 80}`).join(' '));
const currentAsset = computed(() => entity.value?.assetRef ? entity.value.assetRef.assetId : '');
const availableClips = computed(() => assetVersions.value.find(asset => asset.assetId === entity.value?.assetRef?.assetId && asset.assetRevision === entity.value?.assetRef?.assetRevision)?.metadata.clips || []);
const syntheticAssets = computed(() => assetVersions.value.some(asset => asset.report.synthetic));
const quality = computed(() => mode.value === 'live' ? 'live' : mode.value === 'replay' ? 'replay' : 'paused');
watch(availableClips, clips => { if (!clips.some(clip => clip.name === clipName.value)) clipName.value = clips[0]?.name || ''; });

async function run(operation: () => unknown | Promise<unknown>) {
  error.value = '';
  try { await operation(); }
  catch (cause) {
    if (cause instanceof TwinError && cause.code === 'E_OPERATION_CANCELLED') notice.value = '旧操作已取消。';
    else error.value = message(cause);
  }
}
async function load() {
  busy.value = true;
  loaded.value = false;
  feed?.dispose(); feed = null;
  mode.value = 'paused'; historyLength.value = 0;
  selected.value = null; nodes.value = []; alarms.value = []; alarmStates.clear(); trend.value = []; latest = new Map(); pois.clear();
  clipping.value = false; measuring.value = false; isolated.value = false; measured.value = null;
  await run(async () => {
    const release = await client.release(sceneId.value, requestedRevision.value);
    assetVersions.value = await Promise.all(release.document.assets.map(asset => client.getAsset(asset.assetId, asset.assetRevision)));
    document.value = release.document;
    notice.value = `已锁定发布版本 ${release.revision.slice(0, 14)}；不会被其他人的发布自动替换。`;
  });
  busy.value = false;
}
function created(instance: TwinViewer) {
  viewer = instance;
  instance.events.on('selection.changed', event => {
    selected.value = event.selected;
    trend.value = [];
    nodes.value = event.selected ? instance.hierarchy.getNodes(event.selected.entityId) : [];
  });
  instance.events.on('entity.click', event => {
    if (event?.type === 'Poi') {
      const target = (event.entity.customData as { deviceEid?: string }).deviceEid;
      if (target) void select({ entityId: target }, true);
    }
  });
  instance.events.on('measurement.changed', result => { measured.value = result.distance; });
  instance.events.on('viewer.contextLost', () => { notice.value = '上下文丢失：暂停渲染，等待浏览器恢复。'; });
  instance.events.on('viewer.contextRestored', () => { notice.value = 'WebGL 上下文已恢复。'; });
}
/** Maps one business snapshot onto scene entities: POI labels and model highlights. */
async function applySnapshot(snapshot: Snapshot) {
  latest = new Map(snapshot.readings.map(reading => [reading.customId, reading]));
  if (!viewer || viewer.getState() !== 'ready' || applying) return;
  applying = true;
  try {
    const updates: Array<{ entity: Entity; data: Record<string, unknown> }> = [];
    for (const reading of snapshot.readings) {
      const poi = pois.get(reading.customId);
      if (!poi?.inScene) continue;
      const color = reading.alarm === 'none' ? 'ffffff' : ALARM_COLORS[reading.alarm].slice(0, 6);
      updates.push({ entity: poi, data: { poiStyle: { labelContent: [`${poi.entityName} · ${reading.temperature.toFixed(1)} °C`, color, '13'] } } });
      const model = viewer.scene.getByCustomId([reading.customId]).find(item => item.type === 'Static');
      const previous = alarmStates.get(reading.customId);
      if (model && reading.alarm !== (previous?.severity || 'none')) {
        if (reading.alarm === 'none') { model.setEntityHighlight({ bHighlight: false }); alarmStates.delete(reading.customId); }
        else {
          model.setEntityHighlight({ bHighlight: true, color: ALARM_COLORS[reading.alarm] });
          alarmStates.set(reading.customId, { customId: reading.customId, name: model.entityName, severity: reading.alarm, since: snapshot.timestamp });
        }
      }
    }
    if (updates.length) await viewer.scene.updates(updates);
    alarms.value = [...alarmStates.values()].sort((a, b) => b.since - a.since);
  } finally { applying = false; }
}
async function sceneLoaded(instance: TwinViewer) {
  loaded.value = true;
  error.value = '';
  feed?.dispose();
  pois.clear(); alarmStates.clear(); alarms.value = [];
  const models = instance.scene.getByTypes(['Static']);
  const visualised = models.filter(model => model.customId).slice(0, VISUALISED_DEVICES);
  await run(async () => {
    const added = await instance.scene.add(visualised.map(model => {
      const box = instance.scene.getBoundingBox([model])[0];
      return new Poi({
        location: [box.center[0], box.max[1] + 0.15, box.center[2]], entityName: model.entityName, customId: model.customId,
        customData: { deviceEid: model.eid }, poiStyle: { labelContent: [model.entityName, 'ffffff', '13'], textBoxWidth: 180 },
        visible2D: { interaction: { clickTop: true, hoverTop: true } },
      });
    }));
    for (const poi of added) pois.set(poi.customId, poi);
  });
  if (sceneId.value === 'stress-lab') {
    instance.annotations.set(instance.scene.getDocument().entities.filter(item => item.kind === 'model').flatMap(item =>
      Array.from({ length: 3 }, (_, index) => ({
        id: `marker-${item.entityId}-${index}`, entityId: item.entityId,
        position: [item.transform.position[0] + (index - 1) * 0.4, item.transform.position[1] + 1.9, item.transform.position[2]] as [number, number, number],
      }))));
  }
  feed = new SimulatedFeed(models.map(model => model.customId).filter(Boolean), snapshot => { void applySnapshot(snapshot); }, cause => { error.value = message(cause); mode.value = 'paused'; });
  previousProduced = 0; previousTime = performance.now();
  mode.value = 'live';
  feed.start();
  if (selected.value && models.some(item => item.eid === selected.value!.entityId)) instance.selection.set(selected.value, 'reload');
}
function disposed(id: string) {
  if (viewer?.viewerId === id) viewer = null;
}
async function select(ref: NodeRef, focus = false) {
  await run(async () => {
    viewer!.selection.set(ref, 'panel');
    if (focus) await viewer!.camera.focus(ref);
  });
}
function dataMode(next: 'live' | 'paused' | 'replay') {
  void run(() => {
    if (!feed) return;
    if (next === 'live') feed.start();
    else if (next === 'paused') feed.stop();
    else { historyIndex.value = Math.max(0, feed.historyLength - 1); feed.replay(historyIndex.value); }
    mode.value = next;
  });
}
function updateClip() {
  void run(() => { if (clipping.value) viewer!.clipping.setPlane([1, 0, 0], clippingOffset.value); else viewer!.clipping.clear(); });
}
function poll() {
  if (!viewer || viewer.getState() === 'disposed') return;
  metrics.value = viewer.diagnostics.getMetrics();
  const now = performance.now();
  const produced = feed?.produced || 0;
  receivedRate.value = Math.max(0, (produced - previousProduced) / Math.max(0.001, (now - previousTime) / 1000));
  previousProduced = produced; previousTime = now;
  historyLength.value = feed?.historyLength || 0;
  playback.value = viewer.animations.getState();
  if (viewer.getState() !== 'ready') return;
  const reading = entity.value?.businessId ? latest.get(entity.value.businessId) : undefined;
  if (entity.value && reading) {
    temperature.value = reading.temperature;
    rpm.value = reading.rpm;
    trend.value.push(reading.temperature); if (trend.value.length > 80) trend.value.shift();
    anchor.value = viewer.annotations.projectAnchor(selected.value!);
  } else { temperature.value = undefined; rpm.value = undefined; anchor.value = null; }
}
onMounted(async () => {
  await run(async () => { scenes.value = await client.listScenes(); });
  await load();
  timer = setInterval(() => { try { poll(); } catch (cause) { error.value = message(cause); } }, 500);
});
onBeforeUnmount(() => { if (timer) clearInterval(timer); feed?.dispose(); });
</script>


<template>
  <div :class="{ 'benchmark-mode': fullViewport }">
    <header class="app-header">
      <div class="brand"><span class="brand-mark">T</span><div><h1>工业数字孪生 · 运行中心</h1><p>INDUSTRIAL OPERATIONS / P0</p></div></div>
      <div class="row"><span class="pill green">LOCAL WEBGL2</span><span class="pill amber">{{ syntheticAssets ? '含合成资产' : '导入资产' }} · 模拟工况</span><span class="small muted">{{ role }}</span><a :href="editorUrl" target="_blank" rel="noopener">资产工作台 ↗</a></div>
    </header>
    <div class="toolbar">
      <div class="row"><select v-model="sceneId" aria-label="运行场景" :disabled="busy" @change="requestedRevision = 'published'; load()"><option v-for="scene in scenes" :key="scene.sceneId" :value="scene.sceneId">{{ scene.name }}</option></select><button :disabled="busy" @click="requestedRevision = 'published'; load()">读取最新发布</button><span class="small muted mono">{{ document?.sceneRevision.slice(0, 16) || '未加载' }}</span></div>
      <div class="row"><button :class="{ active: mode === 'live' }" :disabled="!loaded" @click="dataMode('live')">实时模拟</button><button :class="{ active: mode === 'paused' }" :disabled="!loaded" @click="dataMode('paused')">暂停数据</button><button :class="{ active: mode === 'replay' }" :disabled="historyLength < 2" @click="dataMode('replay')">历史快照</button><button :disabled="!viewer" @click="run(() => download('twin-diagnostics.json', viewer!.diagnostics.exportSession()))">导出诊断</button></div>
    </div>
    <div class="stats-bar">
      <div class="stat"><span>场景设备</span><strong>{{ number(metrics?.entities, 0) }}</strong><small>ENTITIES</small></div>
      <div class="stat"><span>活动告警 · 模拟</span><strong>{{ alarms.length }}</strong><small>ALARMS</small></div>
      <div class="stat"><span>业务数据点 / 秒</span><strong data-testid="sample-rate">{{ number(receivedRate, 0) }}</strong><small>INPUT / S</small></div>
      <div class="stat"><span>平均帧率 · 本机实测</span><strong data-testid="fps">{{ number(metrics?.averageFps, 0) }}</strong><small>FPS</small></div>
      <div class="stat"><span>覆盖物实体</span><strong data-testid="coverings">{{ number(metrics?.coverings, 0) }}</strong><small>COVERINGS</small></div>
    </div>
    <div v-if="error" class="toast-row"><div class="error" role="alert">{{ error }} <button @click="error = ''">关闭</button></div></div>
    <main class="workspace">
      <aside class="panel">
        <div class="panel-title"><h2>设备与构件</h2><span class="small muted">{{ document?.entities.length || 0 }}</span></div>
        <div class="panel-body grow">
          <input v-model="search" aria-label="搜索设备" placeholder="搜索名称 / 业务 ID" style="width:100%;margin-bottom:12px" />
          <div v-for="item in visibleEntities" :key="item.entityId">
            <button class="tree-item" :class="{ selected: selected?.entityId === item.entityId }" :data-testid="`device-${item.entityId}`" :disabled="!loaded" @click="select({ entityId: item.entityId }, true)">
              <span class="dot"></span><span>{{ item.name }}<small>{{ item.businessId || item.entityId }}</small></span>
            </button>
            <div v-if="selected?.entityId === item.entityId" class="node-list">
              <button v-for="node in nodes" :key="node.nodeKey" :class="{ selected: selected?.nodeKey === node.nodeKey }" @click="select({ entityId: item.entityId, nodeKey: node.nodeKey })">{{ node.name }} <span class="muted">· {{ node.nodeKey }}</span></button>
            </div>
          </div>
          <p v-if="document && document.entities.length > 150" class="small muted">设备列表限显 150 项，请搜索定位。三维中仍保留完整实例。</p>
        </div>
      </aside>
      <section class="scene-center" :class="{ 'full-viewport': fullViewport }" data-testid="scene-center">
        <ViewerPane :key="viewerKey" :document="document" @created="created" @loaded="sceneLoaded" @disposed="disposed" @error="error = message($event)">
          <div class="canvas-badge"><span class="pill">{{ sceneId === 'stress-lab' ? 'INSTANCE STRESS LAB' : 'PUMP STATION / A' }}</span><span class="pill green" data-testid="viewer-state">{{ metrics?.state || 'created' }}</span></div>
          <div class="canvas-tools">
            <button :disabled="!loaded" @click="run(() => viewer!.camera.focus())">总览</button>
            <button :disabled="!entity" :class="{ active: isolated }" @click="run(() => { isolated = !isolated; viewer!.selection.isolate(isolated ? entity!.entityId : null); })">隔离</button>
            <button :disabled="!loaded" :class="{ active: clipping }" @click="clipping = !clipping; updateClip()">剖切</button>
            <button :disabled="!loaded" :class="{ active: measuring }" @click="run(() => { measuring = !measuring; viewer!.measurements.enable(measuring); })">测距</button>
            <button :disabled="!loaded" @click="run(async () => download('twin-scene.png', await viewer!.viewport.capture()))">截图</button>
            <button @click="fullViewport = !fullViewport; viewer?.diagnostics.reset()" data-testid="full-viewport">{{ fullViewport ? '退出全画幅' : '全画幅测试' }}</button>
          </div>
          <div v-if="anchor?.visible && entity" class="anchor-card" :style="{ left: `${anchor.x}px`, top: `${anchor.y}px` }">{{ entity.name }} · {{ number(temperature) }} °C</div>
          <div v-if="clipping" class="playback-panel" style="position:absolute;bottom:45px;left:16px;width:220px"><span class="small">X 剖切平面 · 不含实体封口</span><input v-model.number="clippingOffset" aria-label="剖切位置" type="range" min="-8" max="8" step=".1" @input="updateClip" /></div>
          <div v-if="measuring" class="notice" style="position:absolute;bottom:45px;right:16px">{{ measured === null ? '依次点击两个模型表面测距' : `${number(measured, 4)} m` }}</div>
          <div class="canvas-footer"><span data-testid="drawing-size">{{ metrics?.width || 0 }} × {{ metrics?.height || 0 }} / DPR {{ metrics?.pixelRatio || 1 }}</span><span>{{ number(metrics?.drawCalls, 0) }} calls · {{ number(metrics?.triangles, 0) }} triangles</span></div>
        </ViewerPane>
      </section>
      <aside class="panel">
        <div class="panel-title"><h2>设备详情与联动</h2><span class="pill" :class="quality === 'live' ? 'green' : 'amber'">{{ quality }}</span></div>
        <div class="panel-body grow">
          <template v-if="entity">
            <div class="eyebrow">SELECTED EQUIPMENT</div><h2 data-testid="selected-name">{{ entity.name }}</h2>
            <dl class="key-value"><dt>业务 ID</dt><dd>{{ entity.businessId }}</dd><dt>资产</dt><dd>{{ currentAsset }}</dd><dt>当前构件</dt><dd data-testid="selected-node">{{ selected?.nodeKey || '整台设备' }}</dd></dl>
            <div class="metric-pair"><div><span>温度 · 模拟</span><strong>{{ number(temperature) }}</strong><small> °C</small></div><div><span>转速 · 模拟</span><strong>{{ number(rpm, 0) }}</strong><small> rpm</small></div></div>
            <div class="section-label">TEMPERATURE / 最近窗口</div>
            <svg class="chart" viewBox="0 0 260 95" preserveAspectRatio="none" aria-label="温度趋势"><path d="M0 30H260M0 60H260M0 90H260" stroke="#29465b" stroke-width=".5" /><polyline :points="chart" fill="none" stroke="#5bdbc1" stroke-width="2" /></svg>
            <select v-if="availableClips.length > 1" v-model="clipName" aria-label="模型动画片段" style="width:100%;margin-bottom:8px"><option v-for="clip in availableClips" :key="clip.name" :value="clip.name">{{ clip.name }}</option></select>
            <div class="inline-actions"><button :disabled="!availableClips.length" @click="run(() => viewer!.animations.playClip(entity!.entityId, clipName))">原生动画</button></div>
          </template>
          <div v-else class="notice">点击三维设备或左侧设备树。业务详情、构件选择与相机通过自有 SDK 联动。</div>
          <div v-if="playback.kind !== 'none'" class="playback-panel">
            <div class="small">{{ playback.name }} · {{ playback.playing ? '播放中' : '暂停/完成' }}</div>
            <input :value="playback.timeMs" type="range" min="0" :max="playback.durationMs" step="10" aria-label="动画进度" @input="run(() => viewer!.animations.seek(Number(($event.target as HTMLInputElement).value)))" />
            <div class="inline-actions"><button @click="run(() => playback.playing ? viewer!.animations.pause() : viewer!.animations.resume())">{{ playback.playing ? '暂停' : '继续' }}</button><button @click="run(() => viewer!.animations.stop())">停止</button><button @click="run(() => viewer!.animations.setRate(playback.rate === 1 ? 2 : 1))">{{ playback.rate }}×</button></div>
          </div>
          <div v-if="mode === 'replay'" class="playback-panel"><div class="small">已采集模拟快照 {{ historyIndex + 1 }} / {{ historyLength }}</div><input v-model.number="historyIndex" type="range" min="0" :max="historyLength - 1" step="1" aria-label="历史快照索引" @input="run(() => feed!.replay(historyIndex))" /></div>
          <div class="section-label">活动告警 / 模拟源</div>
          <div v-for="alarm in alarms.slice(0, 6)" :key="alarm.customId" class="alarm-item" :class="alarm.severity"><button @click="select({ entityId: document!.entities.find(item => item.businessId === alarm.customId)!.entityId }, true)">{{ alarm.name }} · 温度{{ alarm.severity === 'critical' ? '严重' : '预警' }}越限（模拟）</button><div class="muted">{{ new Date(alarm.since).toLocaleTimeString() }} · {{ alarm.severity }}</div></div>
          <p v-if="!alarms.length" class="small muted">当前没有活动模拟告警。</p>
          <div class="rule"></div><button :disabled="busy" @click="feed?.dispose(); loaded = false; viewerKey++">重建视图 / 释放旧实例</button>
        </div>
      </aside>
    </main>
    <footer class="app-footer"><span>{{ notice }}</span><span>{{ number(metrics?.parts, 0) }} nodes / {{ number(metrics?.instances, 0) }} draw instances · 本机数据不等于目标硬件验收</span></footer>
  </div>
</template>

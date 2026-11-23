<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { DeliveryCodeInfo, Role, SceneSummary } from '@twin/sdk';
import Icon from '../../shared/Icon.vue';
import { client, copyText, message, relativeTime, siteUrl } from '../../shared/ui';
import CreateCaseDialog from './CreateCaseDialog.vue';
import { caseHref, navigate } from './route';

defineProps<{ role: Role }>();
const scenes = ref<SceneSummary[]>([]);
const assetCount = ref(0);
const loading = ref(true);
const error = ref('');
const query = ref('');
const filter = ref<'all' | 'published' | 'draft' | 'dsl'>('all');
const view = ref<'grid' | 'table'>((localStorage.getItem('twin-case-view') as 'grid' | 'table') || 'grid');
const creating = ref<false | 'blank' | 'asset' | 'dsl'>(false);
const params = new URLSearchParams(location.hash.split('?')[1] || '');
if (params.get('create') === 'dsl') creating.value = 'dsl';

async function refresh() {
  loading.value = true;
  try {
    const [list, assets, codes] = await Promise.all([client.listScenes(), client.listAssets(), client.listDeliveryCodes()]);
    scenes.value = list; assetCount.value = assets.length; error.value = '';
    deliveryCodes.value = codes;
  } catch (cause) { error.value = message(cause); }
  finally { loading.value = false; }
}
const deliveryCodes = ref<DeliveryCodeInfo[]>([]);
const copied = ref('');
const issuing = ref('');
const codeOf = (sceneId: string) => deliveryCodes.value.find(code => code.sceneId === sceneId && code.enabled && (!code.expiresAt || Date.parse(code.expiresAt) > Date.now()))?.code || null;
async function copyCode(code: string) {
  if (await copyText(code)) { copied.value = code; setTimeout(() => { if (copied.value === code) copied.value = ''; }, 1500); }
}
async function issue(sceneId: string) {
  issuing.value = sceneId;
  try { const code = await client.issueDeliveryCode(sceneId); deliveryCodes.value = [...deliveryCodes.value, code]; }
  catch (cause) { error.value = message(cause); }
  finally { issuing.value = ''; }
}
onMounted(refresh);
const stats = computed(() => ({
  total: scenes.value.length,
  published: scenes.value.filter(scene => scene.publishedRevision).length,
  dsl: scenes.value.filter(scene => scene.contract).length,
}));
const visible = computed(() => {
  const text = query.value.trim().toLowerCase();
  return scenes.value.filter(scene =>
    (!text || `${scene.name} ${scene.sceneId}`.toLowerCase().includes(text)) &&
    (filter.value === 'all' || (filter.value === 'published' ? scene.publishedRevision : filter.value === 'draft' ? !scene.publishedRevision : scene.contract)));
});
function setView(next: 'grid' | 'table') { view.value = next; localStorage.setItem('twin-case-view', next); }
const debugHref = (scene: SceneSummary) => siteUrl('debug', `/?case=${encodeURIComponent(`scene:${scene.sceneId}`)}`);
const dashboardHref = (scene: SceneSummary) => siteUrl('demo', `/?scene=${encodeURIComponent(scene.sceneId)}&revision=${encodeURIComponent(scene.publishedRevision || '')}`);
function created(sceneId: string) { creating.value = false; navigate(caseHref(sceneId)); }
const hue = (id: string) => [...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
</script>

<template>
  <main class="page" data-testid="case-list">
    <div class="page-inner">
      <section class="page-head">
        <div>
          <!-- <span class="eyebrow">Cases</span> -->
          <h1>案例中心</h1>
          <p>每个案例是一套可发布的三维场景：创建或导入、编辑、保存、发布，再进入 API 联调验证。</p>
        </div>
        <div class="row">
          <button class="lg" data-testid="import-dsl" @click="creating = 'dsl'">
            <Icon name="package" />导入 DSL 场景包
          </button>
          <button class="primary lg" data-testid="create-case" @click="creating = 'blank'">
            <Icon name="plus" />新建案例
          </button>
        </div>
      </section>

      <section class="flow-strip card" aria-label="主流程">
        <div
          v-for="(step, index) in [['plus', '创建 / 导入', '空白、资产底板或 DSL 场景包'], ['edit', '编辑', '大纲、属性、视点、资产'], ['save', '保存', '草稿版本乐观锁'], ['rocket', '发布', '校验后生成不可变版本'], ['code', 'API 联调', 'SDK / DSL 命令逐条验证']]"
          :key="index" class="flow-item">
          <span class="flow-index">{{ index + 1 }}</span>
          <span class="flow-icon">
            <Icon :name="step[0]" :size="16" />
          </span>
          <span><b>{{ step[1] }}</b><small>{{ step[2] }}</small></span>
          <Icon v-if="index < 4" name="chevronRight" :size="14" class="flow-arrow" />
        </div>
      </section>

      <!-- 数据总览暂不展示，待管理后台上线后恢复
      <section class="stat-grid">
        <div class="card stat-card"><span class="muted">全部案例</span><strong>{{ stats.total }}</strong><Icon name="cases" :size="20" /></div>
        <div class="card stat-card"><span class="muted">已发布</span><strong>{{ stats.published }}</strong><Icon name="rocket" :size="20" /></div>
        <div class="card stat-card"><span class="muted">DSL 场景契约</span><strong>{{ stats.dsl }}</strong><Icon name="fileCode" :size="20" /></div>
        <div class="card stat-card"><span class="muted">资产版本</span><strong>{{ assetCount }}</strong><Icon name="assets" :size="20" /></div>
      </section>
      -->


      <section class="list-toolbar">
        <div class="input-icon search-box">
          <Icon name="search" /><input v-model="query" placeholder="搜索案例名称或 ID" aria-label="搜索案例"
            data-testid="case-search" />
        </div>
        <div class="segmented" role="tablist" aria-label="筛选">
          <button v-for="[key, label] in [['all', '全部'], ['published', '已发布'], ['draft', '未发布'], ['dsl', 'DSL']]" :key="key"
            :class="{ active: filter === key }" @click="filter = key as typeof filter">{{ label }}</button>
        </div>
        <span class="grow"></span>
        <button class="ghost icon" title="刷新" aria-label="刷新" @click="refresh">
          <Icon name="refresh" />
        </button>
        <div class="segmented" aria-label="视图">
          <button :class="{ active: view === 'grid' }" aria-label="卡片视图" @click="setView('grid')">
            <Icon name="grid" :size="14" />
          </button>
          <button :class="{ active: view === 'table' }" aria-label="列表视图" @click="setView('table')">
            <Icon name="list" :size="14" />
          </button>
        </div>
      </section>

      <div v-if="error" class="error" role="alert">
        <Icon name="alert" />{{ error }}
      </div>
      <div v-if="loading && !scenes.length" class="case-grid">
        <div v-for="n in 6" :key="n" class="skeleton" style="height:236px"></div>
      </div>
      <div v-else-if="!visible.length" class="card empty-state">
        <span class="icon-wrap">
          <Icon name="cases" :size="22" />
        </span>
        <h3>{{ scenes.length ? '没有匹配的案例' : '还没有案例' }}</h3>
        <p>{{ scenes.length ? '调整搜索词或筛选条件。' : '新建一个空白案例，或直接导入场景侧交付的 DSL 场景包。' }}</p>
        <div class="row"><button @click="creating = 'dsl'">
            <Icon name="package" />导入 DSL
          </button><button class="primary" @click="creating = 'blank'">
            <Icon name="plus" />新建案例
          </button></div>
      </div>

      <div v-else-if="view === 'grid'" class="case-grid">
        <article v-for="scene in visible" :key="scene.sceneId" class="card case-card"
          :data-testid="`case-${scene.sceneId}`">
          <a class="case-cover" :href="caseHref(scene.sceneId)" :style="{ '--h': hue(scene.sceneId) }"
            :aria-label="`编辑 ${scene.name}`">
            <span class="cover-grid"></span>
            <span class="cover-icon">
              <Icon :name="scene.contract ? 'fileCode' : 'logo'" :size="26" :stroke="1.5" />
            </span>
            <span class="cover-badges">
              <span class="pill" :class="scene.publishedRevision ? 'green' : 'amber'"><span class="dot"></span>{{
                scene.publishedRevision ? '已发布' : '未发布' }}</span>
              <span v-if="scene.contract" class="pill violet">DSL {{ scene.contract }}</span>
            </span>
          </a>
          <div class="case-body">
            <div class="row spread">
              <h3 class="truncate" :title="scene.name">{{ scene.name }}</h3><span class="faint small">v{{
                scene.draftVersion }}</span>
            </div>
            <p class="mono faint truncate small">{{ scene.sceneId }}</p>
            <div class="case-meta">
              <span title="模型实例">
                <Icon name="layers" :size="13" />{{ scene.entityCount ?? 0 }}
              </span>
              <span title="资产版本">
                <Icon name="assets" :size="13" />{{ scene.assetCount ?? 0 }}
              </span>
              <span v-if="scene.semanticCount" title="业务实体">
                <Icon name="tag" :size="13" />{{ scene.semanticCount }}
              </span>
              <span v-if="scene.customApiCount" title="案例专属 customApi">
                <Icon name="zap" :size="13" />{{ scene.customApiCount }}
              </span>
              <span class="grow"></span>
              <span title="最近修改">
                <Icon name="clock" :size="13" />{{ relativeTime(scene.updatedAt) }}
              </span>
            </div>
            <div class="code-strip" :class="{ off: !scene.publishedRevision }" :data-testid="`code-${scene.sceneId}`">
              <span class="code-label">
                <Icon name="lock" :size="12" />交付码
              </span>
              <template v-if="codeOf(scene.sceneId)">
                <code class="code-value" :title="codeOf(scene.sceneId)!">{{ codeOf(scene.sceneId) }}</code>
                <button class="ghost icon sm" :title="copied === codeOf(scene.sceneId) ? '已复制' : '复制交付码'"
                  aria-label="复制交付码" @click="copyCode(codeOf(scene.sceneId)!)">
                  <Icon :name="copied === codeOf(scene.sceneId) ? 'check' : 'copy'" :size="13" />
                </button>
              </template>
              <button v-else-if="scene.publishedRevision" class="ghost sm" :disabled="issuing === scene.sceneId"
                @click="issue(scene.sceneId)">
                <Icon name="plus" :size="12" />生成交付码
              </button>
              <span v-else class="faint small">发布后自动生成</span>
            </div>
          </div>
          <div class="case-actions">
            <a class="btn-link primary-link" :href="caseHref(scene.sceneId)" :data-testid="`edit-${scene.sceneId}`">
              <Icon name="edit" :size="14" />编辑
            </a>
            <a class="btn-link" :class="{ disabled: !scene.publishedRevision }"
              :href="scene.publishedRevision ? debugHref(scene) : undefined" :aria-disabled="!scene.publishedRevision"
              :title="scene.publishedRevision ? '在 API 联调台打开已发布版本' : '发布后可联调'">
              <Icon name="code" :size="14" />联调
            </a>
            <a class="btn-link" :class="{ disabled: !scene.publishedRevision }"
              :href="scene.publishedRevision ? dashboardHref(scene) : undefined" target="_blank" rel="noopener"
              :aria-disabled="!scene.publishedRevision">
              <Icon name="monitor" :size="14" />大屏
            </a>
          </div>
        </article>
      </div>

      <div v-else class="card" style="overflow:auto">
        <table class="table">
          <thead>
            <tr>
              <th>案例</th>
              <th>状态</th>
              <th>交付码</th>
              <th>模型 / 资产 / 业务实体</th>
              <th>草稿</th>
              <th>发布时间</th>
              <th>最近修改</th>
              <th style="text-align:right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="scene in visible" :key="scene.sceneId">
              <td><a :href="caseHref(scene.sceneId)" style="color:var(--c-fg);font-weight:500">{{ scene.name }}</a>
                <div class="mono faint small">{{ scene.sceneId }}</div>
              </td>
              <td>
                <div class="row"><span class="pill" :class="scene.publishedRevision ? 'green' : 'amber'"><span
                      class="dot"></span>{{ scene.publishedRevision ? '已发布' : '未发布' }}</span><span v-if="scene.contract"
                    class="pill violet">DSL</span></div>
              </td>
              <td>
                <div v-if="codeOf(scene.sceneId)" class="row" style="gap:2px"><code class="code-value">{{
                  codeOf(scene.sceneId) }}</code><button class="ghost icon sm" aria-label="复制交付码"
                    @click="copyCode(codeOf(scene.sceneId)!)">
                    <Icon :name="copied === codeOf(scene.sceneId) ? 'check' : 'copy'" :size="13" />
                  </button></div><span v-else class="faint small">—</span>
              </td>
              <td class="mono small">{{ scene.entityCount ?? 0 }} / {{ scene.assetCount ?? 0 }} / {{ scene.semanticCount
                ?? 0
                }}</td>
              <td class="mono small">v{{ scene.draftVersion }}</td>
              <td class="small">{{ relativeTime(scene.publishedAt) }}</td>
              <td class="small">{{ relativeTime(scene.updatedAt) }}</td>
              <td>
                <div class="row" style="justify-content:flex-end">
                  <a class="btn-link primary-link" :href="caseHref(scene.sceneId)">
                    <Icon name="edit" :size="14" />编辑
                  </a>
                  <a class="btn-link" :class="{ disabled: !scene.publishedRevision }"
                    :href="scene.publishedRevision ? debugHref(scene) : undefined">
                    <Icon name="code" :size="14" />联调
                  </a>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <CreateCaseDialog v-if="creating" :mode="creating" :existing="scenes.map(scene => scene.sceneId)"
      @close="creating = false" @created="created" />
  </main>
</template>

<style scoped>
.flow-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding: var(--s-2);
  margin-bottom: var(--s-4);
}

.flow-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding: var(--s-3);
}

.flow-item b {
  display: block;
  color: var(--c-fg);
  font-size: var(--fs-sm);
  font-weight: 600;
}

.flow-item small {
  display: block;
  color: var(--c-fg-4);
  font-size: 11px;
}

.flow-index {
  position: absolute;
  top: 6px;
  left: 8px;
  color: var(--c-fg-4);
  font: 600 10px var(--font-mono);
}

.flow-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--c-accent-soft);
  color: #f9a8d4;
  flex-shrink: 0;
}

.flow-arrow {
  position: absolute;
  right: -6px;
  color: var(--c-fg-4);
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--s-4);
  margin-bottom: var(--s-6);
}

.stat-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  padding: var(--s-4) var(--s-5);
}

.stat-card span {
  font-size: var(--fs-sm);
}

.stat-card strong {
  color: var(--c-fg);
  font-size: var(--fs-2xl);
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.stat-card svg {
  position: absolute;
  right: var(--s-5);
  top: var(--s-5);
  color: var(--c-fg-4);
}

.list-toolbar {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin-bottom: var(--s-4);
}

.search-box {
  width: 320px;
}

.search-box input {
  height: 36px;
  border-radius: var(--r-md);
  font-size: var(--fs-sm);
}

.case-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: var(--s-4);
}

.case-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: transform var(--t-med) var(--ease), border-color var(--t-med) var(--ease), box-shadow var(--t-med) var(--ease);
}

.case-card:hover {
  transform: translateY(-2px);
  border-color: rgba(236, 72, 153, .35);
  box-shadow: 0 16px 40px rgba(2, 6, 23, .5);
}

.case-cover {
  position: relative;
  display: grid;
  place-items: center;
  height: 128px;
  overflow: hidden;
  color: #fff;
  background: radial-gradient(120% 120% at 20% 10%, hsl(calc(var(--h) * 1deg) 70% 45% / .55), transparent 55%), radial-gradient(120% 120% at 90% 90%, rgba(168, 85, 247, .45), transparent 55%), #0f172a;
}

.cover-grid {
  position: absolute;
  inset: 0;
  background-image: linear-gradient(rgba(255, 255, 255, .06) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, .06) 1px, transparent 1px);
  background-size: 22px 22px;
  transform: perspective(300px) rotateX(55deg) translateY(30%) scale(1.6);
  transform-origin: bottom;
}

.cover-icon {
  position: relative;
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 16px;
  background: rgba(15, 23, 42, .55);
  border: 1px solid rgba(255, 255, 255, .15);
  backdrop-filter: blur(8px);
}

.cover-badges {
  position: absolute;
  top: var(--s-3);
  left: var(--s-3);
  display: flex;
  gap: 6px;
}

.cover-badges .pill {
  backdrop-filter: blur(8px);
}

.case-body {
  padding: var(--s-4) var(--s-4) var(--s-3);
}

.case-body h3 {
  margin: 0;
  font-size: var(--fs-lg);
}

.case-body p {
  margin: 2px 0 var(--s-3);
}

.case-meta {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  color: var(--c-fg-3);
  font-size: var(--fs-xs);
}

.case-meta span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.code-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  margin-top: var(--s-3);
  padding: 0 4px 0 var(--s-2);
  border: 1px dashed rgba(236, 72, 153, .35);
  border-radius: var(--r-md);
  background: rgba(236, 72, 153, .05);
}

.code-strip.off {
  border-color: var(--c-border-strong);
  background: transparent;
}

.code-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--c-fg-4);
  font-size: 11px;
  white-space: nowrap;
}

.code-value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #f9a8d4;
  font: 600 12px var(--font-mono);
  letter-spacing: .02em;
  user-select: all;
}

.code-strip button.sm {
  margin-left: auto;
  height: 24px;
}

.case-actions {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  border-top: 1px solid var(--c-border);
  margin-top: auto;
}

.btn-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 40px;
  padding: 0 var(--s-3);
  color: var(--c-fg-3);
  font-size: var(--fs-sm);
  font-weight: 500;
  transition: background var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}

.case-actions .btn-link+.btn-link {
  border-left: 1px solid var(--c-border);
}

.btn-link:hover {
  background: rgba(148, 163, 184, .06);
  color: var(--c-fg);
}

.btn-link.primary-link {
  color: #f9a8d4;
}

.btn-link.disabled {
  opacity: .4;
  pointer-events: none;
}

.table .btn-link {
  height: 30px;
  border-radius: var(--r-sm);
}

@media (max-width: 1100px) {
  .flow-strip {
    grid-template-columns: repeat(3, 1fr);
  }

  .stat-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>

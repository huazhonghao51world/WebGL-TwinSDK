<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { createAssetScene, uuid, type AssetVersion, type Bookmark, type ConversionJob, type Role } from '@twin/sdk';
import Icon from '../../shared/Icon.vue';
import { bytes, client, download, message, relativeTime } from '../../shared/ui';
import AssetPreview from './AssetPreview.vue';
import FeatureLibrary from './FeatureLibrary.vue';
import { caseHref, navigate } from './route';

const props = defineProps<{ role: Role; tab: 'models' | 'features' }>();
const assets = shallowRef<AssetVersion[]>([]);
const jobs = shallowRef<ConversionJob[]>([]);
const loading = ref(true);
const error = ref('');
const notice = ref('');
const query = ref('');
const importing = ref(false);
const showImport = ref(false);
const previewAsset = shallowRef<AssetVersion | null>(null);
const importFile = shallowRef<File | null>(null);
const importTextures = shallowRef<File[]>([]);
const importName = ref('');
const importAssetId = ref(`asset-${uuid().slice(0, 8)}`);
const importLicense = ref(false);
const importMode = ref<'auto' | 'metadata'>('auto');
const importUnit = ref<'m' | 'cm' | 'mm'>('cm');
const importUp = ref<'Y' | 'Z'>('Y');
const metadataText = ref('');
const importProgress = ref('');
let timer: ReturnType<typeof setInterval> | null = null;

async function refresh() {
  try {
    const [assetList, jobList] = await Promise.all([client.listAssets(), client.listJobs()]);
    assets.value = assetList; jobs.value = jobList; error.value = '';
  } catch (cause) { error.value = message(cause); }
  finally { loading.value = false; }
}
onMounted(() => { void refresh(); timer = setInterval(() => { if (jobs.value.some(job => job.status === 'queued' || job.status === 'running')) void refresh(); }, 1500); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });
const visible = computed(() => {
  const text = query.value.trim().toLowerCase();
  return assets.value.filter(asset => !text || `${asset.name} ${asset.assetId}`.toLowerCase().includes(text));
});
const activeJobs = computed(() => jobs.value.filter(job => job.status !== 'ready').slice(0, 8));
const sourceLabel = (asset: AssetVersion) => asset.report.synthetic ? ['合成样板', 'amber'] : asset.metadata.source.description.startsWith('DSL') ? ['DSL 交付', 'violet'] : ['导入', 'green'];
function pickFile(event: Event) {
  importFile.value = (event.target as HTMLInputElement).files?.[0] || null;
  importAssetId.value = `asset-${uuid().slice(0, 8)}`;
  importTextures.value = [];
  if (importFile.value && !importName.value) importName.value = importFile.value.name.replace(/\.[^.]+$/, '');
}
async function submitImport() {
  if (!importFile.value) return;
  importing.value = true; error.value = '';
  try {
    let job: ConversionJob;
    if (importMode.value === 'metadata') {
      if (!/\.glb$/i.test(importFile.value.name)) throw new Error('自定义元数据模式仅支持标准 GLB；FBX 请使用自动模式');
      job = await client.importAsset(importFile.value, JSON.parse(metadataText.value));
    } else {
      job = await client.importModel(importFile.value, {
        assetId: importAssetId.value, name: importName.value || importFile.value.name.replace(/\.[^.]+$/, ''), licenseAcknowledged: true,
      }, { textures: importTextures.value, fbxUnit: importUnit.value, fbxUpAxis: importUp.value, onProgress: stage => { importProgress.value = stage; } });
    }
    showImport.value = false;
    notice.value = `已提交导入任务 ${job.id.slice(0, 8)}，Worker 校验完成后出现在资产列表。`;
    importFile.value = null; importName.value = ''; importLicense.value = false; importProgress.value = '';
    await refresh();
  } catch (cause) { importProgress.value = ''; error.value = message(cause); }
  finally { importing.value = false; }
}
async function createCase(asset: AssetVersion, pose: Pick<Bookmark, 'position' | 'target'>) {
  try {
    const sceneId = `case-${uuid().slice(0, 8)}`;
    const scene = createAssetScene(asset, sceneId, `${asset.name} · 案例`);
    scene.bookmarks.push({ ...pose, id: 'initial-view', name: '资产总览' });
    await client.createScene(scene);
    previewAsset.value = null;
    navigate(caseHref(sceneId));
  } catch (cause) { error.value = message(cause); }
}
async function original(asset: AssetVersion) {
  try { const source = await client.downloadOriginal(asset.assetId, asset.assetRevision); download(source.filename, source.blob); }
  catch (cause) { error.value = message(cause); }
}
</script>

<template>
  <main class="page" data-testid="asset-library">
    <div class="page-inner">
      <section class="page-head">
        <div v-if="props.tab === 'features'">
          <!-- <span class="eyebrow">Assets · customApi</span> -->
          <h1>资产库</h1>
          <p>专属功能：在定制 SDK（代码仓 <code>@twin/custom-sdk</code>）中封装开发的案例专属函数，按来源案例归类，以「函数@版本」绑定复用到任意案例。</p>
        </div>
        <div v-else>
          <!-- <span class="eyebrow">Assets</span> -->
          <h1>资产库</h1>
          <p>经 Worker 校验的版本化模型。案例只引用固定版本，资产更新不会影响已发布案例。</p>
        </div>
        <button v-if="props.tab === 'models'" class="primary lg" data-testid="open-import" @click="showImport = true">
          <Icon name="upload" />导入 GLB / FBX
        </button>
      </section>
      <nav class="lib-tabs" aria-label="资产类型">
        <a href="#/assets" :class="{ on: props.tab === 'models' }" data-testid="tab-models">
          <Icon name="assets" :size="14" />模型资产
        </a>
        <a href="#/assets/features" :class="{ on: props.tab === 'features' }" data-testid="tab-features">
          <Icon name="zap" :size="14" />专属功能
        </a>
      </nav>
      <FeatureLibrary v-if="props.tab === 'features'" />
      <template v-else>
        <div v-if="error" class="error" role="alert" style="margin-bottom:16px">
          <Icon name="alert" />{{ error }}<button @click="error = ''">关闭</button>
        </div>
        <div v-if="notice" class="success" style="margin-bottom:16px">
          <Icon name="checkCircle" />{{ notice }}<button @click="notice = ''">关闭</button>
        </div>

        <section v-if="activeJobs.length" class="card card-pad" style="margin-bottom:16px">
          <div class="section-title">
            <h3>导入任务</h3><span class="small faint">失败任务不会创建空资产</span>
          </div>
          <div class="job-grid">
            <div v-for="job in activeJobs" :key="job.id" class="job">
              <span class="job-state" :class="job.status">{{ job.status }}</span>
              <b class="mono truncate">{{ job.assetId }}</b>
              <small>尝试 {{ job.attempts }} · {{ relativeTime(job.updatedAt) }}</small>
              <small v-if="job.error" style="color:#fda4af">{{ job.error.code }}: {{ job.error.message }}</small>
              <button v-if="job.status === 'failed' && job.attempts < 3" class="sm"
                @click="client.retryJob(job.id).then(refresh)">
                <Icon name="refresh" :size="12" />重试
              </button>
            </div>
          </div>
        </section>

        <section class="list-toolbar">
          <div class="input-icon" style="width:320px">
            <Icon name="search" /><input v-model="query" style="width:100%;height:36px" placeholder="搜索资产名称或 ID"
              aria-label="搜索资产" />
          </div>
          <span class="grow"></span>
          <span class="small faint">{{ visible.length }} 个资产版本</span>
          <button class="ghost icon" title="刷新" aria-label="刷新" @click="refresh">
            <Icon name="refresh" />
          </button>
        </section>
        <div class="card" style="overflow:auto">
          <table class="table">
            <thead>
              <tr>
                <th>资产</th>
                <th>来源</th>
                <th>三角面</th>
                <th>节点</th>
                <th>大小</th>
                <th>glTF 校验</th>
                <th>入库</th>
                <th style="text-align:right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="loading">
                <td colspan="8">
                  <div class="skeleton" style="height:20px"></div>
                </td>
              </tr>
              <tr v-for="asset in visible" :key="`${asset.assetId}@${asset.assetRevision}`">
                <td>
                  <div class="row"><span class="asset-glyph">
                      <Icon name="assets" :size="15" />
                    </span>
                    <div style="min-width:0"><b class="truncate"
                        style="display:block;color:var(--c-fg);font-weight:500;max-width:260px">{{ asset.name
                        }}</b><span class="mono faint small">{{ asset.assetId }} · {{ asset.assetRevision.slice(0, 12)
                        }}</span></div>
                  </div>
                </td>
                <td><span class="pill" :class="sourceLabel(asset)[1]">{{ sourceLabel(asset)[0] }}</span></td>
                <td class="mono small">{{ asset.report.triangles.toLocaleString() }}</td>
                <td class="mono small">{{ asset.report.mappedNodes }}</td>
                <td class="mono small">{{ bytes(asset.report.bytes) }}</td>
                <td class="small"><span :style="{ color: asset.report.validation.errors ? '#fcd34d' : '#6ee7b7' }">{{
                  asset.report.validation.errors ? `${asset.report.validation.errors} 项容忍` : '通过' }}</span></td>
                <td class="small">{{ relativeTime(asset.createdAt) }}</td>
                <td>
                  <div class="row" style="justify-content:flex-end;gap:4px">
                    <button class="sm" @click="previewAsset = asset">
                      <Icon name="eye" :size="12" />预览
                    </button>
                    <button class="ghost icon sm" title="下载元数据" aria-label="下载元数据"
                      @click="download(`${asset.assetId}.metadata.json`, asset.metadata)">
                      <Icon name="fileCode" :size="13" />
                    </button>
                    <button class="ghost icon sm" title="下载质检报告" aria-label="下载质检报告"
                      @click="download(`${asset.assetId}.report.json`, asset.report)">
                      <Icon name="shield" :size="13" />
                    </button>
                    <button v-if="asset.source" class="ghost icon sm" title="下载原件" aria-label="下载原件"
                      @click="original(asset)">
                      <Icon name="download" :size="13" />
                    </button>
                  </div>
                </td>
              </tr>
              <tr v-if="!loading && !visible.length">
                <td colspan="8">
                  <div class="empty-state"><span class="icon-wrap">
                      <Icon name="assets" :size="22" />
                    </span>
                    <h3>暂无资产</h3>
                    <p>导入 GLB / FBX，或在「案例中心」导入 DSL 场景包时自动入库。</p>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>

    <div v-if="showImport" class="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="import-title"
      @click.self="!importing && (showImport = false)">
      <section class="dialog">
        <header class="dialog-head">
          <div>
            <h2 id="import-title">导入模型</h2>
            <p>GLB 直接上传；FBX 在本机浏览器转换为 GLB 后上传原件与转换结果。合计不超过 500 MiB。</p>
          </div>
          <button class="ghost icon" aria-label="关闭" :disabled="importing" @click="showImport = false">
            <Icon name="x" />
          </button>
        </header>
        <div class="dialog-body">
          <label class="field">模型文件<input type="file" accept=".glb,.fbx" :disabled="importing" aria-label="模型"
              @change="pickFile" /></label>
          <div class="field"><span class="field-label">导入模式</span>
            <div class="segmented"><button :class="{ active: importMode === 'auto' }" :disabled="importing"
                @click="importMode = 'auto'">自动生成节点元数据</button><button :class="{ active: importMode === 'metadata' }"
                :disabled="importing" @click="importMode = 'metadata'">自定义元数据（GLB）</button></div>
          </div>
          <template v-if="importMode === 'auto'">
            <div class="row" style="gap:12px;align-items:flex-start">
              <label class="field grow">资产名称<input v-model="importName" :disabled="importing" placeholder="留空使用文件名"
                  aria-label="资产名称" /></label>
              <label class="field grow">资产 ID<input v-model="importAssetId" class="mono" :disabled="importing"
                  aria-label="资产 ID" /></label>
            </div>
            <template v-if="importFile?.name.toLowerCase().endsWith('.fbx')">
              <label class="field">FBX 贴图（缺失将阻断）<input type="file" multiple accept=".png,.jpg,.jpeg,.webp"
                  :disabled="importing"
                  @change="importTextures = Array.from(($event.target as HTMLInputElement).files || [])" /></label>
              <div class="row" style="gap:12px">
                <label class="field grow">源单位<select v-model="importUnit" :disabled="importing" aria-label="源单位">
                    <option value="cm">厘米 cm</option>
                    <option value="m">米 m</option>
                    <option value="mm">毫米 mm</option>
                  </select></label>
                <label class="field grow">源向上轴<select v-model="importUp" :disabled="importing" aria-label="源向上轴">
                    <option value="Y">Y</option>
                    <option value="Z">Z</option>
                  </select></label>
              </div>
            </template>
            <label class="check"><input v-model="importLicense" type="checkbox"
                :disabled="importing" />已有使用授权，并允许模型下发浏览器</label>
          </template>
          <template v-else>
            <label class="field">元数据 JSON 文件<input type="file" accept=".json"
                @change="($event.target as HTMLInputElement).files?.[0]?.text().then(text => { metadataText = text; })" /></label>
            <textarea v-model="metadataText" rows="7" aria-label="资产元数据 JSON"
              placeholder="粘贴符合交接契约的 metadata.json"></textarea>
          </template>
          <p v-if="importProgress" role="status" class="small muted" style="margin:12px 0 0"><span class="loader"
              style="vertical-align:middle;margin-right:8px"></span>{{ importProgress }}</p>
        </div>
        <footer class="dialog-foot">
          <button :disabled="importing" @click="showImport = false">取消</button>
          <button class="primary"
            :disabled="importing || !importFile || (importMode === 'auto' ? !importLicense : !metadataText)"
            @click="submitImport">
            <Icon name="upload" />提交导入任务
          </button>
        </footer>
      </section>
    </div>
    <AssetPreview v-if="previewAsset" :key="previewAsset.assetRevision" :asset="previewAsset" mode="library"
      @close="previewAsset = null" @background="pose => createCase(previewAsset!, pose)" />
  </main>
</template>

<style scoped>
.list-toolbar {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin-bottom: var(--s-4);
}

.lib-tabs {
  display: flex;
  gap: 4px;
  margin: -4px 0 var(--s-4);
  border-bottom: 1px solid var(--c-border);
}

.lib-tabs a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  margin-bottom: -1px;
  border-bottom: 2px solid transparent;
  color: var(--c-fg-3);
  font-size: var(--fs-sm);
  font-weight: 500;
  text-decoration: none;
}

.lib-tabs a:hover {
  color: var(--c-fg);
}

.lib-tabs a.on {
  color: var(--c-fg);
  border-bottom-color: var(--c-accent);
}

.asset-glyph {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: rgba(34, 211, 238, .1);
  color: #67e8f9;
  flex-shrink: 0;
}

.job-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: var(--s-2);
}

.job {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: var(--s-3);
  border: 1px solid var(--c-border);
  border-radius: var(--r-md);
  background: var(--c-canvas);
}

.job b {
  color: var(--c-fg);
  font-size: var(--fs-sm);
}

.job small {
  color: var(--c-fg-4);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.job button {
  align-self: flex-start;
  margin-top: 4px;
}
</style>

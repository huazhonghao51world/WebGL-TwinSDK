<script setup lang="ts">
import { computed, ref } from 'vue';
import { createAssetScene, type AssetVersion, type Bookmark, type TwinViewer } from '@twin/sdk';
import ViewerPane from '../../shared/ViewerPane.vue';
import Icon from '../../shared/Icon.vue';
import { bytes, message } from '../../shared/ui';

const props = withDefaults(defineProps<{ asset: AssetVersion; mode?: 'case' | 'library' }>(), { mode: 'case' });
const emit = defineEmits<{ close: []; place: []; background: [pose: Pick<Bookmark, 'position' | 'target'>] }>();
const document = computed(() => createAssetScene(props.asset, 'asset-preview'));
const ready = ref(false);
const confirmed = ref(false);
const dimensions = ref('');
const error = ref('');
let viewer: TwinViewer | null = null;
async function loaded(instance: TwinViewer) {
  viewer = instance;
  try {
    await instance.camera.focus(undefined, 0);
    const bounds = instance.scene.getBoundingBox(['model-root']);
    dimensions.value = bounds.map(box => `X ${box.size[0].toFixed(3)} × Y ${box.size[1].toFixed(3)} × Z ${box.size[2].toFixed(3)} m`).join('; ');
    ready.value = true;
  } catch (cause) { error.value = message(cause); }
}
function play(name: string) {
  try { viewer!.animations.playClip('model-root', name, { loop: true }); }
  catch (cause) { error.value = message(cause); }
}
</script>

<template>
  <div class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="资产预览" @keydown.esc="emit('close')" @click.self="emit('close')">
    <section class="dialog wide">
      <header class="dialog-head">
        <div><h2>{{ asset.name }}</h2><p class="mono">{{ asset.assetId }} · {{ asset.assetRevision }}</p></div>
        <button class="ghost icon" autofocus aria-label="关闭预览" @click="emit('close')"><Icon name="x" /></button>
      </header>
      <div class="dialog-body preview-body">
        <div class="preview-canvas scene-center"><ViewerPane :document="document" disable-test-hook @loaded="loaded" @error="error = message($event)" @disposed="viewer = null" /></div>
        <aside class="preview-side">
          <div class="section-label">质检报告</div>
          <dl class="key-value">
            <dt>包围盒</dt><dd class="mono small" data-testid="asset-preview-bounds">{{ ready ? dimensions : '加载中…' }}</dd>
            <dt>三角面</dt><dd class="mono">{{ asset.report.triangles.toLocaleString() }}</dd>
            <dt>网格 / 材质</dt><dd class="mono">{{ asset.report.meshes }} / {{ asset.report.materials }}</dd>
            <dt>节点映射</dt><dd class="mono">{{ asset.report.mappedNodes }} / {{ asset.report.nodes }}</dd>
            <dt>文件大小</dt><dd class="mono">{{ bytes(asset.report.bytes) }}</dd>
            <dt>glTF 校验</dt><dd class="mono">{{ asset.report.validation.errors }} 错误 · {{ asset.report.validation.warnings }} 警告</dd>
          </dl>
          <template v-if="asset.metadata.clips.length">
            <div class="section-label">原生动画</div>
            <div class="inline-actions"><button v-for="clip in asset.metadata.clips" :key="clip.name" class="sm" :disabled="!ready" @click="play(clip.name)"><Icon name="play" :size="11" />{{ clip.name }}</button></div>
          </template>
          <div class="section-label">提示</div>
          <ul class="warn-list"><li v-for="warning in asset.report.warnings" :key="warning">{{ warning }}</li></ul>
          <div v-if="error" class="error" role="alert"><Icon name="alert" />{{ error }}</div>
        </aside>
      </div>
      <footer class="dialog-foot">
        <label class="check" style="margin-right:auto"><input v-model="confirmed" type="checkbox" />已检查尺寸、朝向、材质与动画；自动节点不是业务 BOM</label>
        <button @click="emit('close')">取消</button>
        <button v-if="mode === 'case'" class="primary" :disabled="!ready || !confirmed" @click="emit('place')"><Icon name="plus" />放置到当前案例</button>
        <button v-else class="primary" :disabled="!ready || !confirmed" @click="emit('background', viewer!.camera.getPose())"><Icon name="cases" />以此资产新建案例</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.preview-body { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--s-5); }
.preview-canvas { height: 56vh; min-height: 360px; }
.preview-side { min-width: 0; max-height: 56vh; overflow: auto; }
.warn-list { margin: 0; padding-left: 18px; color: var(--c-fg-3); font-size: var(--fs-xs); line-height: 1.7; overflow-wrap: anywhere; }
</style>

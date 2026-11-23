<script setup lang="ts">
import { computed, ref } from 'vue';
import { createAssetScene, type AssetVersion, type NodeMetadata, type TwinViewer } from '@twin/sdk';
import ViewerPane from '../../shared/ViewerPane.vue';
import Icon from '../../shared/Icon.vue';
import { message } from '../../shared/ui';

const props = defineProps<{ asset: AssetVersion; nodeKey: string }>();
const emit = defineEmits<{ close: []; locate: [nodeKey: string] }>();
const document = computed(() => createAssetScene(props.asset, 'node-preview'));
const nodes = computed(() => props.asset.metadata.nodes);
const byKey = computed(() => new Map(nodes.value.map(node => [node.nodeKey, node])));
const node = computed(() => byKey.value.get(props.nodeKey) || null);
const children = computed(() => nodes.value.filter(item => item.parentKey === props.nodeKey));
const descendants = computed(() => {
  const keys = new Set([props.nodeKey]);
  let grew = true;
  while (grew) { grew = false; for (const item of nodes.value) if (item.parentKey && keys.has(item.parentKey) && !keys.has(item.nodeKey)) { keys.add(item.nodeKey); grew = true; } }
  return keys.size - 1;
});
const path = computed(() => {
  const chain: NodeMetadata[] = [];
  let current = node.value;
  while (current) { chain.unshift(current); current = current.parentKey ? byKey.value.get(current.parentKey) || null : null; }
  return chain;
});
const ready = ref(false);
const isolate = ref(true);
const error = ref('');
const pose = ref('');
let viewer: TwinViewer | null = null;

function hiddenRefs() {
  const ancestors = new Set(path.value.slice(0, -1).map(item => item.nodeKey));
  const chain = new Set(path.value.map(item => item.nodeKey));
  // Hide sibling branches along the ancestor chain only; the target and its whole subtree stay visible.
  return nodes.value.filter(item => !chain.has(item.nodeKey) && (item.parentKey === null || ancestors.has(item.parentKey)))
    .map(item => ({ entityId: 'model-root', nodeKey: item.nodeKey }));
}
async function apply() {
  if (!viewer) return;
  try {
    viewer.hierarchy.showAllNodes();
    if (isolate.value) viewer.hierarchy.setNodeVisible(hiddenRefs(), false);
    viewer.selection.set({ entityId: 'model-root', nodeKey: props.nodeKey }, 'preview');
    await viewer.camera.focus({ entityId: 'model-root', nodeKey: props.nodeKey }, 0);
  } catch (cause) { error.value = message(cause); }
}
async function loaded(instance: TwinViewer) {
  viewer = instance;
  await apply();
  try {
    const value = instance.diagnostics.getNodePose({ entityId: 'model-root', nodeKey: props.nodeKey });
    pose.value = value.position.map(item => item.toFixed(3)).join(', ');
  } catch { pose.value = '—'; }
  ready.value = true;
}
</script>

<template>
  <div class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="构件预览" data-testid="node-preview" @keydown.esc="emit('close')" @click.self="emit('close')">
    <section class="dialog wide">
      <header class="dialog-head">
        <div>
          <h2>{{ node?.name || nodeKey }}</h2>
          <p class="crumbs"><template v-for="(item, index) in path" :key="item.nodeKey"><span v-if="index" class="faint"> / </span><span :class="{ cur: item.nodeKey === nodeKey }">{{ item.name }}</span></template></p>
        </div>
        <button class="ghost icon" autofocus aria-label="关闭" @click="emit('close')"><Icon name="x" /></button>
      </header>
      <div class="dialog-body preview-body">
        <div class="preview-canvas scene-center"><ViewerPane :document="document" disable-test-hook @loaded="loaded" @error="error = message($event)" @disposed="viewer = null" /></div>
        <aside>
          <label class="check" style="margin-bottom:12px"><input v-model="isolate" type="checkbox" :disabled="!ready" @change="apply" />只显示该构件（隐藏其他分支）</label>
          <div class="section-label">构件信息</div>
          <dl class="key-value">
            <dt>节点键</dt><dd class="mono">{{ nodeKey }}</dd>
            <dt>glTF 名称</dt><dd class="mono">{{ node?.nodeName }}</dd>
            <dt>glTF 索引</dt><dd class="mono">#{{ node?.nodeIndex ?? '—' }}</dd>
            <dt>父节点</dt><dd class="mono">{{ node?.parentKey || '（根）' }}</dd>
            <dt>直接子级</dt><dd class="mono">{{ children.length }}</dd>
            <dt>全部下级</dt><dd class="mono">{{ descendants }}</dd>
            <dt>局部位置</dt><dd class="mono small">{{ ready ? pose : '加载中…' }}</dd>
            <dt>资产</dt><dd class="mono small">{{ asset.assetId }}</dd>
          </dl>
          <template v-if="children.length">
            <div class="section-label">子级（{{ children.length }}）</div>
            <ul class="child-list"><li v-for="child in children.slice(0, 30)" :key="child.nodeKey" class="truncate">{{ child.name }}</li></ul>
          </template>
          <div v-if="error" class="error" role="alert"><Icon name="alert" />{{ error }}</div>
        </aside>
      </div>
      <footer class="dialog-foot">
        <button @click="emit('close')">关闭</button>
        <button class="primary" @click="emit('locate', nodeKey)"><Icon name="target" />在场景中定位</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.preview-body { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--s-5); }
.preview-canvas { height: 56vh; min-height: 360px; }
aside { min-width: 0; max-height: 56vh; overflow: auto; }
.crumbs { font-size: var(--fs-xs); }
.crumbs .cur { color: #f9a8d4; }
.child-list { margin: 0; padding-left: 18px; color: var(--c-fg-3); font-size: var(--fs-xs); line-height: 1.8; }
</style>

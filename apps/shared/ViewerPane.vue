<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { createTwinViewer, TwinError, type SceneDocument, type TwinViewer } from '@twin/sdk';
import { client, message } from './ui';

const props = defineProps<{ document: SceneDocument | null; preserveCamera?: boolean; disableTestHook?: boolean; patchInPlace?: boolean }>();
const emit = defineEmits<{
  created: [viewer: TwinViewer];
  loaded: [viewer: TwinViewer];
  patched: [viewer: TwinViewer];
  disposed: [viewerId: string];
  error: [error: unknown];
}>();
const host = ref<HTMLElement>();
const loading = ref(false);
const progress = ref('');
const error = ref('');
let viewer: TwinViewer | null = null;
let unwatch: (() => void) | null = null;

onMounted(() => {
  try {
    viewer = createTwinViewer({ container: host.value!, assets: client.assets, pixelRatio: 1 });
    viewer.events.on('scene.progress', value => { progress.value = `${value.stage === 'download' ? '加载资产' : '解码资产'} ${value.completed} / ${value.total}`; });
    viewer.events.on('viewer.contextLost', () => { error.value = 'WebGL 上下文丢失。正在等待浏览器恢复；若持续失败，请重建视图。'; });
    viewer.events.on('viewer.contextRestored', () => { error.value = ''; });
    viewer.events.on('viewer.error', cause => { error.value = message(cause); emit('error', cause); });
    emit('created', viewer);
    if (import.meta.env.VITE_TEST_HOOKS === '1' && !props.disableTestHook) window.__twinP0 = { getViewer: () => viewer, createViewer: createTwinViewer, client };
    unwatch = watch(() => props.document, async (document, previous, onCleanup) => {
      if (!document || !viewer) return;
      const current = viewer;
      const sameScene = Boolean(props.patchInPlace && previous && previous.sceneId === document.sceneId && current.getState() === 'ready');
      if (sameScene && !loading.value) {
        try {
          if (current.scene.patch(document)) { emit('patched', current); return; }
        } catch (cause) { error.value = message(cause); emit('error', cause); return; }
      }
      const pose = props.preserveCamera && previous?.sceneId === document.sceneId && current.getState() === 'ready' ? current.camera.getPose() : null;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      loading.value = true;
      error.value = '';
      progress.value = '校验场景与资产版本';
      try {
        await current.scene.load(document, { signal: controller.signal, preserveRuntime: sameScene });
        if (!controller.signal.aborted) {
          if (pose) current.camera.setPose(pose);
          loading.value = false; emit('loaded', current);
        }
      } catch (cause) {
        if (controller.signal.aborted && cause instanceof TwinError && cause.code === 'E_OPERATION_CANCELLED') return;
        loading.value = false;
        error.value = message(cause);
        emit('error', cause);
      }
    }, { immediate: true });
  } catch (cause) { error.value = message(cause); emit('error', cause); }
});
onBeforeUnmount(() => {
  unwatch?.();
  if (viewer) {
    const id = viewer.viewerId;
    viewer.dispose();
    emit('disposed', id);
    viewer = null;
  }
});
</script>

<template>
  <div class="viewer-pane">
    <div ref="host" class="canvas-host" data-testid="canvas-host"></div>
    <div v-if="loading" class="viewer-overlay"><span class="loader"></span>{{ progress }}</div>
    <div v-if="error" class="viewer-error" role="alert">{{ error }}</div>
    <div v-if="!document && !error" class="viewer-overlay">选择已发布场景</div>
    <slot />
  </div>
</template>

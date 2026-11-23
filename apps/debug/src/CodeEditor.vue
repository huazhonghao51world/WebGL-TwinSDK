<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { EditorView, basicSetup } from 'codemirror';
import { keymap } from '@codemirror/view';
import { EditorState, Prec } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';

const model = defineModel<string>({ required: true });
const props = defineProps<{ readonly?: boolean }>();
const emit = defineEmits<{ run: [] }>();
const host = ref<HTMLElement>();
let view: EditorView | null = null;

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: model.value,
      extensions: [
        basicSetup,
        javascript(),
        oneDark,
        EditorView.lineWrapping,
        keymap.of([indentWithTab]),
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { emit('run'); return true; } }])),
        EditorState.tabSize.of(2),
        EditorState.readOnly.of(Boolean(props.readonly)),
        EditorView.updateListener.of(update => { if (update.docChanged) model.value = update.state.doc.toString(); }),
        EditorView.theme({
          '&': { height: '100%', fontSize: '13px', backgroundColor: '#0b1020' },
          '.cm-gutters': { backgroundColor: '#0b1020', borderRight: '1px solid #1e293b', color: '#475569' },
          '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'rgba(236, 72, 153, 0.06)' },
          '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'rgba(168, 85, 247, 0.28) !important' },
          '.cm-cursor': { borderLeftColor: '#f472b6' },
          '.cm-scroller': { fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace', lineHeight: '1.6' },
        }, { dark: true }),
      ],
    }),
  });
});
watch(model, value => {
  if (view && value !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
});
onBeforeUnmount(() => { view?.destroy(); view = null; });
</script>

<template><div ref="host" class="code-editor" data-testid="code"></div></template>

<style scoped>
.code-editor { height: 100%; min-height: 0; overflow: hidden; }
</style>

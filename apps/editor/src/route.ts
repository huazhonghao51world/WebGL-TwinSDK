import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

export type EditorRoute =
  | { name: 'cases' }
  | { name: 'case'; sceneId: string }
  | { name: 'assets'; tab: 'models' | 'features' }
  | { name: 'agent' };

export function parseRoute(hash: string): EditorRoute {
  const path = hash.replace(/^#/, '').split('?')[0];
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'cases' && parts[1]) return { name: 'case', sceneId: decodeURIComponent(parts[1]) };
  if (parts[0] === 'assets') return { name: 'assets', tab: parts[1] === 'features' ? 'features' : 'models' };
  if (parts[0] === 'agent') return { name: 'agent' };
  return { name: 'cases' };
}
export function navigate(path: string): void { location.hash = path; }
export const caseHref = (sceneId: string) => `#/cases/${encodeURIComponent(sceneId)}`;

export function useHashRoute() {
  const hash = ref(location.hash);
  const sync = () => { hash.value = location.hash; };
  onMounted(() => {
    if (!location.hash || location.hash === '#' || location.hash === '#/') history.replaceState(null, '', '#/cases');
    sync();
    window.addEventListener('hashchange', sync);
  });
  onBeforeUnmount(() => window.removeEventListener('hashchange', sync));
  return computed(() => parseRoute(hash.value));
}

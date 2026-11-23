import { createTwinViewer, TwinPlatformClient, TwinError, type TwinViewer } from '@twin/sdk';

const client = new TwinPlatformClient('/api');
const container = document.getElementById('viewer');
const form = document.getElementById('login');
const input = document.getElementById('key');
const status = document.getElementById('status');
if (!container || !(form instanceof HTMLFormElement) || !(input instanceof HTMLInputElement) || !status) {
  throw new Error('Required consumer elements are missing');
}
let viewer: TwinViewer | null = null;
form.addEventListener('submit', async event => {
  event.preventDefault();
  status.textContent = '加载中…';
  try {
    await client.login('admin', input.value.trim());
    input.value = '';
    viewer?.dispose();
    viewer = createTwinViewer({ container, assets: client.assets });
    const release = await client.release('line-a');
    await viewer.scene.load(release.document);
    viewer.events.on('entity.click', event => { status.textContent = event ? `${event.type} ${event.eid} / ${event.nodeKey || ''}` : '未选中实体'; });
    status.textContent = `已加载 ${release.revision}`;
  } catch (error) {
    status.textContent = error instanceof TwinError ? `${error.code}: ${error.message}` : String(error);
  }
});
window.addEventListener('pagehide', () => viewer?.dispose());

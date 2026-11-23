import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const [filename, unit, up] = process.argv.slice(2);
if (!filename || !['m', 'cm', 'mm'].includes(unit) || !['Y', 'Z'].includes(up)) {
  throw new Error('Usage: node scripts\\verify-model-import.mjs <licensed-model.fbx|glb> <m|cm|mm> <Y|Z>. Imports and publishes a new local scene.');
}
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(root, '.tooling', 'browsers');
const { chromium, expect } = await import('@playwright/test');
const keys = JSON.parse(await readFile(path.join(root, '.data', 'access-keys.json'), 'utf8'));
const browser = await chromium.launch({ args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1080 } });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:5186');
  await page.getByLabel('本机访问码').fill(keys.admin);
  await page.getByRole('button', { name: '进入工作区' }).click();
  await expect(page.getByTestId('editor-viewer-state')).toHaveText('ready', { timeout: 30000 });
  const id = `sample-${Date.now()}`;
  await page.getByRole('button', { name: '资产库', exact: true }).click();
  await page.getByLabel('模型', { exact: true }).setInputFiles(path.resolve(filename));
  await page.getByLabel('资产名称', { exact: true }).fill(`Chair sample ${id}`);
  await page.getByLabel('资产 ID', { exact: true }).fill(id);
  if (/\.fbx$/i.test(filename)) {
    await page.getByLabel('FBX 源单位').selectOption(unit);
    await page.getByLabel('FBX 源向上轴').selectOption(up);
  }
  await page.getByLabel('已有使用授权，并允许模型下发浏览器').check();
  await page.getByRole('button', { name: '提交导入任务' }).click();
  await expect.poll(async () => {
    const response = await page.request.get('http://127.0.0.1:5186/api/jobs');
    if (!response.ok()) throw new Error(`Jobs HTTP ${response.status()}`);
    const job = (await response.json()).find(item => item.assetId === id);
    if (job?.status === 'failed') throw new Error(job.error.message);
    return job?.status;
  }, { timeout: 60000 }).toBe('ready');
  const card = page.locator('.asset-card').filter({ has: page.getByRole('heading', { name: `Chair sample ${id}`, exact: true }) });
  await card.getByRole('button', { name: '预览 / 放置' }).click();
  const dialog = page.getByRole('dialog', { name: '资产预览' });
  await expect(dialog.getByTestId('asset-preview-bounds')).toContainText('X ', { timeout: 30000 });
  const bounds = await dialog.getByTestId('asset-preview-bounds').textContent();
  const output = path.join(root, 'artifacts', 'validation', id);
  await mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, 'preview.png') });
  // This is a technical smoke check, not a claim of human engineering/fidelity acceptance.
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '确认并新建底板场景' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByTestId('editor-viewer-state')).toHaveText('ready');
  await page.getByTestId('publish').click();
  await expect(page.getByTestId('studio-notice')).toContainText('发布成功', { timeout: 30000 });
  const link = page.getByRole('link', { name: '独立大屏验证此版本 ↗' }).first();
  const url = await link.getAttribute('href');
  if (!url) throw new Error('Missing published viewer URL');
  const assetsResponse = await page.request.get('http://127.0.0.1:5186/api/assets');
  const asset = (await assetsResponse.json()).find(item => item.assetId === id);
  if (!asset?.source || !asset.report.triangles) throw new Error('Missing model or source provenance');
  const originalResponse = await page.request.get(`http://127.0.0.1:5186/api/objects/${asset.source.originalHash}`);
  if (!originalResponse.ok() || !(await originalResponse.body()).equals(await readFile(filename))) throw new Error('Archived original differs from source');
  const viewer = await page.context().newPage();
  await viewer.goto(url);
  await expect(viewer.locator('canvas').first()).toBeVisible();
  await expect(viewer.getByTestId('viewer-state')).toHaveText('ready', { timeout: 30000 });
  await expect(viewer.getByTestId('device-model-root')).toBeEnabled();
  await viewer.screenshot({ path: path.join(output, 'published.png') });
  const result = { assetId: id, assetRevision: asset.assetRevision, url, bounds, report: asset.report, source: asset.source, humanFidelityAccepted: false };
  await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, evidence: output }, null, 2));
} finally { await browser.close(); }

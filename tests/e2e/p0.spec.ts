import { test, expect, type Page } from '@playwright/test';
import type { TwinViewer, TwinPlatformClient, createTwinViewer } from '@twin/sdk';

declare global {
  interface Window { __twinP0?: { getViewer: () => TwinViewer | null; client: TwinPlatformClient; createViewer: typeof createTwinViewer } }
}
const demo = 'http://127.0.0.1:5285';
const editor = 'http://127.0.0.1:5286';
async function login(page: Page, url = demo) {
  await page.goto(url);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
}

test('published model loads, tree and real canvas picking agree, and clipping blocks hidden hits', async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await login(page);
  await page.getByTestId('device-device-0001').click();
  await expect(page.getByTestId('selected-name')).toHaveText('Pump 1');
  await page.getByRole('button', { name: '总览', exact: true }).click();
  await page.waitForTimeout(650);
  await page.screenshot({ path: testInfo.outputPath('dashboard.png') });
  await page.evaluate(async () => {
    const viewer = window.__twinP0!.getViewer()!;
    await viewer.camera.focus({ entityId: 'device-0001', nodeKey: 'cover' }, 0);
  });
  const bounds = await page.getByTestId('canvas-host').boundingBox();
  await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await expect(page.getByTestId('selected-node')).toHaveText('cover');
  await page.evaluate(() => {
    const viewer = window.__twinP0!.getViewer()!;
    viewer.clipping.setPlane([1, 0, 0], -1000);
    viewer.selection.clear();
  });
  await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  expect(await page.evaluate(() => window.__twinP0!.getViewer()!.selection.get())).toBeNull();
  expect(pageErrors).toEqual([]);
});

test('100 entity transform updates under a parent group keep node poses and native GLB animation supports seek', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: '暂停数据', exact: true }).click();
  const result = await page.evaluate(async () => {
    const viewer = window.__twinP0!.getViewer()!;
    const document = viewer.scene.getDocument();
    document.entities.push({ entityId: 'parent-test', name: 'Parent', kind: 'group', parentId: null,
      transform: { position: [1, 0, 2], rotation: [0, 0.4, 0], scale: [1.2, 0.8, 1.4] },
      visible: true, renderMode: 'standard', material: {} });
    document.entities[0].parentId = 'parent-test';
    await viewer.scene.load(document);
    const ref = { entityId: 'device-0001', nodeKey: 'cover' };
    const before = viewer.diagnostics.getNodePose(ref);
    const [model] = viewer.scene.getByEids([ref.entityId]);
    const origin = model.getLocation();
    for (let i = 0; i < 100; i++) await model.setLocation(i % 2 ? origin : [origin[0] + 1, origin[1] + 0.5, origin[2]]);
    const after = viewer.diagnostics.getNodePose(ref);
    if (JSON.stringify(model.getLocation()) !== JSON.stringify(origin)) throw new Error('entity location drifted');
    const rotor = { entityId: ref.entityId, nodeKey: 'rotor' };
    const rest = viewer.diagnostics.getNodePose(rotor);
    viewer.animations.playClip(ref.entityId, 'RotorCycle', { loop: false });
    viewer.animations.pause();
    viewer.animations.seek(500);
    const animated = viewer.diagnostics.getNodePose(rotor);
    viewer.animations.stop();
    return { before, after, rest, animated, stopped: viewer.diagnostics.getNodePose(rotor) };
  });
  expect(result.after).toEqual(result.before);
  expect(result.animated.quaternion).not.toEqual(result.rest.quaternion);
  expect(result.stopped.quaternion).toEqual(result.rest.quaternion);
});

test('screen/world coordinates and ray measurement use actual model surfaces in metres', async ({ page }) => {
  await login(page);
  const distance = await page.evaluate(async () => {
    const viewer = window.__twinP0!.getViewer()!;
    await viewer.camera.focus({ entityId: 'device-0001', nodeKey: 'cover' }, 0);
    const first = viewer.coordinates.worldToScreen([-2.745, 0.8, -0.1]);
    const second = viewer.coordinates.worldToScreen([-2.745, 0.8, 0.1]);
    const hitA = viewer.picking.pick(first.x, first.y);
    const hitB = viewer.picking.pick(second.x, second.y);
    if (!hitA || !hitB) throw new Error('Expected two cover surface hits');
    return { metres: viewer.measurements.distance(hitA.position, hitB.position), first: hitA.ref, second: hitB.ref };
  });
  expect(distance.first.nodeKey).toBe('cover');
  expect(distance.second.nodeKey).toBe('cover');
  expect(distance.metres).toBeCloseTo(0.2, 4);
});

test('editor saves and publishes a version consumed by the independent dashboard', async ({ page, context }, testInfo) => {
  await login(page, `${editor}/#/cases/line-a`);
  await page.getByTestId('editor-device-0001').click();
  await page.getByTestId('entity-name').fill('P0 Published Pump');
  await page.getByTestId('apply-properties').click();
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
  await expect(page.getByTestId('draft-state')).toContainText('未保存修改');
  await page.getByTestId('save-draft').click();
  await expect(page.getByTestId('draft-state')).toContainText('已保存');
  await page.getByTestId('publish').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: '发布成功' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('editor.png') });
  const published = await page.evaluate(() => window.__twinP0!.client.release('line-a'));
  const business = await context.newPage();
  await login(business, `${demo}/?scene=line-a&revision=${published.revision}`);
  await business.getByTestId('device-device-0001').click();
  await expect(business.getByTestId('selected-name')).toHaveText('P0 Published Pump');
  expect(await business.evaluate(() => window.__twinP0!.getViewer()!.scene.getRevision())).toBe(published.revision);
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
  expect(await page.evaluate(() => window.__twinP0!.getViewer()!.scene.getByEids(['device-0001'])[0].entityName)).toBe('P0 Published Pump');
});

test('asset studio imports a GLB through HTTP, worker validation and the real draft viewer', async ({ page }) => {
  await login(page, `${editor}/#/cases/line-a`);
  const source = await page.evaluate(async () => (await window.__twinP0!.client.listAssets()).find(asset => asset.assetId === 'p0-pump')!);
  const binary = await page.request.get(`${editor}/api/objects/${source.contentHash}`);
  const metadata = { ...source.metadata, assetId: 'browser-imported-pump', name: 'Browser Imported Fixture' };
  await page.getByTestId('nav-assets').click();
  await page.getByTestId('open-import').click();
  await page.getByLabel('模型', { exact: true }).setInputFiles({ name: 'model.glb', mimeType: 'model/gltf-binary', buffer: await binary.body() });
  await page.getByRole('button', { name: '自定义元数据（GLB）', exact: true }).click();
  await page.getByLabel('资产元数据 JSON', { exact: true }).fill(JSON.stringify(metadata));
  await page.getByRole('button', { name: '提交导入任务', exact: true }).click();
  await expect(page.getByTestId('asset-library').locator('tr').filter({ hasText: 'Browser Imported Fixture' })).toBeVisible();
  await page.goto(`${editor}/#/cases/line-a`);
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
  await page.getByTestId('tab-assets').click();
  const tile = page.locator('.asset-tile').filter({ hasText: 'Browser Imported Fixture' });
  await tile.getByRole('button', { name: '预览放置', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '资产预览' });
  await expect(preview.getByTestId('asset-preview-bounds')).toContainText('X ');
  await preview.getByRole('checkbox').check();
  await preview.getByRole('button', { name: '放置到当前案例', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__twinP0!.getViewer()!.getState())).toBe('ready');
  expect(await page.evaluate(() => window.__twinP0!.getViewer()!.scene.getDocument().assets.some(asset => asset.assetId === 'browser-imported-pump'))).toBe(true);
  await page.getByTestId('save-draft').click();
  await expect(page.getByTestId('draft-state')).toContainText('已保存');
});

test('loading cancellation, multi-viewer isolation and repeated scene disposal preserve resource counts', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: '暂停数据', exact: true }).click();
  const result = await page.evaluate(async () => {
    const hooks = window.__twinP0!;
    const viewer = hooks.getViewer()!;
    const scene = viewer.scene.getDocument();
    const cancelled = viewer.scene.load(scene).then(() => 'unexpected success', error => error.code);
    const latest = viewer.scene.load(scene);
    const cancellationCode = await cancelled;
    await latest;
    const warm = viewer.diagnostics.getMetrics();
    for (let i = 0; i < 100; i++) { viewer.scene.unload(); await viewer.scene.load(scene); }
    const final = viewer.diagnostics.getMetrics();
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;right:0;bottom:0;width:240px;height:180px';
    document.body.append(host);
    const other = hooks.createViewer({ container: host, assets: hooks.client.assets });
    await other.scene.load(scene);
    other.selection.set({ entityId: 'device-0002' });
    other.dispose();
    host.remove();
    return { cancellationCode, warm: { geometries: warm.geometries, textures: warm.textures },
      final: { geometries: final.geometries, textures: final.textures }, remainingState: viewer.getState() };
  });
  expect(result.cancellationCode).toBe('E_OPERATION_CANCELLED');
  expect(result.final).toEqual(result.warm);
  expect(result.remainingState).toBe('ready');
});

test('instance benchmark really has 1000 devices, 10000 semantic nodes and 3000 markers at native 4K', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  await login(page, `${demo}/?scene=stress-lab`);
  await expect.poll(() => page.evaluate(() => window.__twinP0!.getViewer()!.diagnostics.getMetrics().annotations)).toBe(3000);
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.getByTestId('full-viewport').click();
  await expect(page.getByTestId('drawing-size')).toContainText('3840 × 2160');
  await page.waitForTimeout(2500);
  const metrics = await page.evaluate(() => window.__twinP0!.getViewer()!.diagnostics.getMetrics());
  expect(metrics.entities).toBe(1000);
  expect(metrics.parts).toBe(10000);
  expect(metrics.annotations).toBe(3000);
  expect(metrics.drawCalls).toBeLessThan(200);
  expect(metrics.coverings).toBeGreaterThan(0);
  expect(metrics.width).toBe(3840);
  expect(metrics.height).toBe(2160);
  await testInfo.attach('observed-metrics-not-hardware-acceptance', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
});

test('development servers do not expose local access keys through filesystem URLs', async ({ page }) => {
  await login(page);
  const result = await page.request.get(`${demo}/@fs/${process.env.TWIN_E2E_DATA_DIR!.replaceAll('\\', '/')}/access-keys.json`);
  expect(result.status()).toBe(403);
});

test('WebGL context loss and restore retain the scene revision and resume rendering', async ({ page }) => {
  await login(page);
  const result = await page.evaluate(async () => {
    const viewer = window.__twinP0!.getViewer()!;
    const revision = viewer.scene.getRevision();
    const canvas = document.querySelector('canvas')!;
    const extension = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('The test browser must expose WEBGL_lose_context');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Context restoration timed out')), 15000);
      viewer.events.once('viewer.contextLost', () => setTimeout(() => extension.restoreContext(), 200));
      viewer.events.once('viewer.contextRestored', () => {
        void viewer.whenFrameRendered().then(() => { clearTimeout(timer); resolve(); }, reject);
      });
      extension.loseContext();
    });
    return { state: viewer.getState(), revision, restoredRevision: viewer.scene.getRevision(), calls: viewer.diagnostics.getMetrics().drawCalls };
  });
  expect(result.state).toBe('ready');
  expect(result.restoredRevision).toBe(result.revision);
  expect(result.calls).toBeGreaterThan(0);
});

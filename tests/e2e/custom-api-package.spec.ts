import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import type { TwinViewer, TwinPlatformClient } from '@twin/sdk';

declare global {
  interface Window { __twinP0?: { getViewer: () => TwinViewer | null; client: TwinPlatformClient } }
}
const editor = 'http://127.0.0.1:5286';
const dist = path.resolve('../threejs-twin-research/customapi-template/dist');
async function login(page: Page, url: string) {
  await page.goto(url);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
}
async function runScript(page: Page, code: string) {
  await page.getByTestId('code').locator('.cm-content').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText(code);
  await page.getByTestId('wb-run').click();
  await expect(page.getByTestId('wb-run-meta')).toBeVisible();
  await expect(page.getByTestId('wb-run')).toBeEnabled({ timeout: 60000 });
}

test('scene-side customApi package uploads, runs against the live 3D scene, is undone on exit and delivered', async ({ page }, testInfo) => {
  test.setTimeout(240000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const consoleErrors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await login(page, `${editor}/#/cases/line-a`);
  const before = await page.evaluate(() => {
    const viewer = window.__twinP0!.getViewer()!;
    return { exposure: viewer.extensions.renderer.toneMappingExposure, background: (viewer.extensions.scene.background as { getHexString?: () => string } | null)?.getHexString?.() ?? null };
  });
  await page.getByTestId('open-debug').click();
  await page.getByTestId('wb-fn-package').setInputFiles(dist);
  await expect(page.getByTestId('wb-log')).toContainText(/已上传 tjsc-scene-kit@\d+\.\d+\.\d+/, { timeout: 60000 });
  await expect(page.getByTestId('wb-fn-setTimeOfDay')).toBeVisible();
  await expect(page.getByTestId('wb-fn-doc')).not.toContainText('没有可运行');

  await runScript(page, [
    "const time = await customApi.call('setTimeOfDay', { time: '10:30' });",
    "const lighting = await customApi.call('setLighting', { exposure: 1.1, shadows: true });",
    "const ao = await customApi.call('setAmbientOcclusion', { enabled: true });",
    "const materials = await customApi.call('enhanceMaterials');",
    "return { time, lighting, ao, materials, states: viewer.extensions.listStates() };",
  ].join('\n'));
  await expect(page.getByTestId('wb-run-meta')).toContainText('成功');
  await expect(page.getByTestId('wb-log')).toContainText('"time": "10:30"');
  const during = await page.evaluate(() => {
    const viewer = window.__twinP0!.getViewer()!;
    return { states: viewer.extensions.listStates(), environment: Boolean(viewer.extensions.scene.environment), sky: viewer.extensions.scene.getObjectByName('custom-api-environment') !== undefined };
  });
  expect(during).toMatchObject({ environment: true, sky: true });
  expect(during.states).toEqual(expect.arrayContaining(['tjsc.environment', 'tjsc.materials']));
  await page.waitForTimeout(800);
  await page.screenshot({ path: testInfo.outputPath('package-morning.png') });

  await runScript(page, [
    "await customApi.call('setAmbientOcclusion', { enabled: false });",
    "const bounds = viewer.extensions.getBounds();",
    "const walk = await customApi.call('startFirstPerson', { speed: 3, position: [bounds.max.x + 3, bounds.min.y, bounds.max.z + 3] });",
    "return { walk, camera: viewer.extensions.cameraControlledBy };",
  ].join('\n'));
  await expect(page.getByTestId('wb-run-meta')).toContainText('成功');
  await expect(page.getByTestId('wb-log')).toContainText('"camera": "first-person"');
  const start = await page.evaluate(() => window.__twinP0!.getViewer()!.extensions.camera.position.toArray());
  await page.locator('canvas').first().click({ position: { x: 200, y: 200 } });
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyW');
  const moved = await page.evaluate(() => window.__twinP0!.getViewer()!.extensions.camera.position.toArray());
  expect(consoleErrors.filter(text => text.includes('twin-extension'))).toEqual([]);
  expect(Math.hypot(moved[0] - start[0], moved[2] - start[2])).toBeGreaterThan(0.3);
  await page.screenshot({ path: testInfo.outputPath('package-first-person.png') });

  // Parts by nodeKey — the key selection / click events report (this was the reported failure).
  const nodeKey = await page.evaluate(async () => {
    const viewer = window.__twinP0!.getViewer()!;
    const entity = viewer.scene.getDocument().entities.find(item => item.assetRef)!;
    const asset = await window.__twinP0!.client.getAsset(entity.assetRef!.assetId, entity.assetRef!.assetRevision);
    return { entityId: entity.entityId, nodeKey: asset.metadata.nodes.find(node => node.parentKey)!.nodeKey };
  });
  await runScript(page, `return await customApi.call('setPartsVisible', { names: [${JSON.stringify(nodeKey.nodeKey)}], visible: false });`);
  await expect(page.getByTestId('wb-run-meta')).toContainText('成功');
  expect(await page.evaluate(() => window.__twinP0!.getViewer()!.hierarchy.getHiddenNodes())).toEqual(expect.arrayContaining([expect.objectContaining(nodeKey)]));

  await page.getByTestId('mode-edit').click();
  await expect.poll(() => page.evaluate(() => window.__twinP0!.getViewer()!.extensions.listStates().length)).toBe(0);
  const after = await page.evaluate(() => {
    const viewer = window.__twinP0!.getViewer()!;
    return {
      exposure: viewer.extensions.renderer.toneMappingExposure, camera: viewer.extensions.cameraControlledBy,
      background: (viewer.extensions.scene.background as { getHexString?: () => string } | null)?.getHexString?.() ?? null,
      sky: viewer.extensions.scene.getObjectByName('custom-api-environment') !== undefined,
    };
  });
  expect(after).toEqual({ ...before, camera: null, sky: false });

  await page.getByTestId('publish').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: '发布成功' })).toBeVisible();
  const code = (await page.evaluate(() => window.__twinP0!.client.listDeliveryCodes())).find(item => item.sceneId === 'line-a')!.code;
  const token = (await (await page.request.post(`${editor}/api/delivery/token`, { data: { code } })).json()).token;
  const delivered = await (await page.request.get(`${editor}/api/delivery/custom-apis`, { headers: { authorization: `Bearer ${token}` } })).json();
  const pkg = delivered.definitions.find((item: { name: string }) => item.name === 'setTimeOfDay');
  expect(pkg).toMatchObject({ origin: 'package', package: { packageId: 'tjsc-scene-kit' } });
  const object = await page.request.get(`${editor}/api/objects/${pkg.package.hash}`, { headers: { authorization: `Bearer ${token}` } });
  expect(object.status()).toBe(200);
  expect(pageErrors).toEqual([]);
});

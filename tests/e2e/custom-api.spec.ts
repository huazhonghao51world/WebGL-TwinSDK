import { test, expect, type Page } from '@playwright/test';
import type { TwinViewer, TwinPlatformClient } from '@twin/sdk';

declare global {
  interface Window { __twinP0?: { getViewer: () => TwinViewer | null; client: TwinPlatformClient } }
}
const editor = 'http://127.0.0.1:5286';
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

test('code-implemented customApi is bound in API debug, run on the live scene, frozen by publish, delivered and reused', async ({ page }, testInfo) => {
  test.setTimeout(180000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await login(page, `${editor}/#/cases/line-a`);
  await page.getByTestId('open-debug').click();
  await page.getByTestId('wb-fn-import').click();
  await page.getByTestId('reuse-pick-focusDevice').click();
  await page.getByTestId('reuse-submit').click();
  await expect(page.getByTestId('wb-fn-doc')).toContainText('pump.focus-device');
  await expect(page.getByTestId('code')).toContainText("customApi.call('focusDevice'");
  await page.getByTestId('wb-run').click();
  await expect(page.getByTestId('wb-run-meta')).toContainText('成功');
  expect(await page.evaluate(() => window.__twinP0!.getViewer()!.selection.get())).toMatchObject({ entityId: expect.stringMatching(/^device-/) });
  await page.screenshot({ path: testInfo.outputPath('custom-api-workbench.png') });

  await page.getByTestId('mode-edit').click();
  await expect(page.getByTestId('publish')).toBeEnabled();
  await page.getByTestId('publish').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: '发布成功' })).toBeVisible();
  const release = await page.evaluate(() => window.__twinP0!.client.release('line-a'));
  expect(release.customApis).toEqual(expect.arrayContaining([{ name: 'focusDevice', featureId: 'pump.focus-device', version: 1 }]));

  const code = (await page.evaluate(() => window.__twinP0!.client.listDeliveryCodes())).find(item => item.sceneId === 'line-a')!.code;
  const token = (await (await page.request.post(`${editor}/api/delivery/token`, { data: { code } })).json()).token;
  const delivered = await (await page.request.get(`${editor}/api/delivery/custom-apis`, { headers: { authorization: `Bearer ${token}` } })).json();
  expect(delivered.bindings).toEqual(expect.arrayContaining([{ name: 'focusDevice', featureId: 'pump.focus-device', version: 1 }]));

  await page.evaluate(async () => {
    const client = window.__twinP0!.client;
    const draft = await client.draft('line-a');
    await client.createScene({ ...draft.document, sceneId: 'reuse-target', name: 'Reuse target', sceneRevision: 'draft' });
  });
  await page.goto(`${editor}/#/assets/features`);
  await expect(page.getByTestId('feature-focusDevice')).toBeVisible();
  await page.getByTestId('reuse-focusDevice').click();
  await page.getByTestId('reuse-scene').selectOption('reuse-target');
  await page.getByTestId('reuse-name').fill('focusPump');
  await page.getByTestId('reuse-submit').click();
  await expect(page.getByTestId('feature-library')).toContainText('已将 focusPump@v1 绑定到案例');
  await page.screenshot({ path: testInfo.outputPath('feature-library.png') });
  const reused = await page.evaluate(async () => (await window.__twinP0!.client.customApis('reuse-target')).bindings);
  expect(reused).toEqual([{ name: 'focusPump', featureId: 'pump.focus-device', version: 1 }]);
  expect(pageErrors).toEqual([]);
});

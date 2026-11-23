import { test, expect, type Page } from '@playwright/test';
import type {} from '../../apps/debug/src/env.d';

const debug = 'http://127.0.0.1:5288';
async function open(page: Page, query = '') {
  await page.goto(`${debug}/${query}`);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinDebug?.isReady() ?? false)).toBe(true);
}

test('every catalog example runs on the pump-station case with the declared outcome and leaves no residue', async ({ page }, testInfo) => {
  test.setTimeout(300000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await open(page);
  const baseline = await page.evaluate(() => ({
    listeners: window.__twinDebug!.getViewer()!.diagnostics.getMetrics().listeners,
    document: JSON.stringify(window.__twinDebug!.getViewer()!.scene.getDocument()),
  }));
  const examples = await page.evaluate(() => window.__twinDebug!.examples());
  expect(examples.length).toBeGreaterThanOrEqual(60);
  const failures: string[] = [];
  for (const example of examples) {
    // DSL examples need a case imported from a scene-side DSL bundle; the pump fixture has no semantics.
    if (example.needsDsl) continue;
    const result = await page.evaluate(id => window.__twinDebug!.runExample(id), example.id);
    if (example.expectError ? result.ok || !result.code : !result.ok) failures.push(`${example.id}: ok=${result.ok} code=${result.code}`);
  }
  await page.screenshot({ path: testInfo.outputPath('debug-console.png') });
  expect(failures).toEqual([]);
  const actions = await page.evaluate(() => window.__twinDebug!.cleanup());
  expect(actions).toContain('camera.stop');
  const after = await page.evaluate(() => {
    const viewer = window.__twinDebug!.getViewer()!;
    return {
      listeners: viewer.diagnostics.getMetrics().listeners,
      document: JSON.stringify(viewer.scene.getDocument()),
      annotations: viewer.diagnostics.getMetrics().annotations,
      animation: viewer.animations.getState().kind,
      selection: viewer.selection.get(),
      coverings: viewer.diagnostics.getMetrics().coverings,
      entityListeners: viewer.diagnostics.getMetrics().entityListeners,
      outlineGroups: viewer.diagnostics.getMetrics().outlineGroups,
      locked: viewer.scene.getByTypes(['Static']).filter(model => model.bLocked).length,
    };
  });
  expect(after).toEqual({ listeners: baseline.listeners, document: baseline.document, annotations: 0, animation: 'none', selection: null, coverings: 0, entityListeners: 0, outlineGroups: 0, locked: 0 });
  await expect(page.getByTestId('overlay')).toBeEmpty();
  expect(pageErrors).toEqual([]);
});

test('UI run shows result, timing and live events; reset restores a mutated case', async ({ page }) => {
  await open(page, '?case=pump&api=selection.set');
  await page.getByTestId('events-tab').click();
  await page.getByTestId('run').click();
  await expect(page.getByTestId('run-meta')).toContainText('成功');
  await expect(page.getByTestId('events')).toContainText('selection.changed');
  await page.getByRole('button', { name: /回调日志/ }).click();

  await page.getByTestId('example-static.delete').click();
  await page.getByTestId('run').click();
  await expect(page.getByTestId('run')).toHaveText(/^运行/);
  await expect(page.getByTestId('log')).toContainText('device-0003');
  await expect.poll(() => page.evaluate(() => { try { return window.__twinDebug!.getViewer()!.scene.getByTypes(['Static']).length; } catch { return -1; } })).toBe(3);
  await page.getByTestId('reset-case').click();
  await expect.poll(() => page.evaluate(() => { try { return window.__twinDebug!.getViewer()!.scene.getByTypes(['Static']).length; } catch { return -1; } })).toBe(4);

  await page.getByTestId('example-platform.error').click();
  await page.getByTestId('run').click();
  await expect(page.getByTestId('run-meta')).toContainText('失败');
  await expect(page.getByTestId('run-meta')).toContainText('请求');
  await expect(page.getByTestId('log')).toContainText('E_NOT_FOUND');
});

test('empty case loads, accepts runtime entities and switches back to a published scene', async ({ page }) => {
  await open(page, '?case=empty');
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.scene.getByTypes(['Static']).length)).toBe(0);
  const added = await page.evaluate(() => window.__twinDebug!.runExample('static.add'));
  expect(added.ok).toBe(true);
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.scene.getByTypes(['Static']).map(entity => entity.customId))).toEqual(['pump-new']);
  await page.getByTestId('case-select').selectOption('scene:stress-lab');
  await page.getByTestId('load-case').click();
  await expect(page.getByTestId('case-status')).toContainText('stress-lab', { timeout: 60000 });
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.scene.getByTypes(['Static']).length)).toBe(1000);
});

test('layout puts the scene in the middle, highlights code, resizes panes and mirrors output to the browser console', async ({ page }) => {
  const consoleLines: string[] = [];
  page.on('console', msg => consoleLines.push(msg.text()));
  await open(page, '?case=pump&api=selection.set');
  const stage = await page.locator('.stage').boundingBox();
  const editor = await page.getByTestId('code').boundingBox();
  const catalog = await page.locator('.catalog').boundingBox();
  expect(catalog!.x).toBeLessThan(stage!.x);
  expect(stage!.x).toBeLessThan(editor!.x);
  const colors = await page.getByTestId('code').locator('.cm-content span').evaluateAll(spans => new Set(spans.map(span => getComputedStyle(span).color)).size);
  expect(colors).toBeGreaterThanOrEqual(3);

  const handle = (await page.getByTestId('split-right').boundingBox())!;
  const before = (await page.locator('.side').boundingBox())!.width;
  await page.mouse.move(handle.x + 2, handle.y + 200);
  await page.mouse.down();
  await page.mouse.move(handle.x - 120, handle.y + 200, { steps: 5 });
  await page.mouse.up();
  expect((await page.locator('.side').boundingBox())!.width).toBeGreaterThan(before + 100);
  const split = (await page.getByTestId('split-editor').boundingBox())!;
  const editorHeight = (await page.locator('.editor').boundingBox())!.height;
  await page.mouse.move(split.x + 50, split.y + 2);
  await page.mouse.down();
  await page.mouse.move(split.x + 50, split.y - 120, { steps: 5 });
  await page.mouse.up();
  expect((await page.locator('.editor').boundingBox())!.height).toBeLessThan(editorHeight - 80);

  await page.getByTestId('code').locator('.cm-content').click();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByTestId('run-meta')).toContainText('成功');
  await expect.poll(() => consoleLines.some(line => line.includes('[twin-debug:result]'))).toBe(true);
  expect(consoleLines.some(line => line.includes('[twin-sdk:event] selection.changed'))).toBe(true);
});
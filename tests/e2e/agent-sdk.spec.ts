import { test, expect } from '@playwright/test';
import type {} from '../../apps/debug/src/env.d';

const debug = 'http://127.0.0.1:5288';

// Public read APIs used by the scene AI agent (colour search, animation clips) must work on the batched renderer.
test('scene.getRenderedColors / getClipNames report the case colours and clips of batched models', async ({ page }) => {
  await page.goto(`${debug}/?case=pump`);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinDebug?.isReady() ?? false)).toBe(true);
  const result = await page.evaluate(() => {
    const viewer = window.__twinDebug!.getViewer()!;
    const models = viewer.scene.getDocument().entities.filter(entity => entity.kind === 'model');
    return models.map(entity => ({
      id: entity.entityId,
      override: entity.material.color || null,
      colors: viewer.scene.getRenderedColors(entity.entityId),
      clips: viewer.scene.getClipNames(entity.entityId),
    }));
  });
  expect(result.length).toBeGreaterThan(0);
  for (const model of result) {
    expect(model.colors.length, `${model.id} colours`).toBeGreaterThan(0);
    // The case document's colour override is the device's own colour, even though batching renders it per instance.
    if (model.override) expect(model.colors).toEqual([{ color: model.override.toLowerCase().slice(0, 7), weight: expect.any(Number) }]);
  }
  expect(result.some(model => model.clips.length > 0)).toBe(true);
  // Highlight styles are transient and must not change the reported colour.
  const before = result[0].colors;
  const after = await page.evaluate(id => {
    const viewer = window.__twinDebug!.getViewer()!;
    viewer.scene.setEntityHighlight({ entities: [id], bHighlight: true, color: 'ff00ffff' });
    const colors = viewer.scene.getRenderedColors(id);
    viewer.scene.setEntityHighlight({ entities: [id], bHighlight: false });
    return colors;
  }, result[0].id);
  expect(after).toEqual(before);
});

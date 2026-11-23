import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import type {} from '../../apps/debug/src/env.d';

const debug = 'http://127.0.0.1:5288';
const fixture = path.resolve('tests/fixtures/vtk/bracket_stress.vtk').replace(/\\/g, '/');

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

test('Vtk catalog examples run with the declared outcome and leave no coverings', async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await open(page, '?case=empty');
  const ids = (await page.evaluate(() => window.__twinDebug!.examples())).filter(example => example.id.startsWith('vtk.'));
  expect(ids.map(example => example.id)).toEqual(['vtk.add', 'vtk.field', 'vtk.sample', 'vtk.frames', 'vtk.error', 'vtk.volume']);
  for (const example of ids) {
    const result = await page.evaluate(id => window.__twinDebug!.runExample(id), example.id);
    expect(example.expectError ? !result.ok && result.code : result.ok, `${example.id}: ${JSON.stringify(result)}`).toBeTruthy();
    if (example.id === 'vtk.field') await page.screenshot({ path: testInfo.outputPath('vtk-field.png') });
    if (example.id === 'vtk.volume') {
      const info = await page.evaluate(() => (window.__twinDebug!.getViewer()!.scene.getByTypes(['Vtk'])[0] as any).getInfo().volume);
      expect(info).toMatchObject({ samples: 4961, particles: 8000, maxSpeed: expect.any(Number) });
      expect(info.points).toBeGreaterThan(1000);
      await page.waitForTimeout(500);
      await page.screenshot({ path: testInfo.outputPath('vtk-volume.png') });
    }
  }
  expect(await page.evaluate(() => window.__twinDebug!.examplesWithoutDocs().filter(id => id.startsWith('vtk.')))).toEqual([]);
  await page.evaluate(() => window.__twinDebug!.cleanup());
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.diagnostics.getMetrics().coverings)).toBe(0);
  expect(pageErrors).toEqual([]);
});

test('Vtk loads file:// sources through the platform whitelist, renders a legend and samples values', async ({ page }, testInfo) => {
  await open(page, '?case=empty');
  const result = await page.evaluate(async file => {
    const viewer = window.__twinDebug!.getViewer()!;
    const [vtk] = await viewer.scene.add([{ type: 'Vtk', source: { url: `file:///${file}` }, placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' }, vtkStyle: { field: 'mises' } }]) as any[];
    await viewer.camera.focus(vtk, 0);
    await viewer.whenFrameRendered?.();
    const info = vtk.getInfo();
    const box = viewer.scene.getBoundingBox([vtk])[0];
    const sample = vtk.sample([0, 0.1, 0]);
    let denied = '';
    try { await viewer.scene.add([{ type: 'Vtk', source: { url: 'file:///C:/Windows/win.ini' } }]); } catch (error) { denied = (error as { code?: string }).code || String(error); }
    const legend = document.querySelector('.twin-vtk-legend') as HTMLElement | null;
    return {
      info: { state: info.state, field: info.field, frameCount: info.frameCount, parts: info.parts, range: info.range },
      fields: vtk.getFields().length,
      box, sample: sample && { part: sample.part, keys: Object.keys(sample.values).length, mises: sample.values.mises },
      denied, legend: legend ? { visible: legend.style.display !== 'none', text: legend.innerText } : null,
      coverings: viewer.diagnostics.getMetrics().coverings,
    };
  }, fixture);
  await page.screenshot({ path: testInfo.outputPath('vtk-file.png') });
  expect(result.info.state).toBe('ready');
  expect(result.info.field).toBe('mises');
  expect(result.info.frameCount).toBe(1);
  expect(result.info.parts[0].triangles).toBeGreaterThan(100);
  expect(result.info.range![1]).toBeGreaterThan(result.info.range![0]);
  expect(result.fields).toBe(14);
  // 2.78 m × 3.55 m × 0.57 m after mm → m and Z-up → Y-up, bottom centred on the origin.
  const size = [0, 1, 2].map(i => result.box.max[i] - result.box.min[i]);
  expect(size[0]).toBeCloseTo(2.776, 2);
  expect(size[1]).toBeCloseTo(0.568, 2);
  expect(size[2]).toBeCloseTo(3.548, 2);
  expect(result.box.min[1]).toBeCloseTo(0, 3);
  expect(result.sample!.keys).toBe(14);
  expect(result.sample!.mises).toBeGreaterThan(0);
  expect(result.denied).toBe('E_PERMISSION_DENIED');
  expect(result.legend!.visible).toBe(true);
  expect(result.legend!.text).toContain('mises');
  expect(result.coverings).toBe(1);
});

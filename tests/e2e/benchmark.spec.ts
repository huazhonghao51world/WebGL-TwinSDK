import { test, expect } from '@playwright/test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import path from 'node:path';
import type { TwinViewer } from '@twin/sdk';

test('performance measurements with dashboard panels, business data mapped to entities and deterministic camera movement', async ({ page, browser }) => {
  test.skip(process.env.TWIN_BENCHMARK !== '1', 'Opt-in performance measurement; use npm run test:benchmark');
  const seconds = Number(process.env.TWIN_BENCHMARK_SECONDS || 60);
  const repeats = Number(process.env.TWIN_BENCHMARK_REPEATS || 5);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 600 || !Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
    throw new Error('Benchmark seconds must be 5..600; repeats must be 1..10');
  }
  test.setTimeout((seconds * 2 * repeats + repeats * 10 + 120) * 1000);
  async function fingerprint() {
    const files = ['package-lock.json', 'apps/demo/src/Dashboard.vue', 'apps/demo/src/simulator.ts', 'apps/shared/ViewerPane.vue', 'apps/shared/styles.css'];
    for (const module of ['contracts', 'runtime', 'sdk']) {
      const directory = path.join('packages', module, 'dist');
      for (const file of await readdir(directory)) if (file.endsWith('.js')) files.push(path.join(directory, file));
    }
    const hashes: Record<string, string> = {};
    for (const file of files.sort()) hashes[file] = createHash('sha256').update(await readFile(file)).digest('hex');
    return hashes;
  }
  const buildFingerprint = await fingerprint();
  await page.goto('http://127.0.0.1:5285/?scene=stress-lab');
  await page.getByLabel('用户名').fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
  await page.evaluate(() => window.__twinP0!.getViewer()!.selection.set({ entityId: 'device-0001' }, 'benchmark'));
  await page.getByTestId('full-viewport').click();
  const graphics = await page.evaluate(() => {
    const context = document.querySelector('canvas')!.getContext('webgl2')!;
    const debug = context.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: String(context.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : context.RENDERER)),
      vendor: String(context.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : context.VENDOR)),
      version: String(context.getParameter(context.VERSION)),
      unmasked: Boolean(debug),
    };
  });
  if (process.env.TWIN_GPU_MODE === 'hardware') {
    expect(graphics.unmasked, 'Hardware mode must identify the actual renderer').toBe(true);
    expect(graphics.renderer).not.toMatch(/SwiftShader|llvmpipe|software/i);
  }
  const measurements: Array<{ width: number; height: number; run: number; elapsedMs: number; receivedPerSecond: number; metrics: ReturnType<TwinViewer['diagnostics']['getMetrics']>; tourError: string | null }> = [];
  for (const [width, height] of [[1920, 1080], [3840, 2160]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => window.__twinP0!.getViewer()!.diagnostics.getMetrics().width)).toBe(width);
    await page.waitForTimeout(2000);
    for (let run = 1; run <= repeats; run++) {
      const result = await page.evaluate(async duration => {
        const viewer = window.__twinP0!.getViewer()!;
        viewer.diagnostics.reset();
        const start = performance.now();
        let stopped = false;
        let tourError: string | null = null;
        const positions: Array<[number, number, number]> = [[58, 48, 62], [-62, 46, 58], [-58, 42, -62], [62, 48, -58]];
        const tour = (async () => {
          while (!stopped) for (const position of positions) {
            if (stopped) break;
            try { await viewer.camera.flyTo({ id: 'benchmark', name: 'Benchmark', position, target: [0, 0.7, 0] }, 2000); }
            catch (error) { if (!stopped) { tourError = String(error); stopped = true; } }
          }
        })();
        await new Promise(resolve => setTimeout(resolve, duration * 1000));
        stopped = true;
        viewer.camera.stop();
        await tour;
        const elapsedMs = performance.now() - start;
        const metrics = viewer.diagnostics.getMetrics();
        const businessPointsPerSecond = Number(document.querySelector('[data-testid="sample-rate"]')?.textContent?.replace(/,/g, '') || 0);
        return { elapsedMs, businessPointsPerSecond, metrics, tourError };
      }, seconds);
      measurements.push({ width, height, run, ...result });
      expect(result.metrics.entities).toBe(1000);
      expect(result.metrics.parts).toBe(10000);
      expect(result.metrics.annotations).toBe(3000);
      expect(result.tourError).toBeNull();
    }
  }
  const report = {
    generatedAt: new Date().toISOString(), source: 'synthetic P0 fixtures, not real-asset or target-hardware acceptance',
    browser: browser.version(), node: process.version, cpu: cpus()[0]?.model || 'unavailable',
    memoryGiB: totalmem() / 1024 ** 3, graphics, secondsPerRun: seconds, repeatsPerResolution: repeats,
    requestedGpuMode: process.env.TWIN_GPU_MODE || 'software',
    conditions: 'Native canvas pixels with all dashboard panels, selected-device chart, 3000 markers, 1000-device simulated business feed mapped to POI/highlight entities and a repeated four-position camera path.',
    measurements,
    buildFingerprint,
  };
  expect(await fingerprint(), 'Measured implementation must not change during a benchmark').toEqual(buildFingerprint);
  const directory = path.resolve('artifacts', 'validation');
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, `benchmark-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.json`);
  await writeFile(filename, JSON.stringify(report, null, 2));
  console.log(`Benchmark evidence saved to ${filename}`);
});

// Pixel comparison of two @twin/web-sdk ESM bundles on the same deterministic scene (hardware GPU).
// Usage: node scripts/visual-compare.mjs <baseline-dist-dir> [out-dir]
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(root, '.tooling', 'browsers');
const { chromium } = await import('@playwright/test');
const baseline = path.resolve(process.argv[2] || '');
const out = path.resolve(process.argv[3] || path.join(root, 'artifacts', 'visual-compare'));
if (!process.argv[2]) throw new Error('Pass the directory of the baseline web-sdk dist');
const fsUrl = file => `/@fs/${file.replaceAll('\\', '/')}`;
const current = fsUrl(path.join(root, 'packages', 'web-sdk', 'dist', 'twin-web-sdk.esm.js'));
const old = fsUrl(path.join(baseline, 'twin-web-sdk.esm.js'));

const server = await createServer({ root: path.join(root, 'tests', 'perf'), configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 5298, strictPort: true, fs: { allow: [root, baseline] } } });
await server.listen();
const browser = await chromium.launch({ headless: false, args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] });
await mkdir(out, { recursive: true });
const rows = [];
try {
  for (const [name, a, b, extra] of [
    ['noise floor: baseline vs baseline (models + outline + POI)', old, old, 'pois=1&outline=1'],
    ['models only', old, current, ''],
    ['models + outline', old, current, 'outline=1'],
    ['models + outline + 2D/3D POI', old, current, 'pois=1&outline=1'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1440 } });
    page.on('pageerror', error => console.error('pageerror', error.message));
    await page.goto(`http://127.0.0.1:5298/compare.html?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}&${extra}`);
    await page.waitForFunction(() => window.__compare, null, { timeout: 300000 });
    const result = await page.evaluate(() => window.__compare);
    if (result.error) throw new Error(result.error);
    const slug = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
    for (const key of ['a', 'b', 'diff']) await writeFile(path.join(out, `${slug}.${key}.png`), Buffer.from(result[key].split(',')[1], 'base64'));
    rows.push({
      case: name, meanAbs: +result.meanAbs.toFixed(3), 'px>2 %': +result.pctOver2.toFixed(3), 'px>8 %': +result.pctOver8.toFixed(3),
      'px>32 %': +result.pctOver32.toFixed(3), maxDiff: result.maxDiff,
      drawCalls: result.metrics.map(m => m.drawCalls).join(' -> '), textures: result.metrics.map(m => m.textures).join(' -> '),
    });
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.table(rows);
console.log(`images: ${out}`);

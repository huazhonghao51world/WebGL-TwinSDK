// Hardware-GPU stress run of tests/perf against the built @twin/runtime dist.
// Usage: node scripts/perf-lab.mjs [seconds]   (run `npx tsc -b` first)
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(root, '.tooling', 'browsers');
const { chromium } = await import('@playwright/test');
const seconds = Number(process.argv[2] || 10);
const scenarios = [
  { name: '5M tris / 8000 meshes, orbit', query: 'meshes=8000&tris=5000000&pois=0', hover: false },
  { name: '5M tris / 8000 meshes, orbit + hover', query: 'meshes=8000&tris=5000000&pois=0', hover: true },
  { name: '5M tris, 8000 unique materials (CAD export), orbit + hover', query: 'meshes=8000&tris=5000000&pois=0&unique=1', hover: true },
  { name: '10k POI, orbit + hover', query: 'meshes=200&tris=200000&pois=10000', hover: true },
  { name: '5M tris + 10k POI, orbit + hover', query: 'meshes=8000&tris=5000000&pois=10000', hover: true },
  { name: '5M tris + 10k POI + 6 blur panels', query: 'meshes=8000&tris=5000000&pois=10000&glass=6', hover: true },
  { name: '20M tris (4 x 5M, 32000 meshes), orbit + hover', query: 'meshes=8000&tris=5000000&pois=0&copies=4', hover: true },
];
const only = process.env.PERF_ONLY ? process.env.PERF_ONLY.split(',').map(Number) : null;

const server = await createServer({ root: path.join(root, 'tests', 'perf'), configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 5299, strictPort: true, fs: { allow: [root] } } });
await server.listen();
const browser = await chromium.launch({
  headless: false,
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', // Uncapped so the numbers show real headroom instead of the monitor refresh rate.
    '--disable-gpu-vsync', '--disable-frame-rate-limit', '--window-size=1920,1080'],
});
const results = [];
try {
  for (const [index, scenario] of scenarios.entries()) {
    if (only && !only.includes(index)) continue;
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on('pageerror', error => console.error('pageerror', error.message));
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) console.error(`console.${message.type()}`, message.text().slice(0, 400)); });
    await page.goto(`http://127.0.0.1:5299/?${scenario.query}`);
    await page.waitForFunction(() => window.__perf?.ready || window.__perf?.error, null, { timeout: 600000 });
    const error = await page.evaluate(() => window.__perf.error);
    if (error) { console.error(`scenario failed: ${scenario.name}\n${error}`); results.push({ scenario: scenario.name, fps: 'FAILED' }); await page.close(); continue; }
    const setup = await page.evaluate(() => window.__perf.setup);
    await page.evaluate(() => window.__perf.run(2, false));
    const profiler = process.env.PERF_PROFILE ? await page.context().newCDPSession(page) : null;
    if (profiler) { await profiler.send('Profiler.enable'); await profiler.send('Profiler.setSamplingInterval', { interval: 200 }); await profiler.send('Profiler.start'); }
    const sample = await page.evaluate(([s, h]) => window.__perf.run(s, h), [seconds, scenario.hover]);
    if (profiler) {
      const { profile } = await profiler.send('Profiler.stop');
      const self = new Map();
      const byId = new Map(profile.nodes.map(node => [node.id, node]));
      const counts = new Map();
      for (const id of profile.samples) counts.set(id, (counts.get(id) || 0) + 1);
      for (const [id, count] of counts) {
        const { functionName, url, lineNumber } = byId.get(id).callFrame;
        const key = `${functionName || '(anon)'} ${url.split('/').pop()}:${lineNumber + 1}`;
        self.set(key, (self.get(key) || 0) + count);
      }
      const total = profile.samples.length;
      console.log(`--- top self time (${scenario.name})`);
      for (const [key, count] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`${(count / total * 100).toFixed(1).padStart(5)}%  ${key}`);
    }
    const gpu = await page.evaluate(() => {
      const gl = document.querySelector('canvas').getContext('webgl2');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    });
    const row = { scenario: scenario.name, gpu, ...setup, ...sample };
    for (const key of Object.keys(row)) if (typeof row[key] === 'number') row[key] = Math.round(row[key] * 10) / 10;
    console.log(JSON.stringify(row));
    results.push(row);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.table(results.map(({ scenario, fps, p95, p99, worst, gpuMs, renderCpuMs, drawCalls, triangles, longTasks, loadMs, poiMs }) => ({ scenario, fps, p95, p99, worst, gpuMs, renderCpuMs, drawCalls, triangles, longTasks, loadMs, poiMs })));


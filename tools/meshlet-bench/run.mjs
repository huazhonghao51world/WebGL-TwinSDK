// 对照测试执行器：node tools/meshlet-bench/run.mjs [--label 名称] [--modes webgl,webgpu,meshlet] [--seconds 8]
// 用本机 Chrome（有界面、关闭垂直同步）依次跑各模式，结果追加到 tools/meshlet-bench/results.jsonl。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const label = arg('label', 'default');
const modes = arg('modes', 'webgl,webgpu,meshlet').split(',');
const seconds = arg('seconds', '8');
const extra = arg('query', '');
const base = `http://127.0.0.1:${process.env.PORT || 5199}/`;
const chrome = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

for (const mode of modes) {
  const browser = await chromium.launch({
    executablePath: chrome, headless: false,
    args: ['--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--window-size=1920,1080', '--window-position=0,0'],
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  let errors = 0;
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text()) && errors++ < 3) console.log(`  [console] ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}?mode=${mode}&seconds=${seconds}${extra ? '&' + extra : ''}`);
  await page.waitForFunction(() => window.BENCH_RESULT, null, { timeout: 600000, polling: 1000 });
  const r = { label, time: new Date().toISOString(), gpuErrors: errors, ...(await page.evaluate(() => window.BENCH_RESULT)) };
  delete r.ua;
  console.log(JSON.stringify(r));
  fs.appendFileSync(path.join(here, 'results.jsonl'), JSON.stringify(r) + '\n');
  await browser.close();
}

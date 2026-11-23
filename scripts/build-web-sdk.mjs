import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { copyFile, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Builds the self-contained @twin/web-sdk package (three.js, zod and the runtime inlined).
 * Target ES2019 so webpack 4 / Vue CLI 4 projects can consume it without transpileDependencies.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const pkgDir = path.join(root, 'packages', 'web-sdk');
const outDir = path.join(pkgDir, 'dist');
const entry = path.join(root, 'packages', 'sdk', 'src', 'web.ts');
const { version } = JSON.parse(await readFile(path.join(pkgDir, 'package.json'), 'utf8'));

const tsc = spawnSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'], { cwd: root, stdio: 'inherit' });
if (tsc.status !== 0) process.exit(tsc.status || 1);
// Agent executors must type-check against the real TwinViewer and keep the SDK coverage registry in sync.
for (const args of [
  [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(root, 'packages', 'agent', 'tsconfig.json')],
  [path.join(root, 'scripts', 'sdk-surface.mjs'), '--check'],
  [path.join(root, 'scripts', 'agent-coverage.mjs'), '--check'],
]) {
  const check = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (check.status !== 0) process.exit(check.status || 1);
}

await rm(outDir, { recursive: true, force: true });
const common = {
  entryPoints: [entry], bundle: true, target: 'es2019', platform: 'browser', sourcemap: true, legalComments: 'linked',
  define: { __WEB_SDK_VERSION__: JSON.stringify(version), __WEB_SDK_BUILD_TIME__: JSON.stringify(new Date().toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })) }, logLevel: 'warning',
  banner: { js: `/*! @twin/web-sdk v${version} | bundles three.js (MIT) and zod (MIT) */` },
};
await build({ ...common, format: 'esm', outfile: path.join(outDir, 'twin-web-sdk.esm.js') });
await build({ ...common, format: 'cjs', outfile: path.join(outDir, 'twin-web-sdk.cjs.js') });
await build({ ...common, format: 'iife', globalName: 'TwinSDK', minify: true, outfile: path.join(outDir, 'twin-web-sdk.iife.js') });
for (const file of ['twin-web-sdk.esm.js', 'twin-web-sdk.cjs.js', 'twin-web-sdk.iife.js']) {
  const target = path.join(outDir, file);
  await writeFile(target, (await readFile(target, 'utf8')).replaceAll('__WEB_SDK_VERSION__', version));
}

// @twin/web-sdk/agent: the scene AI agent (plain JS, talks to the viewer passed in; nothing from the SDK is bundled twice).
const agentEntry = path.join(root, 'packages', 'agent', 'src', 'index.js');
const agentCommon = {
  ...common, entryPoints: [agentEntry],
  banner: { js: `/*! @twin/web-sdk/agent v${version} */` },
};
await build({ ...agentCommon, format: 'esm', outfile: path.join(outDir, 'twin-agent.esm.js') });
await build({ ...agentCommon, format: 'cjs', outfile: path.join(outDir, 'twin-agent.cjs.js') });
await build({ ...agentCommon, format: 'iife', globalName: 'TwinAgent', minify: true, outfile: path.join(outDir, 'twin-agent.iife.js') });
await copyFile(path.join(root, 'packages', 'agent', 'src', 'index.d.ts'), path.join(outDir, 'twin-agent.d.ts'));
for (const file of ['twin-agent.esm.js', 'twin-agent.cjs.js', 'twin-agent.iife.js']) {
  const target = path.join(outDir, file);
  await writeFile(target, (await readFile(target, 'utf8')).replaceAll('__WEB_SDK_VERSION__', JSON.stringify(version)));
}

const dts = spawnSync(process.execPath, [
  path.join(root, 'node_modules', 'dts-bundle-generator', 'dist', 'bin', 'dts-bundle-generator.js'),
  '--project', path.join(root, 'packages', 'sdk', 'tsconfig.json'),
  '--out-file', path.join(outDir, 'twin-web-sdk.d.ts'),
  '--external-inlines', '@twin/contracts', '@twin/runtime', 'zod',
  '--external-imports', 'three',
  '--no-banner', '--no-check', '--export-referenced-types', 'false',
  entry,
], { cwd: root, stdio: 'inherit' });
if (dts.status !== 0) process.exit(dts.status || 1);

for (const file of ['twin-web-sdk.esm.js', 'twin-web-sdk.cjs.js', 'twin-web-sdk.iife.js', 'twin-web-sdk.d.ts', 'twin-agent.esm.js', 'twin-agent.cjs.js', 'twin-agent.iife.js', 'twin-agent.d.ts']) {
  console.log(`${file.padEnd(24)} ${((await stat(path.join(outDir, file))).size / 1024).toFixed(0)} KiB`);
}

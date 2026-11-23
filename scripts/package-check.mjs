import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run through npm run test:package');
function command(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Package consumer command failed (${result.status})`);
}
command([path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'], root);
command([path.join(root, 'scripts', 'pack.mjs')], root);
const directory = await mkdtemp(path.join(tmpdir(), 'twin-sdk-consumer-'));
try {
  const example = path.join(root, 'examples', 'package-consumer');
  for (const file of ['index.html', 'main.ts', 'tsconfig.json']) await copyFile(path.join(example, file), path.join(directory, file));
  const manifest = JSON.parse(await readFile(path.join(example, 'package.json'), 'utf8'));
  manifest.dependencies = {};
  manifest.devDependencies = {};
  manifest.scripts = {};
  await writeFile(path.join(directory, 'package.json'), JSON.stringify(manifest, null, 2));
  const tarballs = ['contracts', 'runtime', 'custom-sdk', 'sdk'].map(name => path.join(root, 'artifacts', 'packages', `twin-${name}-0.1.0.tgz`));
  command([npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs], directory);
  command([path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--project', path.join(directory, 'tsconfig.json')], directory);
  command(['--input-type=module', '-e', "import { SDK_VERSION, createTwinViewer, TwinPlatformClient } from '@twin/sdk'; if (SDK_VERSION !== '0.1.0' || typeof createTwinViewer !== 'function' || typeof TwinPlatformClient !== 'function') throw new Error('SDK export mismatch'); console.log('SDK imports successfully without a DOM or workspace alias');"], directory);
  command([path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', directory], directory);
  console.log('PASS: tarball installation, strict consumer types, ESM import and browser bundle in an external temporary project.');
} finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }

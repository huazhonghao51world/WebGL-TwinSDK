import { spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const destination = path.join(root, 'artifacts', 'packages');
await mkdir(destination, { recursive: true });
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run through npm run pack:sdk so the current npm executable is known');
for (const name of ['contracts', 'runtime', 'custom-sdk', 'sdk', 'editor-kernel']) {
  const result = spawnSync(process.execPath, [npm, 'pack', '--workspace', `@twin/${name}`, '--pack-destination', destination], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

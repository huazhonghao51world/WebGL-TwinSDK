import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const parent = path.join(root, '.test-data');
await mkdir(parent, { recursive: true });
const directory = await mkdtemp(path.join(parent, 'run-'));
await writeFile(path.join(directory, 'access-keys.json'), JSON.stringify({ marker: 'filesystem-denial-test-not-a-real-credential' }));
let status = 1;
try {
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', ...process.argv.slice(2)], {
    cwd: root, stdio: 'inherit',
    env: {
      ...process.env, TWIN_E2E_DATA_DIR: directory,
      PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.tooling', 'browsers'),
      TWIN_E2E_ADMIN: randomBytes(24).toString('hex'),
      TWIN_E2E_EDITOR: randomBytes(24).toString('hex'),
      TWIN_E2E_VIEWER: randomBytes(24).toString('hex'),
    },
  });
  if (result.error) throw result.error;
  status = result.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exitCode = status;

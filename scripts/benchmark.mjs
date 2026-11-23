import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'e2e.mjs'), '--grep', 'performance measurements'], {
  cwd: root, stdio: 'inherit',
  env: {
    ...process.env, TWIN_BENCHMARK: '1',
    TWIN_GPU_MODE: process.env.TWIN_GPU_MODE || 'hardware',
    TWIN_BENCHMARK_SECONDS: process.env.TWIN_BENCHMARK_SECONDS || '60',
    TWIN_BENCHMARK_REPEATS: process.env.TWIN_BENCHMARK_REPEATS || '5',
  },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

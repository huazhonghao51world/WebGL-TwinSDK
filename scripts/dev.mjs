import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('..', import.meta.url));
// `npm run dev -- --lan`: bind API + pages to 0.0.0.0 and trust this machine's LAN IPs for editor/debug sessions.
if (process.argv.includes('--lan')) {
  const lanHosts = Object.values(networkInterfaces()).flat()
    .filter(item => item && item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.'))
    .map(item => item.address);
  process.env.TWIN_API_HOST ||= '0.0.0.0';
  process.env.TWIN_WEB_HOST ||= '0.0.0.0';
  process.env.TWIN_PUBLIC_HOSTS ||= lanHosts.join(',');
}
const publicHost = (process.env.TWIN_PUBLIC_HOSTS || '').split(',')[0] || '127.0.0.1';
const ports = {
  api: Number(process.env.TWIN_API_PORT || 5184),
  demo: Number(process.env.TWIN_DEMO_PORT || 5185),
  editor: Number(process.env.TWIN_EDITOR_PORT || 5186),
  debug: Number(process.env.TWIN_DEBUG_PORT || 5188),
};
for (const port of Object.values(ports)) if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local port');
if (new Set(Object.values(ports)).size !== 4) throw new Error('API, demo, editor and debug ports must differ');

async function ensureFree(port) {
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () => reject(new Error(`Port ${port} is occupied. Choose another TWIN_*_PORT; existing processes will not be stopped.`)));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
}
await Promise.all(Object.values(ports).map(ensureFree));
const build = spawnSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'], { cwd: root, stdio: 'inherit' });
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);

const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exitCode = code;
}
function start(name, args, cwd = root, env = process.env) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit' });
  children.push(child);
  child.once('error', error => { console.error(`${name} failed to start`, error); stop(1); });
  child.once('exit', code => {
    if (!stopping) { console.error(`${name} exited unexpectedly (${code})`); stop(code || 1); }
  });
  return child;
}
process.once('SIGINT', () => stop());
process.once('SIGTERM', () => stop());

async function waitFor(url, expectedPid) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (stopping) throw new Error('A required development process exited');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        if (expectedPid && (await response.json()).pid !== expectedPid) throw new Error('Health response belongs to another process');
        return;
      }
      lastError = new Error(`Readiness returned HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    await delay(300);
  }
  throw new Error(`Readiness timeout for ${url}`, { cause: lastError });
}
try {
  const api = start('Platform API', ['--max-old-space-size=3072', path.join(root, 'services', 'platform', 'dist', 'server.js')]);
  await waitFor(`http://127.0.0.1:${ports.api}/api/health`, api.pid);
  start('Asset worker', ['--max-old-space-size=4096', path.join(root, 'services', 'platform', 'dist', 'worker.js')]);
  const webEnv = {
    ...process.env,
    TWIN_ADMIN_PASSWORD: undefined,
    VITE_DEMO_URL: `http://${publicHost}:${ports.demo}`,
    VITE_EDITOR_URL: `http://${publicHost}:${ports.editor}`,
    VITE_DEMO_PORT: String(ports.demo), VITE_EDITOR_PORT: String(ports.editor), VITE_DEBUG_PORT: String(ports.debug), VITE_API_PORT: String(ports.api),
  };
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  start('Industrial demo', [vite], path.join(root, 'apps', 'demo'), webEnv);
  start('Asset editor', [vite], path.join(root, 'apps', 'editor'), webEnv);
  start('API debug console', [vite], path.join(root, 'apps', 'debug'), webEnv);
  await Promise.all([ports.demo, ports.editor, ports.debug].map(port => waitFor(`http://127.0.0.1:${port}`)));
  console.log(`\nTWIN P0 READY\nEditor (案例中心): http://${publicHost}:${ports.editor}\nAPI 联调:          http://${publicHost}:${ports.debug}\n业务大屏:          http://${publicHost}:${ports.demo}\nAPI:               http://${publicHost}:${ports.api}/api/health\nLogin: ${process.env.TWIN_ADMIN_USER || 'admin'} / ${process.env.TWIN_ADMIN_PASSWORD ? '(TWIN_ADMIN_PASSWORD)' : 'admin123'}\n`);
} catch (error) {
  console.error('Development startup failed', error);
  stop(1);
}

import path from 'node:path';
import { defineConfig } from '@playwright/test';

if (!process.env.TWIN_E2E_ADMIN || !process.env.TWIN_E2E_DATA_DIR) throw new Error('Use npm run test:e2e to create isolated credentials and storage');
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90000,
  expect: { timeout: 20000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: process.env.TWIN_BROWSER_CHANNEL || (process.env.TWIN_GPU_MODE === 'hardware' ? 'chromium' : undefined),
    viewport: { width: 1440, height: 1000 },
    launchOptions: {
      args: process.env.TWIN_GPU_MODE === 'hardware'
        ? ['--enable-webgl', '--enable-gpu', `--use-angle=${process.platform === 'win32' ? 'd3d11' : 'default'}`, '--ignore-gpu-blocklist']
        : ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
    },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/dev.mjs',
    url: 'http://127.0.0.1:5285',
    reuseExistingServer: false,
    timeout: 120000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 },
    env: {
      TWIN_DATA_DIR: process.env.TWIN_E2E_DATA_DIR,
      TWIN_ADMIN_PASSWORD: process.env.TWIN_E2E_ADMIN,
      TWIN_API_PORT: '5284', TWIN_DEMO_PORT: '5285', TWIN_EDITOR_PORT: '5286', TWIN_DEBUG_PORT: '5288',
      VITE_TEST_HOOKS: '1',
      TWIN_FILE_ROOTS: path.resolve('tests/fixtures/vtk'),
    },
  },
});

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PlatformStore } from './store.js';

const store = new PlatformStore(path.resolve(process.env.TWIN_DATA_DIR || '.data'));
let stopped = false;
process.once('SIGINT', () => { stopped = true; });
process.once('SIGTERM', () => { stopped = true; });
console.log('Asset worker started; normalized GLB validation, automatic metadata and versioned packaging.');
try {
  while (!stopped) if (!await store.processNextJob()) await delay(300);
} catch (error) {
  console.error('Asset worker stopped unexpectedly', error);
  process.exitCode = 1;
} finally { store.close(); }

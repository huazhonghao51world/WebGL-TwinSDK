import path from 'node:path';
import { createPlatformApp } from './app.js';
import { platformAccounts } from './auth.js';
import { DeliveryService, loadDeliveryCodes, saveDeliveryCodes } from './delivery.js';
import { AgentService } from './agent.js';
import { LocalFileService } from './files.js';
import { seedDemo } from './fixtures.js';
import { PlatformStore } from './store.js';

const directory = path.resolve(process.env.TWIN_DATA_DIR || '.data');
const store = new PlatformStore(directory);
await seedDemo(store);
const accounts = platformAccounts();
// Codes supplied through TWIN_DELIVERY_CODES are fixed; otherwise issued codes are written back to delivery-codes.json.
const delivery = new DeliveryService(await loadDeliveryCodes(directory), undefined,
  process.env.TWIN_DELIVERY_CODES ? undefined : codes => saveDeliveryCodes(directory, codes));
// Every published case carries a delivery code (cases published before codes were automatic get one now).
if (!process.env.TWIN_DELIVERY_CODES) {
  for (const scene of store.summaries()) if (scene.publishedRevision) await delivery.ensure(scene.sceneId, scene.name);
}
const port = Number(process.env.TWIN_API_PORT || 5184);
// 0.0.0.0 lets other machines reach the delivery API; cookie-authenticated routes still only answer loopback hosts
// unless TWIN_PUBLIC_HOSTS lists the LAN host names / IPs that the editor & debug consoles are opened with.
const host = process.env.TWIN_API_HOST || '127.0.0.1';
const publicHosts = (process.env.TWIN_PUBLIC_HOSTS || '').split(',').map(value => value.trim()).filter(Boolean);
const origins = [process.env.TWIN_DEMO_PORT || '5185', process.env.TWIN_EDITOR_PORT || '5186', process.env.TWIN_CONSUMER_PORT || '5187', process.env.TWIN_DEBUG_PORT || '5188']
  .flatMap(value => ['127.0.0.1', 'localhost', ...publicHosts].map(name => `http://${name}:${value}`));
const app = createPlatformApp(store, accounts, {
  logger: true, origins, delivery, hosts: publicHosts, files: LocalFileService.fromEnv(),
  agent: new AgentService(store.db, {
    bootstrap: {
      baseUrl: process.env.TWIN_AGENT_LLM_BASE_URL || '', model: process.env.TWIN_AGENT_LLM_MODEL || '', apiKey: process.env.TWIN_AGENT_LLM_API_KEY || '',
    },
  }),
});
const shutdown = async () => { await app.close(); store.close(); process.exit(0); };
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
try {
  await app.listen({ host, port });
  console.log(`Platform login account: ${accounts[0].username}${process.env.TWIN_ADMIN_PASSWORD ? ' (password from TWIN_ADMIN_PASSWORD)' : ' / admin123 (default)'}`);
  console.log(`Delivery codes (${delivery.list().length}): ${process.env.TWIN_DELIVERY_CODES ? 'TWIN_DELIVERY_CODES' : path.join(directory, 'delivery-codes.json')}`);
} catch (error) {
  console.error('Platform startup failed', error);
  store.close();
  process.exitCode = 1;
}

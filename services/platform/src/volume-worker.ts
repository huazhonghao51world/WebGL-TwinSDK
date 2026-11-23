import { parentPort, workerData } from 'node:worker_threads';
import { buildVolumePayload } from './volume.js';

const { request, roots } = workerData as { request: Parameters<typeof buildVolumePayload>[0]; roots: string[] };
try {
  const bytes = await buildVolumePayload(request, roots);
  parentPort!.postMessage({ bytes }, [bytes.buffer as ArrayBuffer]);
} catch (error) {
  const failure = error as { code?: string; message?: string };
  parentPort!.postMessage({ error: { code: failure.code, message: failure.message || String(error) } });
}

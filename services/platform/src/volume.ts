import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { TwinError } from '@twin/contracts';
import { buildVolume, encodeVolume, filePath, type BuildVolumeRequest } from '@twin/runtime/vtk-core';
import { LocalFileService } from './files.js';

export const VOLUME_VERSION = 1;

/** Reads file:// (through the local file whitelist) and http(s):// sources for the volume pipeline. */
export function volumeReader(files: LocalFileService): (url: string) => Promise<Uint8Array> {
  return async url => {
    if (/^file:/i.test(url)) {
      const { file } = await files.resolve(filePath(url));
      return new Uint8Array(await readFile(file));
    }
    if (/^https?:/i.test(url)) {
      const response = await fetch(url);
      if (!response.ok) throw new TwinError(response.status === 404 ? 'E_NOT_FOUND' : 'E_UPSTREAM', `Failed to load ${url}: HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    }
    throw new TwinError('E_INVALID_ARGUMENT', 'Volume sources must be file:// or absolute http(s):// URLs');
  };
}

/** Builds the volume payload in-process (tests) — the service normally runs it on a worker thread. */
export async function buildVolumePayload(request: BuildVolumeRequest, roots: string[]): Promise<Uint8Array> {
  return encodeVolume(await buildVolume(request, volumeReader(new LocalFileService(roots))));
}

/**
 * Volume point cloud / velocity grid for Vtk entities. Results are cached on disk by source + options (plus the entry
 * file's size and mtime for local files); identical concurrent requests share one build.
 */
export class VolumeService {
  private readonly pending = new Map<string, Promise<Uint8Array>>();
  private readonly workerFile = fileURLToPath(new URL('./volume-worker.js', import.meta.url));
  constructor(private readonly cacheDir: string, private readonly files: LocalFileService, private readonly roots: string[], private readonly inline = !existsSync(fileURLToPath(new URL('./volume-worker.js', import.meta.url)))) {}

  async get(request: BuildVolumeRequest): Promise<Uint8Array> {
    let stamp = '';
    if (/^file:/i.test(request.url)) {
      const { file } = await this.files.resolve(filePath(request.url));
      const info = await stat(file);
      stamp = `${file}|${info.size}|${info.mtimeMs}`;
    }
    const key = createHash('sha256').update(JSON.stringify({ v: VOLUME_VERSION, stamp, ...request })).digest('hex');
    const target = path.join(this.cacheDir, `${key}.bin`);
    try { return new Uint8Array(await readFile(target)); } catch { /* not cached */ }
    let job = this.pending.get(key);
    if (!job) {
      job = (async () => {
        const bytes = this.inline ? await buildVolumePayload(request, this.roots) : await this.runWorker(request);
        await mkdir(this.cacheDir, { recursive: true });
        const temp = `${target}.${process.pid}.tmp`;
        await writeFile(temp, bytes);
        await rename(temp, target);
        return bytes;
      })().finally(() => this.pending.delete(key));
      this.pending.set(key, job);
    }
    return job;
  }

  private runWorker(request: BuildVolumeRequest): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.workerFile, { workerData: { request, roots: this.roots } });
      worker.once('message', (message: { bytes?: Uint8Array; error?: { code?: string; message: string } }) => {
        if (message.bytes) resolve(message.bytes);
        else {
          const code = message.error?.code;
          reject(new TwinError((code && /^E_[A-Z_]+$/.test(code) ? code : 'E_UNSUPPORTED_ASSET') as 'E_UNSUPPORTED_ASSET', message.error?.message || 'Volume build failed'));
        }
        void worker.terminate();
      });
      worker.once('error', reject);
      worker.once('exit', code => { if (code !== 0 && code !== 1) reject(new TwinError('E_STORAGE', `Volume worker exited with ${code}`)); });
    });
  }
}

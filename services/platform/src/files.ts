import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { TwinError } from '@twin/contracts';

/**
 * Read-only access to simulation files on the rendering machine (Vtk entity `file://` sources). Only files whose real
 * path (symlinks / junctions resolved) lies inside a configured root are served.
 */
export class LocalFileService {
  private roots: Promise<string[]>;
  constructor(readonly configuredRoots: string[]) {
    const roots = configuredRoots;
    this.roots = Promise.all(roots.filter(Boolean).map(async root => {
      try { return await realpath(path.resolve(root)); } catch { return null; }
    })).then(list => list.filter((root): root is string => root !== null));
  }
  static fromEnv(value = process.env.TWIN_FILE_ROOTS || ''): LocalFileService {
    // ';' separates roots because Windows paths contain ':'.
    return new LocalFileService(value.split(';').map(item => item.trim()).filter(Boolean));
  }
  async configured(): Promise<boolean> { return (await this.roots).length > 0; }

  async resolve(raw: unknown): Promise<{ file: string; size: number }> {
    const roots = await this.roots;
    if (typeof raw !== 'string' || !raw || raw.length > 4096 || raw.includes('\0')) throw new TwinError('E_INVALID_ARGUMENT', 'path query parameter is required');
    if (!path.isAbsolute(raw)) throw new TwinError('E_INVALID_ARGUMENT', 'path must be absolute');
    let file: string;
    try { file = await realpath(path.resolve(raw)); }
    catch { throw new TwinError('E_NOT_FOUND', 'File not found'); }
    const inside = !roots.length || roots.some(root => {
      const relative = path.relative(root, file);
      return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    });
    if (!inside) throw new TwinError('E_PERMISSION_DENIED', 'Path is outside TWIN_FILE_ROOTS');
    const info = await stat(file);
    if (!info.isFile()) throw new TwinError('E_NOT_FOUND', 'Not a file');
    return { file, size: info.size };
  }

  /** Parses a single `bytes=` range; null means the whole file. */
  static range(header: string | undefined, size: number): { start: number; end: number } | null {
    if (!header) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match || (!match[1] && !match[2])) throw new TwinError('E_INVALID_ARGUMENT', 'Unsupported Range header');
    let start: number; let end: number;
    if (!match[1]) { start = Math.max(0, size - Number(match[2])); end = size - 1; }
    else { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
    if (start > end || start >= size) throw new TwinError('E_INVALID_ARGUMENT', 'Range not satisfiable');
    return { start, end };
  }
  static stream(file: string, range: { start: number; end: number } | null): Readable {
    return range ? createReadStream(file, range) : createReadStream(file);
  }
}

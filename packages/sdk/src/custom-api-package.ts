import { CustomApiPackageManifestSchema, TwinError, parseWith, type CustomApiBinding, type CustomApiPackage, type CustomApiPackageManifest } from '@twin/contracts';
import type { TwinPlatformClient } from './client.js';
import { sha256Hex } from './sha256.js';

export interface CustomApiPackageFiles { manifest: CustomApiPackageManifest; code: string; directory: string }

/**
 * Finds a customApi package among picked files (a DSL bundle folder or the package's own dist folder):
 * the `manifest.json` with schema twin-custom-api-package/1 plus its entry file next to it.
 */
export async function readCustomApiPackage(files: Array<{ path: string; file: Blob }>): Promise<CustomApiPackageFiles | null> {
  const normalized = files.map(item => ({ ...item, path: item.path.replace(/\\/g, '/') }));
  for (const candidate of normalized.filter(item => /(^|\/)manifest\.json$/i.test(item.path))) {
    let raw: unknown;
    try { raw = JSON.parse(await candidate.file.text()); } catch { continue; }
    if (!raw || typeof raw !== 'object' || (raw as { schema?: unknown }).schema !== 'twin-custom-api-package/1') continue;
    const manifest = parseWith(CustomApiPackageManifestSchema, raw);
    const directory = candidate.path.slice(0, candidate.path.length - 'manifest.json'.length);
    const entry = normalized.find(item => item.path === `${directory}${manifest.entry}`);
    if (!entry) throw new TwinError('E_INVALID_ARGUMENT', `customApi 包缺少入口文件 ${directory}${manifest.entry}`);
    const code = await entry.file.text();
    const hash = await sha256Hex(new TextEncoder().encode(code).buffer as ArrayBuffer);
    if (hash !== manifest.sha256) throw new TwinError('E_INVALID_ARGUMENT', `${manifest.entry} 的 sha256 与 manifest 不一致，请重新构建接口包`);
    return { manifest, code, directory };
  }
  return null;
}

/**
 * Uploads a package and binds all its functions to the case draft under their own names
 * (replacing earlier bindings of the same name). Re-publish the case to deliver them.
 */
export async function installCustomApiPackage(client: TwinPlatformClient, sceneId: string, files: CustomApiPackageFiles): Promise<{ package: CustomApiPackage; bindings: CustomApiBinding[] }> {
  const stored = await client.uploadCustomApiPackage(sceneId, files.manifest, files.code);
  const current = await client.customApis(sceneId);
  const added = stored.manifest.functions.map(fn => ({ name: fn.name, featureId: fn.featureId ?? `${stored.packageId}.${fn.name}`, version: fn.version, packageHash: stored.hash }));
  const names = new Set(added.map(item => item.name));
  const result = await client.setCustomApis(sceneId, [...current.bindings.filter(item => !names.has(item.name)), ...added]);
  return { package: stored, bindings: result.bindings };
}

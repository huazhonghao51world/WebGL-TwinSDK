import { CustomFeatureMetaSchema, TwinError, parseWith, type CustomApiDefinition, type CustomFeatureMeta } from '@twin/contracts';
import type { TwinViewer } from '@twin/runtime';
import type { CustomApiImplementation, CustomApiSet } from './define.js';
import { findCustomApi } from './registry.js';
import { createCustomApi, type CustomApiOptions } from './runtime.js';

type Resolver = (featureId: string, version: number) => CustomApiImplementation<never> | undefined;
type PackageRef = NonNullable<CustomFeatureMeta['package']>;
/** Fetches package bytes by content hash (the caller verifies the hash). */
export type FetchPackage = (hash: string, signal?: AbortSignal) => Promise<ArrayBuffer>;

interface PackageExport { name?: unknown; version?: unknown; run?: unknown }
const modules = new Map<string, Promise<PackageExport[]>>();
/**
 * Browser-native dynamic import. A literal `import(url)` would be rewritten by the consumer's bundler
 * (webpack 4 turns it into "Cannot find module"), so it is created at runtime where bundlers cannot see it.
 */
const nativeImport = new Function('url', 'return import(url)') as (url: string) => Promise<unknown>;

/** Global through which package bundles receive the host's three.js instance (see the package template). */
export const THREE_GLOBAL = '__TWIN_THREE__';

async function importPackage(viewer: TwinViewer, ref: PackageRef, fetchPackage: FetchPackage, signal?: AbortSignal): Promise<PackageExport[]> {
  let pending = modules.get(ref.hash);
  if (!pending) {
    pending = (async () => {
      (globalThis as Record<string, unknown>)[THREE_GLOBAL] = viewer.extensions.THREE;
      const bytes = await fetchPackage(ref.hash, signal);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
      let module: Record<string, unknown>;
      try { module = await nativeImport(url) as Record<string, unknown>; }
      catch (error) { throw new TwinError('E_CAPABILITY_UNAVAILABLE', `customApi 包 ${ref.packageId}@${ref.packageVersion} 无法加载：${error instanceof Error ? error.message : String(error)}`); }
      finally { URL.revokeObjectURL(url); }
      const list = module.functions ?? module.default;
      if (!Array.isArray(list)) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `customApi 包 ${ref.packageId} 未导出 functions 数组`);
      return list as PackageExport[];
    })();
    modules.set(ref.hash, pending);
    pending.catch(() => modules.delete(ref.hash));
  }
  return pending;
}

/**
 * Loads the packages referenced by the definitions and returns a resolver over package implementations
 * plus the built-in @twin/custom-sdk registry.
 */
export async function customApiResolver(viewer: TwinViewer, definitions: CustomApiDefinition[], fetchPackage: FetchPackage, signal?: AbortSignal): Promise<{ resolve: Resolver; errors: string[] }> {
  const table = new Map<string, CustomApiImplementation<never>>();
  const errors: string[] = [];
  const byHash = new Map<string, CustomApiDefinition[]>();
  for (const definition of definitions) if (definition.origin === 'package' && definition.package) {
    byHash.set(definition.package.hash, [...(byHash.get(definition.package.hash) || []), definition]);
  }
  for (const list of byHash.values()) {
    let exported: PackageExport[];
    try { exported = await importPackage(viewer, list[0].package!, fetchPackage, signal); }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)); continue; }
    for (const definition of list) {
      const fn = exported.find(item => item.name === definition.featureName && (item.version === undefined || item.version === definition.version));
      if (!fn || typeof fn.run !== 'function') { errors.push(`包 ${definition.package!.packageId} 缺少函数 ${definition.featureName}@v${definition.version} 的实现`); continue; }
      const { name: _name, featureName, ...meta } = definition;
      table.set(`${definition.featureId}@${definition.version}`, {
        meta: parseWith(CustomFeatureMetaSchema, { ...meta, name: featureName }),
        run: fn.run as CustomApiImplementation<never>['run'],
      });
    }
  }
  return { resolve: (featureId, version) => table.get(`${featureId}@${version}`) ?? findCustomApi(featureId, version), errors };
}

/** Async counterpart of createCustomApi that also activates package-shipped functions. */
export async function prepareCustomApi(viewer: TwinViewer, definitions: CustomApiDefinition[], fetchPackage: FetchPackage, options: Omit<CustomApiOptions, 'resolve'> & { signal?: AbortSignal } = {}): Promise<CustomApiSet> {
  const { resolve, errors } = await customApiResolver(viewer, definitions, fetchPackage, options.signal);
  for (const error of errors) console.error('[customApi]', error);
  return createCustomApi(viewer, definitions.map(({ name, featureId, version }) => ({ name, featureId, version })), { ...options, resolve });
}

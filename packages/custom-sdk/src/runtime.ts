import { CustomApiBindingsSchema, TwinError, parseWith, type CustomApiBinding, type CustomApiParam } from '@twin/contracts';
import type { TwinViewer } from '@twin/runtime';
import type { CustomApiImplementation, CustomApiInfo, CustomApiSet } from './define.js';
import { findCustomApi } from './registry.js';

function typeOk(param: CustomApiParam, value: unknown): boolean {
  switch (param.type) {
    case 'string': case 'entityId': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    case 'nodeRef': return Boolean(value) && typeof value === 'object' && typeof (value as { entityId?: unknown }).entityId === 'string';
    default: return true;
  }
}
/** Applies defaults and checks required / typed parameters; unknown parameters are rejected to catch typos. */
export function validateCustomApiParams(name: string, params: CustomApiParam[], raw: unknown = {}): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TwinError('E_INVALID_ARGUMENT', `customApi ${name} 的参数必须是对象`);
  const input = raw as Record<string, unknown>;
  const known = new Set(params.map(param => param.name));
  const unknown = Object.keys(input).filter(key => !known.has(key));
  if (unknown.length) throw new TwinError('E_INVALID_ARGUMENT', `customApi ${name} 不支持参数：${unknown.join(', ')}`, { allowed: [...known] });
  const result: Record<string, unknown> = {};
  for (const param of params) {
    let value = input[param.name];
    if (value === undefined && param.default !== undefined) value = structuredClone(param.default);
    if (value === undefined) {
      if (param.required) throw new TwinError('E_INVALID_ARGUMENT', `customApi ${name} 缺少必填参数 ${param.name}`);
      continue;
    }
    if (!typeOk(param, value)) throw new TwinError('E_INVALID_ARGUMENT', `customApi ${name} 参数 ${param.name} 应为 ${param.type}`);
    result[param.name] = value;
  }
  return result;
}

export interface CustomApiOptions {
  log?: (...values: unknown[]) => void;
  /** Overrides the implementation lookup (tests). */
  resolve?: (featureId: string, version: number) => CustomApiImplementation<never> | undefined;
}

/**
 * Activates the functions a case version is bound to. Implementations ship inside this SDK build;
 * a binding whose version is not in the build stays listed but rejects with E_CAPABILITY_UNAVAILABLE.
 */
export function createCustomApi(viewer: TwinViewer, bindings: CustomApiBinding[], options: CustomApiOptions = {}): CustomApiSet {
  const resolve = options.resolve || findCustomApi;
  const entries = new Map(parseWith(CustomApiBindingsSchema, bindings).map(binding => [binding.name, { binding, impl: resolve(binding.featureId, binding.version) }]));
  for (const name of entries.keys()) if (['list', 'has', 'call', 'fn'].includes(name)) throw new TwinError('E_INVALID_ARGUMENT', `customApi 名称 ${name} 为保留字`);
  const missing = [...entries.values()].filter(entry => !entry.impl).map(entry => `${entry.binding.featureId}@${entry.binding.version}`);
  if (missing.length) console.warn(`[customApi] 当前 SDK 构建缺少实现：${missing.join(', ')}，请升级 @twin/sdk`);
  const log = options.log || ((...values: unknown[]) => console.info('[customApi]', ...values));
  const set: CustomApiSet = {
    list: () => [...entries.values()].filter(entry => entry.impl).map(({ binding, impl }) => ({ ...structuredClone(impl!.meta), name: binding.name, featureName: impl!.meta.name })),
    has: name => Boolean(entries.get(name)?.impl),
    async call<T>(name: string, params: Record<string, unknown> = {}, callOptions: { signal?: AbortSignal } = {}): Promise<T> {
      const entry = entries.get(name);
      if (!entry) throw new TwinError('E_NOT_FOUND', `当前案例版本没有 customApi「${name}」`, { available: [...entries.keys()] });
      if (!entry.impl) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `当前 SDK 构建不包含 ${entry.binding.featureId}@v${entry.binding.version}，请升级 SDK`);
      const values = validateCustomApiParams(name, entry.impl.meta.params, params);
      const signal = callOptions.signal || new AbortController().signal;
      if (signal.aborted) throw new TwinError('E_OPERATION_CANCELLED', `customApi ${name} 已取消`);
      try {
        return await entry.impl.run({ viewer, host: viewer.extensions, params: values as never, api: set, log, signal, TwinError }) as T;
      } catch (error) {
        if (error instanceof TwinError) throw error;
        throw new TwinError('E_INVALID_ARGUMENT', `customApi ${name} 执行失败：${error instanceof Error ? error.message : String(error)}`, { featureId: entry.binding.featureId, version: entry.binding.version });
      }
    },
    fn: {},
  };
  for (const name of entries.keys()) (set.fn as Record<string, (params?: Record<string, unknown>) => Promise<unknown>>)[name] = params => set.call(name, params);
  Object.freeze(set.fn);
  return Object.freeze(set);
}

export type { CustomApiInfo };

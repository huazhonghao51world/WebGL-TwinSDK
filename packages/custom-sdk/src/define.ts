import { CustomFeatureMetaSchema, TwinError, parseWith, type CustomFeatureMeta } from '@twin/contracts';
import type { ExtensionHost, TwinViewer } from '@twin/runtime';

/** Everything an implementation receives when called. */
export interface CustomApiContext<P = Record<string, unknown>> {
  viewer: TwinViewer;
  /** Controlled low-level three.js access (scene, camera, renderer, frame hooks …); everything is undone on reset. */
  host: ExtensionHost;
  /** Validated parameters with declared defaults applied. */
  params: P;
  /** The case's other customApis, for composition. */
  api: CustomApiSet;
  log: (...values: unknown[]) => void;
  /** Aborted when the caller cancels (debug reset, page dispose …); long-running functions should honour it. */
  signal: AbortSignal;
  /** Error class to throw platform error codes (E_INVALID_ARGUMENT, E_ENTITY_NOT_FOUND …). */
  TwinError: typeof TwinError;
}
export interface CustomApiImplementation<P = Record<string, unknown>> {
  meta: CustomFeatureMeta;
  run: (ctx: CustomApiContext<P>) => unknown | Promise<unknown>;
}
export interface CustomApiInfo extends CustomFeatureMeta { featureName: string }
export interface CustomApiSet {
  /** Functions bound to the current case version. */
  list(): CustomApiInfo[];
  has(name: string): boolean;
  call<T = unknown>(name: string, params?: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<T>;
  /** Shorthand: customApi.fn.focusDevice({ entityId }) */
  readonly fn: Record<string, (params?: Record<string, unknown>) => Promise<unknown>>;
}

/**
 * Declares one version of a case-specific function. Metadata is validated at module load so a bad declaration
 * fails the build/test, not a customer's page.
 */
export function defineCustomApi<P = Record<string, unknown>>(meta: Omit<CustomFeatureMeta, 'description' | 'category' | 'params' | 'returns' | 'originSceneIds' | 'source' | 'changelog' | 'origin'> & Partial<CustomFeatureMeta>, run: CustomApiImplementation<P>['run']): CustomApiImplementation<P> {
  return { meta: parseWith(CustomFeatureMetaSchema, meta), run };
}

export function assertEntity(viewer: TwinViewer, entityId: string): void {
  if (!viewer.scene.getDocument().entities.some(entity => entity.entityId === entityId)) {
    throw new TwinError('E_ENTITY_NOT_FOUND', `实体 ${entityId} 不在当前场景中`);
  }
}
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new TwinError('E_OPERATION_CANCELLED', '调用已取消')); return; }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(new TwinError('E_OPERATION_CANCELLED', '调用已取消')); }, { once: true });
  });
}

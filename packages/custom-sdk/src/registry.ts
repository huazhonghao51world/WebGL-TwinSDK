import type { CustomFeatureMeta } from '@twin/contracts';
import type { CustomApiImplementation } from './define.js';
import { focusDevice, inspectionTour } from './features/pump.js';
import { locateEquipment } from './features/factory.js';

/**
 * Every implemented function version. To add one: write it in src/features/*.ts with defineCustomApi, list it here,
 * rebuild. Keep old versions listed while published cases still pin them (breaking change → new version entry).
 */
export const CUSTOM_APIS: ReadonlyArray<CustomApiImplementation<never>> = [
  focusDevice, inspectionTour, locateEquipment,
] as ReadonlyArray<CustomApiImplementation<never>>;

const key = (featureId: string, version: number) => `${featureId}@${version}`;
const index = new Map<string, CustomApiImplementation<never>>();
for (const item of CUSTOM_APIS) {
  const id = key(item.meta.featureId, item.meta.version);
  if (index.has(id)) throw new Error(`Duplicate customApi implementation ${id}`);
  index.set(id, item);
}
export function findCustomApi(featureId: string, version: number): CustomApiImplementation<never> | undefined {
  return index.get(key(featureId, version));
}
/** Metadata only (served by the platform as the 专属功能 library). */
export function customApiCatalog(): CustomFeatureMeta[] {
  return CUSTOM_APIS.map(item => structuredClone(item.meta));
}

import { TwinError } from '@twin/contracts';
import { assertEntity, defineCustomApi, sleep } from '../define.js';

/** Pump station (line-a): select, outline and fly to one device. */
export const focusDevice = defineCustomApi<{ entityId: string; durationMs: number; isolate: boolean }>({
  featureId: 'pump.focus-device', version: 1, name: 'focusDevice', title: '聚焦设备',
  description: '选中并飞到指定设备，可选隔离显示（其余设备淡化）。',
  category: '设备', originSceneIds: ['line-a'], source: 'packages/custom-sdk/src/features/pump.ts',
  params: [
    { name: 'entityId', type: 'entityId', required: true, description: '设备实体 ID，如 device-0002' },
    { name: 'durationMs', type: 'number', required: false, description: '飞行时长（毫秒）', default: 600 },
    { name: 'isolate', type: 'boolean', required: false, description: '是否隔离显示', default: false },
  ],
  returns: '{ entityId, name }',
}, async ({ viewer, params }) => {
  assertEntity(viewer, params.entityId);
  viewer.selection.set({ entityId: params.entityId }, 'api');
  viewer.selection.isolate(params.isolate ? params.entityId : null);
  await viewer.camera.focus({ entityId: params.entityId }, params.durationMs);
  const entity = viewer.scene.getDocument().entities.find(item => item.entityId === params.entityId)!;
  return { entityId: entity.entityId, name: entity.name };
});

/** Pump station (line-a): guided inspection tour over several devices. */
export const inspectionTour = defineCustomApi<{ entityIds?: string[]; dwellMs: number }>({
  featureId: 'pump.inspection-tour', version: 1, name: 'inspectionTour', title: '巡检漫游',
  description: '依次聚焦多个设备并停留，结束后清除选中；调用方取消时立即停止。',
  category: '巡检', originSceneIds: ['line-a'], source: 'packages/custom-sdk/src/features/pump.ts',
  params: [
    { name: 'entityIds', type: 'array', required: false, description: '巡检顺序；缺省为场景中全部带业务 ID 的设备' },
    { name: 'dwellMs', type: 'number', required: false, description: '每台设备停留时长（毫秒）', default: 1200 },
  ],
  returns: '{ visited: string[] }',
}, async ({ viewer, params, api, signal, log }) => {
  const ids = params.entityIds?.length ? params.entityIds
    : viewer.scene.getDocument().entities.filter(entity => entity.businessId).map(entity => entity.entityId);
  if (!ids.length) throw new TwinError('E_ENTITY_NOT_FOUND', '没有可巡检的设备');
  const visited: string[] = [];
  for (const entityId of ids) {
    await api.call('focusDevice', { entityId, durationMs: 500 }, { signal });
    log('巡检', entityId);
    visited.push(entityId);
    await sleep(params.dwellMs, signal);
  }
  viewer.selection.clear();
  return { visited };
});

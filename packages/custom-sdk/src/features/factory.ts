import { TwinError } from '@twin/contracts';
import { defineCustomApi } from '../define.js';

/** Factory (DSL-imported case): locate a business entity by business ID or name and focus its model node. */
export const locateEquipment = defineCustomApi<{ keyword: string; durationMs: number }>({
  featureId: 'factory.locate-equipment', version: 1, name: 'locateEquipment', title: '按业务编号定位设备',
  description: '在案例业务实体中按 businessId / 名称（包含匹配）查找设备，选中并聚焦到对应模型节点。',
  category: '设备', originSceneIds: ['factory-dsl'], source: 'packages/custom-sdk/src/features/factory.ts',
  params: [
    { name: 'keyword', type: 'string', required: true, description: '业务编号或名称关键字' },
    { name: 'durationMs', type: 'number', required: false, description: '飞行时长（毫秒）', default: 800 },
  ],
  returns: '{ id, name, businessId, matches }',
}, async ({ viewer, params }) => {
  const entities = viewer.scene.getDocument().semantics?.entities || [];
  if (!entities.length) throw new TwinError('E_CAPABILITY_UNAVAILABLE', '当前案例没有业务实体（需导入 DSL 场景包）');
  const text = params.keyword.trim().toLowerCase();
  const matches = entities.filter(entity => entity.businessId?.toLowerCase() === text)
    .concat(entities.filter(entity => entity.businessId?.toLowerCase() !== text && `${entity.businessId || ''} ${entity.name}`.toLowerCase().includes(text)));
  const target = matches[0];
  if (!target) throw new TwinError('E_ENTITY_NOT_FOUND', `没有匹配「${params.keyword}」的设备`);
  const ref = { entityId: target.ref.entityId, nodeKey: target.ref.nodeKey };
  viewer.selection.set(ref, 'api');
  await viewer.camera.focus(ref, params.durationMs);
  return { id: target.id, name: target.name, businessId: target.businessId ?? null, matches: matches.length };
});

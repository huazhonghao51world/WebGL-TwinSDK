export interface Example {
  id: string;
  title: string;
  api: string;
  description: string;
  /** Requires the pump-station fixture (device-0001..0004 with RotorCycle). */
  needsPump?: boolean;
  /** Requires a case imported from a scene-side DSL bundle (document.semantics). */
  needsDsl?: boolean;
  /** The example intentionally triggers a validation/runtime error. */
  expectError?: boolean;
  code: string;
}
export interface ExampleGroup { id: string; title: string; examples: Example[] }
import { cameraExtras, exitExtras, extraGroups } from './catalog-extra';
import { dslGroup } from './catalog-dsl';

const pump = true;
const t = (lines: string) => lines.trim() + '\n';
const MARKER = "'/markers/marker-normal.svg'";
const MARKER_ACTIVE = "'/markers/marker-active.svg'";
const LABEL_BG = "'/markers/label-bg.svg'";

export const groups: ExampleGroup[] = [
  {
    id: 'camera', title: 'Camera 相机', examples: [
      { id: 'camera.getPose', title: '获取相机位姿', api: 'viewer.camera.getPose', description: '读取当前相机位置与目标点（米，Y 轴向上）。', code: t(`
return viewer.camera.getPose();
`) },
      { id: 'camera.setPose', title: '设置相机位姿', api: 'viewer.camera.setPose', description: '无过渡地切换到侧视角。', code: t(`
viewer.camera.setPose({ id: 'side', name: '侧视', position: [14, 2, 0], target: [0, 0.7, 0] });
return viewer.camera.getPose();
`) },
      { id: 'camera.flyTo', title: '飞行到视点', api: 'viewer.camera.flyTo', description: '飞到俯视视点，再飞回场景书签。', code: t(`
await viewer.camera.flyTo({ id: 'top', name: '俯视', position: [0.1, 16, 0.1], target: [0, 0, 0] }, 900);
await sleep(400);
const start = viewer.scene.getDocument().bookmarks[0];
if (start) await viewer.camera.flyTo(start, 900);
return viewer.camera.getPose();
`) },
      { id: 'camera.focusEntity', title: '聚焦实体', api: 'viewer.camera.focus(entity)', description: '聚焦到通过 customId 取到的设备实体，再聚焦全场景。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0003']);
await viewer.camera.focus(device, 800);
await sleep(500);
await viewer.camera.focus(undefined, 800);
return device.eid;
`) },
      { id: 'camera.focusNode', title: '聚焦部件', api: 'viewer.camera.focus({ entityId, nodeKey })', description: '聚焦 1 号泵的叶轮部件。', needsPump: pump, code: t(`
const ref = { entityId: 'device-0001', nodeKey: 'rotor' };
viewer.selection.set(ref);
await viewer.camera.focus(ref, 700);
return viewer.camera.getPose();
`) },
      { id: 'camera.roam', title: '相机漫游', api: 'viewer.camera.playTour', description: '按顺序飞过 4 个视点；signal 可取消。', code: t(`
const views = [
  { id: 'a', name: 'A', position: [10, 5, 10], target: [0, 0.5, 0] },
  { id: 'b', name: 'B', position: [-10, 5, 10], target: [0, 0.5, 0] },
  { id: 'c', name: 'C', position: [-10, 5, -10], target: [0, 0.5, -2] },
  { id: 'd', name: 'D', position: [9, 7, 12], target: [0, 0.7, 0] },
];
await viewer.camera.playTour(views, signal);
return '漫游完成';
`) },
      { id: 'camera.stop', title: '停止相机运动', api: 'viewer.camera.stop', description: '飞行 300ms 后停止，flyTo 以 E_OPERATION_CANCELLED 结束。', code: t(`
const flight = viewer.camera.flyTo({ id: 'far', name: 'far', position: [40, 30, 40], target: [0, 0, 0] }, 3000);
await sleep(300);
viewer.camera.stop();
try { await flight; } catch (error) { log('flyTo 被取消:', error.code); }
return viewer.camera.getPose();
`) },
      { id: 'camera.limit', title: '设置相机限制', api: 'viewer.camera.setLimits', description: '限制缩放 4–20 米、俯仰 10°–80°、目标点平移范围。', code: t(`
return viewer.camera.setLimits({
  minDistance: 4, maxDistance: 20,
  minPolarAngle: Math.PI / 18, maxPolarAngle: Math.PI * 4 / 9,
  targetBounds: { min: [-6, 0, -5], max: [6, 2, 3] },
});
`) },
      { id: 'camera.lock', title: '锁定相机交互', api: "camera.setLimits({ enableRotate/Pan/Zoom })", description: '锁定鼠标交互，程序飞行仍可用。', code: t(`
viewer.camera.setLimits({ enableRotate: false, enablePan: false, enableZoom: false });
await viewer.camera.flyTo({ id: 'x', name: 'x', position: [10, 6, -10], target: [0, 0.5, 0] }, 1000);
return viewer.camera.getLimits();
`) },
      { id: 'camera.resetLimit', title: '获取 / 重置相机限制', api: 'camera.getLimits / resetLimits', description: '设置后读取，再恢复默认。', code: t(`
viewer.camera.setLimits({ maxDistance: 30 });
log('当前限制', viewer.camera.getLimits());
viewer.camera.resetLimits();
return viewer.camera.getLimits();
`) },
      { id: 'camera.error', title: '错误：限制区间颠倒', api: 'viewer.camera.setLimits', description: 'minDistance 不能大于 maxDistance。', expectError: true, code: t(`
viewer.camera.setLimits({ minDistance: 50, maxDistance: 10 });
`) },
    ],
  },
  {
    id: 'common', title: '实体通用行为', examples: [
      { id: 'common.getAll', title: '获取全部实体', api: 'viewer.scene.getAll', description: '模型与覆盖物统一为实体，带 eid / type / entityName / customId。', code: t(`
return viewer.scene.getAll().map(e => ({ eid: e.eid, type: e.type, entityName: e.entityName, customId: e.customId, bVisible: e.bVisible }));
`) },
      { id: 'common.getByTypes', title: '按类型获取实体', api: 'viewer.scene.getByTypes', description: '先添加两个 POI，再按类型查询。', code: t(`
await viewer.scene.add([
  new sdk.Poi({ location: [-3.5, 2.2, 0], entityName: 'POI-A' }),
  new sdk.Poi({ location: [3.5, 2.2, 0], entityName: 'POI-B' }),
]);
return {
  Static: viewer.scene.getByTypes(['Static']).length,
  Poi: viewer.scene.getByTypes(['Poi']).map(e => e.eid),
};
`) },
      { id: 'common.getTypes', title: '根据 eid 查类型', api: 'viewer.scene.getTypesByEids', description: '返回 eid → 实体类型。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2.2, 2] }));
return viewer.scene.getTypesByEids([poi.eid, ...viewer.scene.getByTypes(['Static']).map(e => e.eid)]);
`) },
      { id: 'common.visible', title: '按对象显隐实体', api: 'viewer.scene.setVisible', description: '隐藏全部模型 1 秒后恢复。', code: t(`
const models = viewer.scene.getByTypes(['Static']);
await viewer.scene.setVisible(models, false);
await sleep(1000);
await viewer.scene.setVisible(models, true);
return models.map(e => e.eid + ':' + e.bVisible);
`) },
      { id: 'common.landing', title: '实体落地', api: 'entity.snapTo', description: '把悬空的 POI 落到下方模型表面（无模型时落到地面）。', needsPump: pump, code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 8, 0], entityName: '落地点' }));
log('落地前', poi.getLocation());
await sleep(500);
await poi.snapTo();
return poi.getLocation();
`) },
      { id: 'common.bbox', title: '获取包围盒', api: 'viewer.scene.getBoundingBox', description: '返回实体的世界包围盒（米）。', code: t(`
return viewer.scene.getBoundingBox(viewer.scene.getByTypes(['Static']));
`) },
      { id: 'common.clearByTypes', title: '按类型删除实体', api: 'viewer.scene.clearByTypes', description: '添加 POI 与三维文字后，只删除 POI。', code: t(`
await viewer.scene.add([new sdk.Poi({ location: [0, 2.5, 1] }), new sdk.Text3D({ location: [0, 0.1, 3], text3DStyle: { text: '保留的文字' } })]);
const removed = await viewer.scene.clearByTypes(['Poi']);
return { removed, left: viewer.scene.getByTypes(['Poi', 'Text3D']).map(e => e.type) };
`) },
      { id: 'common.clear', title: '清空实体（保留模型）', api: 'viewer.scene.clear(typesToIgnore)', description: '对应 wdpapi Scene.Clear：删除除忽略类型以外的全部实体。', code: t(`
await viewer.scene.add([new sdk.Poi({ location: [1, 2, 1] }), new sdk.Path({ polyline: { coordinates: [[-4, 0, 2], [4, 0, 2]] } })]);
const removed = await viewer.scene.clear(['Static']);
return { removed, remaining: viewer.scene.getAll().map(e => e.type) };
`) },
      { id: 'common.error', title: '错误：未知实体类型', api: 'viewer.scene.add', description: 'type 必须是已支持的实体类型。', expectError: true, code: t(`
await viewer.scene.add({ type: 'Particle', location: [0, 0, 0] });
`) },
    ],
  },
  {
    id: 'eid', title: 'Eid 通用行为', examples: [
      { id: 'eid.get', title: '通过 eid 获取实体', api: 'viewer.scene.getByEids', description: '用 add 返回的 eid 取回实体对象。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2.4, 0], eid: 'poi-by-eid' }));
const [found] = viewer.scene.getByEids(['poi-by-eid']);
return { same: found === poi, data: found.getData() };
`) },
      { id: 'eid.update', title: '通过 eid 更新', api: 'viewer.scene.update([eid], data)', description: '更新 POI 文字（嵌套样式自动合并）。', code: t(`
await viewer.scene.add(new sdk.Poi({ location: [0, 2.4, 0], eid: 'poi-by-eid', poiStyle: { labelContent: ['原始文字', 'ffffff', '14'] } }));
await sleep(600);
const [poi] = await viewer.scene.update(['poi-by-eid'], { poiStyle: { labelContent: ['已更新', 'ffd23f', '16'] } });
return poi.getData().poiStyle.labelContent;
`) },
      { id: 'eid.clear', title: '通过 eid 删除', api: 'viewer.scene.clearByEids', description: '添加后 1 秒删除。', code: t(`
await viewer.scene.add(new sdk.Poi({ location: [0, 2.4, 0], eid: 'poi-to-delete' }));
await sleep(1000);
return await viewer.scene.clearByEids(['poi-to-delete']);
`) },
      { id: 'eid.error', title: '错误：eid 重复', api: 'viewer.scene.add', description: '同一场景内 eid 唯一。', expectError: true, code: t(`
await viewer.scene.add([new sdk.Poi({ location: [0, 2, 0], eid: 'dup' }), new sdk.Poi({ location: [1, 2, 0], eid: 'dup' })]);
`) },
    ],
  },
  {
    id: 'entity-name', title: 'EntityName 通用行为', examples: [
      { id: 'name.get', title: '通过名称获取', api: 'viewer.scene.getByEntityName', description: '模型的 entityName 即发布时的设备名称。', needsPump: pump, code: t(`
return viewer.scene.getByEntityName(['Pump 1', 'Valve 4']).map(e => ({ eid: e.eid, type: e.type }));
`) },
      { id: 'name.update', title: '通过名称更新', api: 'viewer.scene.updateByEntityName', description: '把名为“巡检点”的 POI 统一改色。', code: t(`
await viewer.scene.create({ type: 'Poi', entityName: '巡检点' }, [{ location: [-2, 2, 2] }, { location: [2, 2, 2] }]);
await sleep(500);
return (await viewer.scene.updateByEntityName(['巡检点'], { poiStyle: { markerNormalUrl: ${MARKER_ACTIVE} } })).length;
`) },
      { id: 'name.updates', title: '按名称分别更新', api: 'viewer.scene.updateByEntityNames', description: '每项带自己的 entityName 与要更新的字段。', code: t(`
await viewer.scene.add([new sdk.Poi({ location: [-2, 2, 2], entityName: 'A' }), new sdk.Poi({ location: [2, 2, 2], entityName: 'B' })]);
await viewer.scene.updateByEntityNames([
  { entityName: 'A', poiStyle: { labelContent: ['A 区', 'ffffff', '14'] } },
  { entityName: 'B', poiStyle: { labelContent: ['B 区', 'ffd23f', '14'] } },
]);
return viewer.scene.getByEntityName(['A', 'B']).map(e => e.getData().poiStyle.labelContent[0]);
`) },
      { id: 'name.focus', title: '通过名称聚焦', api: 'camera.focus(getByEntityName)', description: '聚焦名为 Valve 4 的阀门。', needsPump: pump, code: t(`
await viewer.camera.focus(viewer.scene.getByEntityName(['Valve 4']), 800);
return viewer.camera.getPose();
`) },
      { id: 'name.clear', title: '通过名称删除', api: 'viewer.scene.clearByEntityName', description: '删除名为“临时点”的覆盖物。', code: t(`
await viewer.scene.create({ type: 'Poi', entityName: '临时点' }, [{ location: [0, 2, 3] }, { location: [1, 2, 3] }]);
await sleep(600);
return await viewer.scene.clearByEntityName(['临时点']);
`) },
    ],
  },
  {
    id: 'custom-id', title: 'CustomId 通用行为', examples: [
      { id: 'cid.get', title: '通过 customId 获取', api: 'viewer.scene.getByCustomId', description: '模型的 customId 即业务设备 ID。', needsPump: pump, code: t(`
return viewer.scene.getByCustomId(['device-0001', 'device-0002']).map(e => e.getData());
`) },
      { id: 'cid.update', title: '通过 customId 更新', api: 'viewer.scene.updateByCustomId', description: '抬高 2 号泵（模型位姿实时生效）。', needsPump: pump, code: t(`
const [device] = await viewer.scene.updateByCustomId(['device-0002'], { location: [0, 1, 0], rotator: { yaw: 45 } });
await viewer.camera.focus(device, 500);
return device.getData();
`) },
      { id: 'cid.updates', title: '按 customId 分别更新', api: 'viewer.scene.updateByCustomIds', description: '多台设备各自移动到新位置。', needsPump: pump, code: t(`
await viewer.scene.updateByCustomIds([
  { customId: 'device-0001', location: [-4.5, 0, 1] },
  { customId: 'device-0003', location: [4.5, 0, 1] },
]);
await viewer.camera.focus(undefined, 600);
return viewer.scene.getByCustomId(['device-0001', 'device-0003']).map(e => e.getLocation());
`) },
      { id: 'cid.focus', title: '通过 customId 聚焦', api: 'camera.focus(getByCustomId)', description: '聚焦业务设备 device-0004。', needsPump: pump, code: t(`
await viewer.camera.focus(viewer.scene.getByCustomId(['device-0004']), 700);
`) },
      { id: 'cid.clear', title: '通过 customId 删除', api: 'viewer.scene.clearByCustomId', description: '删除业务 ID 为 device-0004 的阀门模型。', needsPump: pump, code: t(`
const removed = await viewer.scene.clearByCustomId(['device-0004']);
return { removed, models: viewer.scene.getByTypes(['Static']).map(e => e.customId) };
`) },
    ],
  },
  {
    id: 'operate', title: '实体操作行为', examples: [
      { id: 'operate.pick', title: '屏幕拾取', api: 'viewer.picking.pick', description: '拾取画面中心的模型。', code: t(`
const rect = overlay.getBoundingClientRect();
const hit = viewer.picking.pick(rect.width / 2, rect.height / 2);
if (hit) viewer.selection.set(hit.ref);
return hit || '画面中心没有模型';
`) },
      { id: 'operate.area', title: '获取指定区域内实体', api: 'viewer.picking.box', description: '框选画面中央区域内的设备并描边。', code: t(`
const rect = overlay.getBoundingClientRect();
const area = { x: rect.width * 0.2, y: rect.height * 0.2, width: rect.width * 0.6, height: rect.height * 0.6 };
const frame = document.createElement('div');
frame.style.cssText = 'position:absolute;border:1px dashed #7fd8ff;background:#2f8cff22;left:' + area.x + 'px;top:' + area.y + 'px;width:' + area.width + 'px;height:' + area.height + 'px';
overlay.append(frame);
const refs = viewer.picking.box(area, { mode: 'entity', match: 'intersect' });
if (refs.length) viewer.scene.setEntityOutline({ entities: refs.map(r => r.entityId), color: '7fd8ffff' });
return refs;
`) },
      { id: 'operate.boxSelect', title: '鼠标框选实体', api: 'viewer.picking.startBoxSelect', description: '进入框选模式，在三维视图中拖出矩形；运行其他示例会结束框选。', code: t(`
viewer.picking.startBoxSelect({ mode: 'entity' }).then(result => {
  log('框选结果', result.refs);
  if (result.refs.length) viewer.scene.setEntityOutline({ entities: result.refs.map(r => r.entityId), color: '5ff2ffff' });
}, error => log.warn('框选结束', error.code));
log('请在三维视图中按住左键拖出矩形');
`) },
      { id: 'operate.click', title: '鼠标点击实体', api: "events.on('entity.click')", description: '点击模型或覆盖物，返回 eid、类型、部件与点击坐标。', code: t(`
await viewer.scene.add(new sdk.Poi({ location: [0, 2.4, 2], entityName: '可点击 POI' }));
viewer.events.on('entity.click', e => log('entity.click', e ? { eid: e.eid, type: e.type, nodeKey: e.nodeKey, position: e.position } : null));
log('请在三维视图中点击模型或 POI');
`) },
      { id: 'operate.gizmo', title: 'Gizmo 变换', api: 'viewer.authoring.attachGizmo', description: '给 2 号泵挂移动手柄，拖动后触发 entity.transformed。', needsPump: pump, code: t(`
viewer.authoring.attachGizmo('device-0002', 'translate');
viewer.events.on('entity.transformed', e => log('entity.transformed', e));
log('请拖动三维视图中的坐标轴');
`) },
    ],
  },
  {
    id: 'selection', title: '选中实体操作', examples: [
      { id: 'selection.set', title: '选中实体', api: 'viewer.selection.set / get', description: '选中 2 号泵，显示描边并触发 selection.changed。', needsPump: pump, code: t(`
viewer.events.on('selection.changed', e => log('selection.changed', e));
viewer.selection.set({ entityId: 'device-0002' });
return viewer.selection.get();
`) },
      { id: 'selection.node', title: '选中部件', api: 'viewer.selection.set({ nodeKey })', description: '选中 1 号泵的外壳部件。', needsPump: pump, code: t(`
viewer.selection.set({ entityId: 'device-0001', nodeKey: 'cover' });
await viewer.camera.focus({ entityId: 'device-0001' }, 500);
return viewer.selection.get();
`) },
      { id: 'selection.isolate', title: '隔离显示', api: 'viewer.selection.isolate', description: '只显示 1 号泵，2 秒后恢复。', needsPump: pump, code: t(`
viewer.selection.isolate('device-0001');
await viewer.camera.focus({ entityId: 'device-0001' }, 500);
await sleep(2000);
viewer.selection.isolate(null);
`) },
      { id: 'selection.style', title: '选中样式', api: 'viewer.selection.setStyle', description: '选中高亮改为包围框。', needsPump: pump, code: t(`
viewer.selection.setStyle({ mode: 'box', color: '#5ff2ff' });
viewer.selection.set({ entityId: 'device-0003' });
return viewer.selection.getStyle();
`) },
      { id: 'selection.clear', title: '清除选中', api: 'viewer.selection.clear', description: '选中后 1 秒清除。', needsPump: pump, code: t(`
viewer.selection.set({ entityId: 'device-0001' });
await sleep(1000);
viewer.selection.clear();
return viewer.selection.get();
`) },
      { id: 'selection.error', title: '错误：部件不存在', api: 'viewer.selection.set', description: 'nodeKey 不存在时报错。', needsPump: pump, expectError: true, code: t(`
viewer.selection.set({ entityId: 'device-0001', nodeKey: 'missing-node' });
`) },
    ],
  },
  {
    id: 'style', title: '实体描边与高亮', examples: [
      { id: 'style.outline', title: '实体描边', api: 'entity.setEntityOutline', description: '对单个模型实体描边。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0002']);
device.setEntityOutline({ bOutline: true, color: 'ff3b4fff' });
`) },
      { id: 'style.outlineBatch', title: '批量描边（不可被遮挡）', api: 'viewer.scene.setEntityOutline', description: 'bCanbeOccluded=false 时被遮挡部分也显示描边。', needsPump: pump, code: t(`
viewer.scene.setEntityOutline({ entities: ['device-0001', 'device-0004'], bOutline: true, color: '2f8cffff', bCanbeOccluded: false });
await viewer.camera.flyTo({ id: 's', name: 's', position: [-12, 2, 2], target: [2, 0.6, -1] }, 700);
`) },
      { id: 'style.highlight', title: '实体高亮', api: 'entity.setEntityHighlight', description: '告警红、预警橙两种高亮。', needsPump: pump, code: t(`
const [a, b] = viewer.scene.getByCustomId(['device-0001', 'device-0003']);
a.setEntityHighlight({ bHighlight: true, color: 'ff4d4fff' });
b.setEntityHighlight({ bHighlight: true, color: 'ffb020ff' });
`) },
      { id: 'style.cancel', title: '取消描边与高亮', api: 'setEntityOutline/Highlight(false)', description: '设置后 1 秒取消。', needsPump: pump, code: t(`
const models = viewer.scene.getByTypes(['Static']);
viewer.scene.setEntityHighlight({ entities: models, bHighlight: true, color: '7a8796ff' });
viewer.scene.setEntityOutline({ entities: models, bOutline: true });
await sleep(1000);
viewer.scene.setEntityHighlight({ entities: models, bHighlight: false });
viewer.scene.setEntityOutline({ entities: models, bOutline: false });
`) },
      { id: 'style.error', title: '错误：POI 不支持描边', api: 'entity.setEntityOutline', description: '描边/高亮作用于模型实体；屏幕类覆盖物使用自身样式。', expectError: true, code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2, 0] }));
poi.setEntityOutline({ bOutline: true });
`) },
    ],
  },
  {
    id: 'batch', title: '批量行为', examples: [
      { id: 'batch.create', title: '批量创建（默认参数 + 批次）', api: 'viewer.scene.create(defaults, batch)', description: '共享样式，按网格放置 100 个 POI。', code: t(`
const batch = [];
for (let x = 0; x < 10; x++) for (let z = 0; z < 10; z++) batch.push({ location: [x * 1.5 - 6.75, 0.2, z * 1.5 - 6.75], customId: 'grid-' + x + '-' + z });
const started = performance.now();
const added = await viewer.scene.create({ type: 'Poi', poiStyle: { markerSize: [18, 26], labelVisible: false } }, batch);
await viewer.camera.flyTo({ id: 'g', name: 'grid', position: [0, 18, 14], target: [0, 0, 0] }, 600);
return { count: added.length, ms: Math.round(performance.now() - started) };
`) },
      { id: 'batch.creates', title: '批量创建（多类型 JSON）', api: 'viewer.scene.creates', description: '一次创建不同类型的覆盖物。', code: t(`
const added = await viewer.scene.creates([
  { type: 'Poi', location: [-3.5, 2.4, 0], poiStyle: { labelContent: ['POI', 'ffffff', '14'] } },
  { type: 'Text3D', location: [0, 0.05, 3], rotator: { pitch: -90 }, text3DStyle: { text: 'Text3D', color: 'ffd23fff' } },
  { type: 'Path', polyline: { coordinates: [[-5, 0, 2], [5, 0, 2]] }, pathStyle: { type: 'arrow', width: 0.6 } },
]);
return added.map(e => e.type + ':' + e.eid);
`) },
      { id: 'batch.locations', title: '批量设置坐标', api: 'viewer.scene.setLocations', description: '每个实体移动到各自的位置。', code: t(`
const pois = await viewer.scene.create({ type: 'Poi' }, [{ location: [-2, 2, 2] }, { location: [0, 2, 2] }, { location: [2, 2, 2] }]);
await sleep(500);
await viewer.scene.setLocations(pois.map((poi, i) => ({ entity: poi, location: [i * 2 - 2, 3 + i * 0.5, 2] })));
return pois.map(p => p.getLocation());
`) },
      { id: 'batch.updates', title: '批量分别更新', api: 'viewer.scene.updates', description: '多个实体各自更新不同字段。', code: t(`
const pois = await viewer.scene.create({ type: 'Poi' }, [{ location: [-2, 2, 2] }, { location: [2, 2, 2] }]);
await viewer.scene.updates([
  { entity: pois[0], data: { poiStyle: { labelContent: ['左', 'ffffff', '16'] } } },
  { entity: pois[1], data: { poiStyle: { labelContent: ['右', 'ffd23f', '16'] }, location: [2, 3, 2] } },
]);
return pois.map(p => p.getData().poiStyle.labelContent[0]);
`) },
      { id: 'batch.delete', title: '批量删除', api: 'viewer.scene.delete', description: '删除一组实体对象。', code: t(`
const pois = await viewer.scene.create({ type: 'Poi' }, [{ location: [-1, 2, 2] }, { location: [1, 2, 2] }]);
await sleep(500);
return await viewer.scene.delete(pois);
`) },
    ],
  },
  {
    id: 'events', title: '实体事件', examples: [
      { id: 'events.onClick', title: '实体点击回调', api: 'entity.onClick', description: '点击 POI 后飞到对应设备并切换激活图标。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0002']);
const box = viewer.scene.getBoundingBox([device])[0];
const [poi] = await viewer.scene.add(new sdk.Poi({
  location: [box.center[0], box.max[1] + 0.2, box.center[2]], entityName: '2 号泵',
  poiStyle: { markerNormalUrl: ${MARKER}, markerActivateUrl: ${MARKER_ACTIVE}, markerSize: [30, 44], labelContent: ['2 号泵', 'ffffff', '14'] },
}));
poi.onClick(async e => { log('onClick', e.eid); await viewer.camera.focus(device, 600); });
log('请点击 POI');
`) },
      { id: 'events.hover', title: '鼠标移入 / 移出', api: 'entity.onMouseEnter / onMouseOut', description: '移入模型时高亮，移出时取消。', needsPump: pump, code: t(`
for (const model of viewer.scene.getByTypes(['Static'])) {
  model.onMouseEnter(() => model.setEntityHighlight({ bHighlight: true, color: '5ff2ffff' }));
  model.onMouseOut(() => model.setEntityHighlight({ bHighlight: false }));
}
log('在三维视图中移动鼠标');
`) },
      { id: 'events.dblclick', title: '双击实体', api: 'entity.onDbClick', description: '双击设备聚焦；全局事件 entity.dblclick 同时触发。', needsPump: pump, code: t(`
for (const model of viewer.scene.getByTypes(['Static'])) model.onDbClick(e => viewer.camera.focus(model, 500));
viewer.events.on('entity.dblclick', e => log('entity.dblclick', e.eid, e.nodeKey || ''));
log('请双击设备');
`) },
      { id: 'events.global', title: '全局实体事件', api: "events.on('entity.mouseenter' / 'entity.mouseout')", description: '统一监听所有实体的移入移出。', code: t(`
viewer.events.on('entity.mouseenter', e => log('mouseenter', e.type, e.eid));
viewer.events.on('entity.mouseout', e => log('mouseout', e ? e.eid : '(离开全部实体)'));
log('移动鼠标经过模型或覆盖物');
`) },
      { id: 'events.locked', title: '锁定实体不响应交互', api: 'entity.setLocked', description: '锁定 1 号泵后，点击与悬停都不会命中它。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0001']);
await device.setLocked(true);
viewer.events.on('entity.click', e => log('click', e ? e.eid : null));
return { eid: device.eid, bLocked: device.bLocked };
`) },
      { id: 'events.camera', title: '相机变化事件', api: "events.on('camera.changed')", description: '监听相机运动（已节流 100ms）。', code: t(`
let count = 0;
const off = viewer.events.on('camera.changed', () => count++);
await viewer.camera.flyTo({ id: 'x', name: 'x', position: [12, 6, -8], target: [0, 0.5, 0] }, 1000);
off();
return '收到 ' + count + ' 次 camera.changed';
`) },
    ],
  },
  {
    id: 'poi', title: 'Poi 覆盖物', examples: [
      { id: 'poi.add', title: '添加 POI', api: 'new sdk.Poi + viewer.scene.add', description: '使用标记图、标签背景图和文字（wdpapi poiStyle 字段）。', code: t(`
const poi = new sdk.Poi({
  location: [0, 2.3, 0],
  poiStyle: {
    markerNormalUrl: ${MARKER}, markerActivateUrl: ${MARKER_ACTIVE}, markerSize: [30, 44],
    labelBgImageUrl: ${LABEL_BG}, labelBgSize: [150, 34], labelBgOffset: [14, 40],
    labelContent: ['2 号泵 运行中', 'ffffff', '14'], labelContentOffset: [14, 8], labelContentJustification: 'Left',
  },
  entityName: 'myName1', customId: 'my-poi-id', customData: { data: 'myCustomData' },
});
await viewer.scene.add(poi);
await viewer.camera.focus(poi, 600);
return poi.getData();
`) },
      { id: 'poi.update', title: '更新 POI 样式', api: 'poi.update', description: '修改文字、颜色和标签位置。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2.3, 0], customId: 'my-poi-id', poiStyle: { labelContent: ['原始', 'ffffff', '14'] } }));
await sleep(700);
await poi.update({ poiStyle: { labelContent: ['已更新：温度 82.3°C', 'ff6b6b', '16'], labelTop: true, textBoxWidth: 220 } });
return poi.getData().poiStyle;
`) },
      { id: 'poi.location', title: '设置 POI 坐标', api: 'poi.setLocation', description: '移动 POI 到另一台设备上方。', needsPump: pump, code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [-3.5, 2.3, 0], poiStyle: { labelContent: ['移动中', 'ffffff', '14'] } }));
await sleep(600);
await poi.setLocation([3.5, 2.3, 0]);
return poi.getLocation();
`) },
      { id: 'poi.visible', title: '显示 / 隐藏', api: 'poi.setVisible', description: '隐藏 1 秒后恢复。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2.3, 0] }));
await poi.setVisible(false);
await sleep(1000);
await poi.setVisible(true);
return poi.bVisible;
`) },
      { id: 'poi.visible2D', title: '按距离隐藏与缩放模式', api: 'visible2D.camera', description: 'hideDistance=12 米外隐藏；scaleMode=3D 时随距离缩放。', code: t(`
await viewer.scene.add([
  new sdk.Poi({ location: [-2, 2.3, 0], poiStyle: { labelContent: ['12 米外隐藏', 'ffffff', '14'] }, visible2D: { camera: { hideDistance: 12 } } }),
  new sdk.Poi({ location: [2, 2.3, 0], poiStyle: { labelContent: ['3D 缩放', 'ffffff', '14'] }, visible2D: { camera: { scaleMode: '3D' } } }),
]);
await viewer.camera.flyTo({ id: 'n', name: 'near', position: [0, 4, 8], target: [0, 1.5, 0] }, 600);
await sleep(600);
await viewer.camera.flyTo({ id: 'f', name: 'far', position: [0, 12, 22], target: [0, 1.5, 0] }, 800);
`) },
      { id: 'poi.get', title: '获取 POI 信息', api: 'viewer.scene.covering.get / poi.get', description: '列出场景中全部 POI。', code: t(`
await viewer.scene.create({ type: 'Poi' }, [{ location: [-1, 2, 0], customId: 'p1' }, { location: [1, 2, 0], customId: 'p2' }]);
const list = viewer.scene.covering.get('Poi');
return await Promise.all(list.map(p => p.get()));
`) },
      { id: 'poi.delete', title: '删除 POI', api: 'poi.delete', description: '添加后 1 秒删除。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2.3, 0] }));
await sleep(1000);
await poi.delete();
return { inScene: poi.inScene, count: viewer.scene.covering.get('Poi').length };
`) },
      { id: 'poi.window', title: 'POI + Window 弹窗', api: 'poi.onClick + new sdk.Window', description: '点击 POI 弹出设备信息窗，再次点击关闭。', needsPump: pump, code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2.3, 0], poiStyle: { labelContent: ['点我查看详情', 'ffffff', '14'] } }));
let win = null;
poi.onClick(async () => {
  if (win) { await win.delete(); win = null; return; }
  [win] = await viewer.scene.add(new sdk.Window({ location: [0, 2.6, 0], windowStyle: { url: '/windows/device-card.html?name=2%20号泵', size: [240, 150], offset: [0, 50] } }));
});
log('点击 POI 打开/关闭窗口');
`) },
      { id: 'poi.error', title: '错误：字段类型不符', api: 'new sdk.Poi', description: 'labelContent 必须是 [文字, HEXA 颜色, 字号]。', expectError: true, code: t(`
await viewer.scene.add(new sdk.Poi({ location: [0, 2, 0], poiStyle: { labelContent: ['文字', 'red', 14] } }));
`) },
    ],
  },
  {
    id: 'window', title: 'Window 覆盖物', examples: [
      { id: 'window.add', title: '添加 Window', api: 'new sdk.Window', description: '在设备上方挂接网页窗口（iframe，url / size / offset）。', needsPump: pump, code: t(`
const win = new sdk.Window({
  location: [0, 2, 0],
  windowStyle: { url: '/windows/device-card.html?name=2%20号泵', size: [240, 150], offset: [0, 10] },
  entityName: 'myWindow', customId: 'my-window-id',
});
await viewer.scene.add(win);
return win.getData();
`) },
      { id: 'window.update', title: '更新 Window', api: 'window.update', description: '切换页面并调整尺寸。', code: t(`
const [win] = await viewer.scene.add(new sdk.Window({ location: [0, 2, 0], windowStyle: { url: '/windows/device-card.html?name=设备', size: [240, 150] } }));
await sleep(800);
await win.update({ windowStyle: { url: '/windows/trend.html', size: [320, 180] } });
return win.getData().windowStyle;
`) },
      { id: 'window.location', title: '设置 Window 坐标', api: 'window.setLocation', description: '窗口跟随到另一台设备。', needsPump: pump, code: t(`
const [win] = await viewer.scene.add(new sdk.Window({ location: [-3.5, 2, 0], windowStyle: { url: '/windows/device-card.html?name=1%20号泵', size: [240, 150] } }));
await sleep(800);
await win.setLocation([3.5, 2, 0]);
return win.getLocation();
`) },
      { id: 'window.visible', title: '显示 / 隐藏 Window', api: 'window.setVisible', description: '隐藏 1 秒后恢复。', code: t(`
const [win] = await viewer.scene.add(new sdk.Window({ location: [0, 2, 0], windowStyle: { url: '/windows/trend.html', size: [300, 160] } }));
await win.setVisible(false);
await sleep(1000);
await win.setVisible(true);
`) },
      { id: 'window.delete', title: '删除 Window', api: 'window.delete', description: '添加后 1.5 秒删除。', code: t(`
const [win] = await viewer.scene.add(new sdk.Window({ location: [0, 2, 0], windowStyle: { url: '/windows/trend.html', size: [300, 160] } }));
await sleep(1500);
await win.delete();
return viewer.scene.covering.get('Window').length;
`) },
      { id: 'window.error', title: '错误：非法 url', api: 'new sdk.Window', description: '只允许 http(s) 或相对路径，拒绝 javascript: 等协议。', expectError: true, code: t(`
await viewer.scene.add(new sdk.Window({ location: [0, 2, 0], windowStyle: { url: 'javascript:alert(1)' } }));
`) },
    ],
  },
  {
    id: 'text3d', title: 'Text3D 覆盖物', examples: [
      { id: 'text3d.add', title: '添加三维文字', api: 'new sdk.Text3D', description: '地面上的三维文字（rotator 为角度制）。', code: t(`
const [text] = await viewer.scene.add(new sdk.Text3D({
  location: [-4, 0.05, 3], rotator: { pitch: -90, yaw: 0, roll: 0 }, scale3d: [1.2, 1.2, 1.2],
  text3DStyle: { text: '一号泵房', color: '1b60ffff', type: 'plain', outline: 0.4 },
}));
await viewer.camera.flyTo({ id: 't', name: 't', position: [0, 10, 10], target: [0, 0, 2] }, 600);
return text.getData();
`) },
      { id: 'text3d.types', title: '文字风格', api: 'text3DStyle.type', description: 'plain / reflection / metal / technology / classic / minimalist / industrial。', code: t(`
const types = ['plain', 'reflection', 'metal', 'technology', 'classic', 'minimalist', 'industrial'];
await viewer.scene.create({ type: 'Text3D', scale3d: [0.45, 0.45, 0.45], text3DStyle: { text: 'x', color: '4fd8ffff' } },
  types.map((type, i) => ({ location: [-1.9 + (i % 2) * 3.8, 0.2 + Math.floor(i / 2) * 1.0, 6], text3DStyle: { text: type, type } })));
await viewer.camera.flyTo({ id: 't', name: 't', position: [0, 2.2, 15], target: [0, 1.7, 6] }, 600);
`) },
      { id: 'text3d.transform', title: '旋转与缩放', api: 'text3d.setRotator / setScale3d', description: '竖排文字旋转后放大。', code: t(`
const [text] = await viewer.scene.add(new sdk.Text3D({ location: [0, 0.2, 3], text3DStyle: { text: '安全通道', portrait: true, color: '5ef2a0ff' } }));
await sleep(500);
await text.setRotator({ yaw: 45 });
await sleep(500);
await text.setScale3d([1.6, 1.6, 1.6]);
return text.getData();
`) },
      { id: 'text3d.face', title: '始终朝向相机', api: 'text3DStyle.faceToCamera', description: '转动相机，文字始终朝向镜头。', code: t(`
await viewer.scene.add(new sdk.Text3D({ location: [0, 2.6, 0], text3DStyle: { text: '中控区', faceToCamera: true, type: 'technology', color: '4fd8ffff' } }));
await viewer.camera.playTour([
  { id: 'a', name: 'a', position: [8, 4, 8], target: [0, 1.5, 0] },
  { id: 'b', name: 'b', position: [-8, 4, 8], target: [0, 1.5, 0] },
], signal);
`) },
      { id: 'text3d.delete', title: '删除三维文字', api: 'text3d.delete', description: '添加后删除。', code: t(`
const [text] = await viewer.scene.add(new sdk.Text3D({ location: [0, 0.2, 3], text3DStyle: { text: '临时文字' } }));
await sleep(800);
await text.delete();
return viewer.scene.covering.get('Text3D').length;
`) },
    ],
  },
  {
    id: 'path', title: 'Path 路径', examples: [
      { id: 'path.add', title: '添加路径', api: 'new sdk.Path', description: '流动箭头路径（pathStyle.type = arrow）。', code: t(`
const [path] = await viewer.scene.add(new sdk.Path({
  polyline: { coordinates: [[-6, 0, 2], [-2, 0, 2], [-2, 0, -2], [3, 0, -2], [6, 0, 1]] },
  pathStyle: { type: 'arrow', width: 0.8, speedupFactor: 1, opacity: 1, color: 'ff8a2aff' },
  entityName: 'myPath', customId: 'my-path-id',
}));
await viewer.camera.flyTo({ id: 'p', name: 'p', position: [0, 14, 10], target: [0, 0, 0] }, 600);
return path.getData();
`) },
      { id: 'path.types', title: '路径样式', api: 'pathStyle.type', description: '多种 wdpapi 路径样式并排对比。', code: t(`
const types = ['fit_solid', 'arrow', 'arrow_dot', 'dashed_dot', 'arrow_dashed', 'flash', 'scan_line', 'brimless_arrow', 'railway', 'dashed_line'];
await viewer.scene.create({ type: 'Path', pathStyle: { width: 0.5, opacity: 1, color: '4fd8ffff' } },
  types.map((type, i) => ({ polyline: { coordinates: [[-6, 0, -6 + i * 1.2], [6, 0, -6 + i * 1.2]] }, pathStyle: { type }, entityName: type })));
await viewer.camera.flyTo({ id: 'p', name: 'p', position: [0, 16, 8], target: [0, 0, -1] }, 600);
`) },
      { id: 'path.pipe', title: '管线', api: "pathStyle.type = round_pipe / square_pipe / pipe1 / pipe2", description: '三维管线，可叠加流动效果。', code: t(`
const types = ['round_pipe', 'square_pipe', 'pipe1', 'pipe2'];
await viewer.scene.create({ type: 'Path', pathStyle: { width: 0.35, opacity: 1, color: '3ccbb3ff' } },
  types.map((type, i) => ({ polyline: { coordinates: [[-6, 0.5 + i * 0.6, 3], [0, 0.5 + i * 0.6, 3], [0, 0.5 + i * 0.6, 5]] }, pathStyle: { type } })));
await viewer.camera.flyTo({ id: 'p', name: 'p', position: [-2, 4, 12], target: [-2, 1.2, 3] }, 600);
`) },
      { id: 'path.update', title: '更新路径', api: 'path.update', description: '切换样式、颜色与流速。', code: t(`
const [path] = await viewer.scene.add(new sdk.Path({ polyline: { coordinates: [[-6, 0, 2], [6, 0, 2]] }, pathStyle: { type: 'solid', width: 0.6 } }));
await sleep(700);
await path.update({ pathStyle: { type: 'arrow', color: '5ef2a0ff', speedupFactor: 3 } });
return path.getData().pathStyle;
`) },
      { id: 'path.visible', title: '显示 / 隐藏 / 删除', api: 'path.setVisible / delete', description: '隐藏、恢复后删除。', code: t(`
const [path] = await viewer.scene.add(new sdk.Path({ polyline: { coordinates: [[-6, 0, 2], [6, 0, 2]] }, pathStyle: { type: 'flash', opacity: 1 } }));
await path.setVisible(false); await sleep(600);
await path.setVisible(true); await sleep(600);
await path.delete();
`) },
      { id: 'path.error', title: '错误：样式类型', api: 'new sdk.Path', description: 'type 必须是 wdpapi 定义的路径样式。', expectError: true, code: t(`
await viewer.scene.add(new sdk.Path({ polyline: { coordinates: [[0, 0, 0], [1, 0, 0]] }, pathStyle: { type: 'rainbow' } }));
`) },
    ],
  },
  {
    id: 'parabola', title: 'Parabola 迁徙线', examples: [
      { id: 'parabola.add', title: '添加迁徙线', api: 'new sdk.Parabola', description: '两点之间的抛物线，topHeight 为弧顶高度。', needsPump: pump, code: t(`
const [line] = await viewer.scene.add(new sdk.Parabola({
  polyline: { coordinates: [[-3.5, 1.5, 0], [3.5, 1.5, 0]] },
  parabolaStyle: { topHeight: 3, topScale: 0.5, type: 'scanline', width: 0.12, color: 'ff2f82ff', gather: false },
}));
return line.getData();
`) },
      { id: 'parabola.multi', title: '多点迁徙线', api: 'polyline.coordinates（多点）', description: '中心泵向其他设备辐射。', needsPump: pump, code: t(`
const targets = [[-3.5, 1.2, 0], [3.5, 1.2, 0], [0, 1.2, -3.4]];
await viewer.scene.create({ type: 'Parabola', parabolaStyle: { topHeight: 2.5, type: 'arrow', width: 0.1, color: '4fd8ffff' } },
  targets.map(target => ({ polyline: { coordinates: [[0, 1.8, 0], target] } })));
await viewer.camera.flyTo({ id: 'p', name: 'p', position: [6, 8, 10], target: [0, 1, -1] }, 600);
`) },
      { id: 'parabola.update', title: '更新迁徙线', api: 'parabola.update', description: '改为向内聚集并提高弧顶。', code: t(`
const [line] = await viewer.scene.add(new sdk.Parabola({ polyline: { coordinates: [[-4, 0, 2], [4, 0, 2]] }, parabolaStyle: { type: 'solid' } }));
await sleep(700);
await line.update({ parabolaStyle: { type: 'scanline', gather: true, topHeight: 6, topScale: 0.3, color: 'ffd23fff' } });
return line.getData().parabolaStyle;
`) },
      { id: 'parabola.delete', title: '删除迁徙线', api: 'parabola.delete', description: '添加后删除。', code: t(`
const [line] = await viewer.scene.add(new sdk.Parabola({ polyline: { coordinates: [[-4, 0, 2], [4, 0, 2]] } }));
await sleep(800);
await line.delete();
`) },
    ],
  },
  {
    id: 'range', title: 'Range 区域轮廓', examples: [
      { id: 'range.add', title: '添加区域轮廓', api: 'new sdk.Range', description: '多边形围栏 + 底部填充，第二个环为内环（镂空）。', code: t(`
const [range] = await viewer.scene.add(new sdk.Range({
  polygon2D: {
    coordinates: [
      [[-7, -6], [7, -6], [7, 4], [-7, 4]],
      [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]],
    ],
    coordZ: 0,
  },
  rangeStyle: { type: 'loop_line', fillAreaType: 'block', height: 3, strokeWeight: 0.3, color: 'f853ffff', fillAreaColor: 'fa34008f', bBlocked: false },
  entityName: 'myRange', customId: 'my-range-id',
}));
await viewer.camera.flyTo({ id: 'r', name: 'r', position: [12, 12, 14], target: [0, 0, -1] }, 600);
return range.getData();
`) },
      { id: 'range.circle', title: '圆形区域', api: 'circlePolygon2D', description: '以设备为中心的圆形警戒区（雷达扫描填充）。', needsPump: pump, code: t(`
await viewer.scene.add(new sdk.Range({
  circlePolygon2D: { center: [0, 0], radius: 3 },
  rangeStyle: { type: 'wave', fillAreaType: 'radar', height: 2, color: 'ff4d4fff', fillAreaColor: 'ff4d4f88' },
}));
await viewer.camera.flyTo({ id: 'r', name: 'r', position: [6, 8, 8], target: [0, 0, 0] }, 600);
`) },
      { id: 'range.types', title: '围栏与填充样式', api: 'rangeStyle.type / fillAreaType', description: '六种围栏样式 × 填充样式。', code: t(`
const walls = ['wave', 'loop_line', 'grid', 'stripe', 'bias', 'box_solid'];
const fills = ['solid', 'block', 'block2', 'dot', 'dash_line', 'radar'];
await viewer.scene.create({ type: 'Range', rangeStyle: { height: 1.5, color: '4fd8ffff', fillAreaColor: '4fd8ff66' } },
  walls.map((type, i) => {
    const x = -7.5 + i * 3;
    return { polygon2D: { coordinates: [[[x, 4], [x + 2.4, 4], [x + 2.4, 6.4], [x, 6.4]]] }, rangeStyle: { type, fillAreaType: fills[i] } };
  }));
await viewer.camera.flyTo({ id: 'r', name: 'r', position: [0, 9, 14], target: [0, 0, 5] }, 600);
`) },
      { id: 'range.update', title: '更新区域', api: 'range.update', description: '修改高度、颜色与样式。', code: t(`
const [range] = await viewer.scene.add(new sdk.Range({ polygon2D: { coordinates: [[[-5, -5], [5, -5], [5, 3], [-5, 3]]] } }));
await sleep(700);
await range.update({ rangeStyle: { type: 'grid', height: 4, color: '5ef2a0ff', fillAreaType: 'dot', fillAreaColor: '5ef2a066' } });
return range.getData().rangeStyle;
`) },
      { id: 'range.delete', title: '显示 / 隐藏 / 删除', api: 'range.setVisible / delete', description: '隐藏、恢复后删除。', code: t(`
const [range] = await viewer.scene.add(new sdk.Range({ circlePolygon2D: { center: [0, 0], radius: 4 } }));
await range.setVisible(false); await sleep(600);
await range.setVisible(true); await sleep(600);
await range.delete();
`) },
      { id: 'range.error', title: '错误：同时给出两种形状', api: 'new sdk.Range', description: 'polygon2D 与 circlePolygon2D 只能二选一。', expectError: true, code: t(`
await viewer.scene.add(new sdk.Range({ polygon2D: { coordinates: [[[0, 0], [1, 0], [1, 1]]] }, circlePolygon2D: { center: [0, 0], radius: 1 } }));
`) },
    ],
  },
  {
    id: 'heatmap', title: 'HeatMap 热力图', examples: [
      { id: 'heatmap.add', title: '添加热力图', api: 'new sdk.HeatMap', description: '平面热力图，points.features = [{ point, value }]。', code: t(`
const features = [];
for (let i = 0; i < 120; i++) features.push({ point: [(Math.random() - 0.5) * 16, 0, (Math.random() - 0.5) * 12], value: Math.random() * 100 });
const [heat] = await viewer.scene.add(new sdk.HeatMap({
  points: { features },
  heatMapStyle: { type: 'plane', brushDiameter: 3, blendMode: 'additive', mappingValueRange: [1, 100], gradientSetting: ['3319ff00', '50ff7aff', '2dff09ff', 'ffd400ff', 'ff0000ff'] },
}));
await viewer.camera.flyTo({ id: 'h', name: 'h', position: [0, 16, 12], target: [0, 0, 0] }, 600);
return { points: heat.getData().points.features.length };
`) },
      { id: 'heatmap.mapping', title: '分段颜色映射', api: 'heatMapStyle.colorMapping', description: '按 valueArray / colorArray 分段着色。', code: t(`
const features = [];
for (let x = -6; x <= 6; x += 1.5) for (let z = -5; z <= 5; z += 1.5) features.push({ point: [x, 0, z], value: 50 + 50 * Math.sin(x / 3) * Math.cos(z / 3) });
await viewer.scene.add(new sdk.HeatMap({ points: { features }, heatMapStyle: { brushDiameter: 3, blendMode: 'max', colorMapping: { valueArray: [20, 50, 80], colorArray: ['00ffff', 'ffff00', 'ff0000'] } } }));
await viewer.camera.flyTo({ id: 'h', name: 'h', position: [0, 16, 12], target: [0, 0, 0] }, 600);
`) },
      { id: 'heatmap.update', title: '实时更新热力点', api: 'heatmap.update({ points })', description: '每秒刷新一次热力数据。', code: t(`
const make = () => Array.from({ length: 120 }, () => ({ point: [(Math.random() - 0.5) * 14, 0, (Math.random() - 0.5) * 10], value: Math.random() * 100 }));
const [heat] = await viewer.scene.add(new sdk.HeatMap({ points: { features: make() } }));
setInterval(() => { heat.update({ points: { features: make() } }).catch(e => log.error(e)); }, 1000);
log('热力数据每秒刷新，运行其他示例时停止');
`) },
      { id: 'heatmap.delete', title: '删除热力图', api: 'heatmap.delete', description: '添加后删除。', code: t(`
const [heat] = await viewer.scene.add(new sdk.HeatMap({ points: { features: [{ point: [0, 0, 0], value: 80 }] } }));
await sleep(800);
await heat.delete();
`) },
      { id: 'heatmap.error', title: '错误：映射值区间', api: 'new sdk.HeatMap', description: 'mappingValueRange 必须升序。', expectError: true, code: t(`
await viewer.scene.add(new sdk.HeatMap({ points: { features: [] }, heatMapStyle: { mappingValueRange: [100, 1] } }));
`) },
    ],
  },
  {
    id: 'vtk', title: 'Vtk 仿真结果', examples: [
      { id: 'vtk.add', title: '加载 VTK 应力云图', api: 'new sdk.Vtk', description: '加载 Abaqus 导出的 VTK legacy（二进制）结果，按 Mises 应力着色；数据单位 mm、Z 轴向上，锚点置于底面中心。source.url 也可为 file://E:/... （需平台配置 TWIN_FILE_ROOTS）或 dataset.json。', code: t(`
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: '/samples/bracket_stress.vtk' },
  placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' },
  location: [0, 0, 0],
  vtkStyle: { field: 'mises', colorMap: 'jet', legend: { title: 'Mises 应力' } },
}));
await viewer.camera.focus(vtk, 600);
const info = vtk.getInfo();
return { state: info.state, field: info.field, range: info.range, parts: info.parts, fields: vtk.getFields().map(f => f.name) };
`) },
      { id: 'vtk.field', title: '切换物理量与色带', api: 'vtk.setField / vtkStyle', description: '依次切换位移大小、位移 Z 分量（固定量程）与主应力，演示 colorMap / range。', code: t(`
const [vtk] = await viewer.scene.add(new sdk.Vtk({ source: { url: '/samples/bracket_stress.vtk' }, placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' } }));
await viewer.camera.focus(vtk, 400);
await vtk.setField('U_magnitude');
await vtk.update({ vtkStyle: { colorMap: 'viridis' } });
await sleep(800);
await vtk.update({ vtkStyle: { field: 'U3', colorMap: 'coolwarm', range: [-2e-17, 2e-17] } });
await sleep(800);
await vtk.update({ vtkStyle: { field: 'max_principal', colorMap: 'turbo', range: 'auto', showEdges: true } });
return vtk.getInfo().range;
`) },
      { id: 'vtk.sample', title: '点击取值', api: 'vtk.sample(position)', description: '注册点击事件，点击模型时输出最近节点上全部物理量；同时直接对包围盒中心取一次值。', code: t(`
const [vtk] = await viewer.scene.add(new sdk.Vtk({ source: { url: '/samples/bracket_stress.vtk' }, placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' } }));
await viewer.camera.focus(vtk, 400);
vtk.onClick(event => log('点击取值', vtk.sample(event.position)));
const sample = vtk.sample([0, 0.2, 0]);
return { part: sample.part, pointId: sample.pointId, mises: sample.values.mises, U: sample.values.U_magnitude };
`) },
      { id: 'vtk.frames', title: '多时间步动画', api: 'vtk.play / pause / seek', description: '用 source.frames 传入多帧文件（此处在浏览器内生成 12 帧温度场），range: global 统一所有帧量程后播放。', code: t(`
const frames = [];
for (let f = 0; f < 12; f++) {
  const n = 21; const pts = []; const values = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { pts.push(i / 2, 0, j / 2); values.push(Math.sin(i / 3 + f / 2) * Math.cos(j / 4)); }
  const text = ['# vtk DataFile Version 3.0', 'wave', 'ASCII', 'DATASET STRUCTURED_GRID', 'DIMENSIONS ' + n + ' 1 ' + n, 'POINTS ' + n * n + ' float', pts.join(' '),
    'POINT_DATA ' + n * n, 'SCALARS T float 1', 'LOOKUP_TABLE default', values.join(' ')].join('\\n');
  frames.push(URL.createObjectURL(new Blob([text])));
}
const [vtk] = await viewer.scene.add(new sdk.Vtk({ source: { url: frames[0], frames, times: frames.map((_, i) => i * 0.1) }, vtkStyle: { range: 'global', colorMap: 'coolwarm' }, location: [-5, 0.05, -5] }));
await viewer.camera.flyTo({ id: 'v', name: 'v', position: [0, 12, 10], target: [0, 0, 0] }, 500);
await vtk.play({ fps: 8 });
await sleep(1500);
await vtk.pause();
const paused = vtk.getInfo().currentFrame;
await vtk.seek(11);
return { frameCount: vtk.getInfo().frameCount, paused, now: vtk.getInfo().currentFrame, range: vtk.getInfo().range };
`) },
      { id: 'vtk.error', title: '错误：字段不存在', api: 'new sdk.Vtk', description: '指定的 vtkStyle.field 不在数据中时加载失败并列出可用字段。', expectError: true, code: t(`
await viewer.scene.add(new sdk.Vtk({ source: { url: '/samples/bracket_stress.vtk' }, vtkStyle: { field: 'temperature' } }));
`) },
      { id: 'vtk.volume', title: '点云 + 粒子流动', api: 'vtkVolume', description: '服务端把体网格降采样为点云与速度网格（缓存），浏览器按速度场推进粒子。示例为合成的旋流管道；真实数据把 url 换成 dataset.json / .case 即可（如喷管算例）。', code: t(`
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: '/samples/duct_flow.vtk' },
  vtkStyle: { field: 'p', colorMap: 'coolwarm', opacity: 0.15 },
  vtkVolume: { enabled: true, mode: 'both', points: 20000, pointSize: 3, pointOpacity: 0.25, particles: { count: 4000, speed: 1, trail: 0.4 } },
}));
await viewer.camera.flyTo({ id: 'v', name: 'v', position: [2, 3, 4], target: [2, 0.5, 0.5] }, 600);
await sleep(1500);
await vtk.update({ vtkVolume: { enabled: true, mode: 'particles', particles: { count: 8000, color: '00e5ffff', trail: 0.6 } } });
return vtk.getInfo().volume;
`) },
    ],
  },
  {
    id: 'highlight-area', title: 'HighlightArea 高亮区域', examples: [
      { id: 'harea.add', title: '添加高亮区域', api: 'new sdk.HighlightArea', description: '区域内着色，区域外压暗并描边。', needsPump: pump, code: t(`
const [area] = await viewer.scene.add(new sdk.HighlightArea({
  polygon2D: { coordinates: [[[-5.5, -1.5], [-1.5, -1.5], [-1.5, 1.5], [-5.5, 1.5]]] },
  highlightAreaStyle: { interiorColor: 'ffd23f40', exteriorColor: '00000099', exteriorOutlineColor: 'ffd23fff', bFeathering: true },
}));
await viewer.camera.flyTo({ id: 'h', name: 'h', position: [-3, 9, 8], target: [-3, 0, 0] }, 600);
return area.getData();
`) },
      { id: 'harea.update', title: '更新高亮区域', api: 'highlightArea.update', description: '移动到另一区域并改色。', needsPump: pump, code: t(`
const [area] = await viewer.scene.add(new sdk.HighlightArea({ polygon2D: { coordinates: [[[-5.5, -1.5], [-1.5, -1.5], [-1.5, 1.5], [-5.5, 1.5]]] } }));
await sleep(800);
await area.update({ polygon2D: { coordinates: [[[1.5, -1.5], [5.5, -1.5], [5.5, 1.5], [1.5, 1.5]]] }, highlightAreaStyle: { interiorColor: '4fd8ff40', exteriorOutlineColor: '4fd8ffff' } });
`) },
      { id: 'harea.delete', title: '删除高亮区域', api: 'highlightArea.delete', description: '添加后删除。', code: t(`
const [area] = await viewer.scene.add(new sdk.HighlightArea({ polygon2D: { coordinates: [[[-2, -2], [2, -2], [2, 2], [-2, 2]]] } }));
await sleep(800);
await area.delete();
`) },
    ],
  },
  {
    id: 'static', title: 'Static 模型实体', examples: [
      { id: 'static.add', title: '添加模型', api: 'new sdk.Static', description: '用场景已引用的资产新增一台泵（空场景也可用）。', code: t(`
const asset = viewer.scene.getDocument().assets.find(a => a.assetId === 'p0-pump');
if (!asset) throw new Error('当前场景没有引用 p0-pump 资产');
const [model] = await viewer.scene.add(new sdk.Static({
  asset: { assetId: asset.assetId, assetRevision: asset.assetRevision },
  location: [0, 0, 3.5], rotator: { yaw: 90 }, scale3d: [1.2, 1.2, 1.2],
  entityName: '新增泵', customId: 'pump-new',
}));
await viewer.camera.focus(model, 600);
return model.getData();
`) },
      { id: 'static.transform', title: '坐标 / 旋转 / 缩放', api: 'model.setLocation / setRotator / setScale3d', description: '依次移动、旋转、放大 3 号泵。', needsPump: pump, code: t(`
const [model] = viewer.scene.getByCustomId(['device-0003']);
await model.setLocation([3.5, 0.5, 1]); await sleep(400);
await model.setRotator({ yaw: 60 }); await sleep(400);
await model.setScale3d([1.3, 1.3, 1.3]);
return model.getData();
`) },
      { id: 'static.rename', title: '修改名称与业务数据', api: 'model.update({ entityName, customData })', description: '改名并写入 customData。', needsPump: pump, code: t(`
const [model] = viewer.scene.getByCustomId(['device-0001']);
await model.update({ entityName: '1 号泵（检修中）', customData: { owner: '张工', since: '2026-10-29' } });
return { entityName: model.entityName, customData: model.customData };
`) },
      { id: 'static.delete', title: '删除模型', api: 'model.delete', description: '删除 4 号阀门。', needsPump: pump, code: t(`
const [valve] = viewer.scene.getByCustomId(['device-0004']);
await valve.delete();
return viewer.scene.getByTypes(['Static']).map(e => e.eid);
`) },
      { id: 'static.error', title: '错误：资产未被场景引用', api: 'new sdk.Static', description: '模型资产必须已在场景 assets 中。', expectError: true, code: t(`
await viewer.scene.add(new sdk.Static({ asset: { assetId: 'missing-asset', assetRevision: 'r1' } }));
`) },
    ],
  },
  {
    id: 'animation', title: '模型动画', examples: [
      { id: 'animation.play', title: '播放模型动画', api: 'viewer.animations.playClip', description: '播放 GLB 内置 RotorCycle 动画（循环）。', needsPump: pump, code: t(`
await viewer.camera.focus({ entityId: 'device-0001' }, 400);
viewer.animations.playClip('device-0001', 'RotorCycle', { loop: true });
return viewer.animations.getState();
`) },
      { id: 'animation.control', title: '暂停 / 继续 / 倍速', api: 'pause / resume / setRate', description: '暂停 1 秒后以 3 倍速继续。', needsPump: pump, code: t(`
viewer.animations.playClip('device-0001', 'RotorCycle', { loop: true });
await sleep(800);
viewer.animations.pause();
await sleep(1000);
viewer.animations.setRate(3);
viewer.animations.resume();
return viewer.animations.getState();
`) },
      { id: 'animation.seek', title: '跳转进度', api: 'viewer.animations.seek', description: '暂停后依次跳到 0%、25%、50%、75%。', needsPump: pump, code: t(`
viewer.animations.playClip('device-0001', 'RotorCycle', { loop: false });
viewer.animations.pause();
const duration = viewer.animations.getState().durationMs;
for (const ratio of [0, 0.25, 0.5, 0.75]) { viewer.animations.seek(duration * ratio); await sleep(400); }
return viewer.animations.getState();
`) },
      { id: 'animation.events', title: '动画事件', api: 'animation.started / finished / cancelled', description: '单次播放并监听事件。', needsPump: pump, code: t(`
for (const name of ['animation.started', 'animation.finished', 'animation.cancelled']) viewer.events.on(name, s => log(name, s.name));
viewer.animations.playClip('device-0002', 'RotorCycle', { loop: false });
viewer.animations.setRate(2);
await sleep(1500);
viewer.animations.stop();
`) },
      { id: 'animation.error', title: '错误：动画不存在', api: 'viewer.animations.playClip', description: '找不到动画名称时返回 E_NOT_FOUND。', needsPump: pump, expectError: true, code: t(`
viewer.animations.playClip('device-0001', 'NoSuchClip');
`) },
    ],
  },
  {
    id: 'tools', title: '工具（剖切 / 测量 / 坐标）', examples: [
      { id: 'tools.section', title: '剖切', api: 'viewer.clipping.setPlane', description: '沿 X 轴剖切，保留 x < 0.3 的部分。', code: t(`
viewer.clipping.setPlane([-1, 0, 0], 0.3);
await viewer.camera.flyTo({ id: 'cut', name: 'cut', position: [6, 3, 6], target: [0, 0.6, 0] }, 600);
`) },
      { id: 'tools.sectionSweep', title: '剖切扫描', api: 'setPlane（逐帧）/ clear', description: '剖切面从上往下扫描后结束剖切。', code: t(`
for (let h = 2.5; h >= 0; h -= 0.05) { viewer.clipping.setPlane([0, -1, 0], h); await sleep(30); }
viewer.clipping.clear();
`) },
      { id: 'tools.measure', title: '测量', api: 'viewer.measurements.enable', description: '开启测距后在模型表面点击两点。', code: t(`
viewer.measurements.start();
viewer.events.on('measurement.changed', m => log('测量', m.points.length, m.distance === null ? '' : m.distance.toFixed(3) + ' m'));
log('请在模型表面依次点击两个点');
`) },
      { id: 'tools.distance', title: '两点距离', api: 'viewer.measurements.distance', description: '计算 1 号泵与 3 号泵的距离（米）。', needsPump: pump, code: t(`
const [a, b] = viewer.scene.getByCustomId(['device-0001', 'device-0003']).map(e => e.getLocation());
return viewer.measurements.distance(a, b);
`) },
      { id: 'tools.worldToScreen', title: '世界坐标转屏幕坐标', api: 'viewer.coordinates.worldToScreen', description: '把原点投影到屏幕并放一个标记。', code: t(`
const point = viewer.coordinates.worldToScreen([0, 0, 0]);
const dot = document.createElement('div');
dot.style.cssText = 'position:absolute;width:14px;height:14px;margin:-7px;border-radius:50%;background:#ffdb4d;box-shadow:0 0 12px #ffdb4d';
dot.style.left = point.x + 'px'; dot.style.top = point.y + 'px';
overlay.append(dot);
return point;
`) },
      { id: 'tools.error', title: '错误：剖切法向量为零', api: 'viewer.clipping.setPlane', description: '法向量不能为零。', expectError: true, code: t(`
viewer.clipping.setPlane([0, 0, 0], 1);
`) },
    ],
  },
  {
    id: 'scene', title: '场景', examples: [
      { id: 'scene.document', title: '读取场景文档', api: 'viewer.scene.getDocument', description: '发布版本的场景文档（模型实体、资产、视点、环境）。', code: t(`
const doc = viewer.scene.getDocument();
return { sceneId: doc.sceneId, revision: viewer.scene.getRevision(), entities: doc.entities.length, assets: doc.assets.map(a => a.assetId), bookmarks: doc.bookmarks, environment: doc.environment };
`) },
      { id: 'scene.reload', title: '卸载并重新加载', api: 'viewer.scene.unload / load', description: '观察加载进度事件。', code: t(`
const doc = viewer.scene.getDocument();
viewer.events.on('scene.progress', p => log('progress', p.stage, p.completed + '/' + p.total));
viewer.scene.unload();
await sleep(800);
await viewer.scene.load(doc);
return viewer.getState();
`) },
      { id: 'scene.environment', title: '修改背景色', api: 'viewer.scene.load（environment）', description: '修改文档 environment 后重新加载。', code: t(`
const doc = viewer.scene.getDocument();
doc.environment = { background: '#2b1f3a', ground: false };
await viewer.scene.load(doc);
return viewer.scene.getDocument().environment;
`) },
      { id: 'scene.error', title: '错误：非法场景文档', api: 'viewer.scene.load', description: '文档校验失败时当前场景不受影响。', expectError: true, code: t(`
await viewer.scene.load({ ...viewer.scene.getDocument(), coordinateSystem: { unit: 'mm' } });
`) },
    ],
  },
  {
    id: 'renderer', title: '截图与渲染', examples: [
      { id: 'renderer.screenshot', title: '截图', api: 'viewer.viewport.capture', description: '截取当前画面（含 POI 与三维覆盖物，不含 Window 网页）。', code: t(`
await viewer.scene.add(new sdk.Poi({ location: [0, 2.3, 0], poiStyle: { labelContent: ['截图标记', 'ffffff', '14'] } }));
const blob = await viewer.viewport.capture({ type: 'image/png' });
log('截图', blob);
return { type: blob.type, bytes: blob.size };
`) },
      { id: 'renderer.hd', title: '高清截图', api: "viewport.capture({ scale: 2, type: 'image/jpeg' })", description: '2 倍分辨率 JPEG。', code: t(`
const blob = await viewer.viewport.capture({ type: 'image/jpeg', quality: 0.9, scale: 2 });
const bitmap = await createImageBitmap(blob);
return { bytes: blob.size, width: bitmap.width, height: bitmap.height };
`) },
      { id: 'renderer.pixelRatio', title: '渲染分辨率倍率', api: 'viewer.viewport.setPixelRatio', description: '降低到 0.5 再升到 1.5。', code: t(`
viewer.viewport.setPixelRatio(0.5);
await sleep(1200);
viewer.viewport.setPixelRatio(1.5);
return viewer.diagnostics.getMetrics().pixelRatio;
`) },
      { id: 'renderer.error', title: '错误：截图倍率越界', api: 'viewer.viewport.capture', description: 'scale 只允许 0.5–4。', expectError: true, code: t(`
await viewer.viewport.capture({ scale: 10 });
`) },
    ],
  },
  {
    id: 'diagnostics', title: '调试与诊断', examples: [
      { id: 'diag.capabilities', title: '版本与能力', api: 'viewer.getState / getCapabilities', description: '视图状态、可用与不可用能力。', code: t(`
log('state =', viewer.getState());
return viewer.getCapabilities();
`) },
      { id: 'diag.metrics', title: '运行指标', api: 'viewer.diagnostics.getMetrics', description: 'FPS、帧时间、DrawCall、覆盖物数量、监听数等。', code: t(`
viewer.diagnostics.reset();
await sleep(1000);
return viewer.diagnostics.getMetrics();
`) },
      { id: 'diag.export', title: '导出诊断包', api: 'viewer.diagnostics.exportSession', description: '版本、能力与指标，可附在问题报告中。', code: t(`
return viewer.diagnostics.exportSession();
`) },
      { id: 'diag.markers', title: '大批量标注点', api: 'viewer.annotations.set', description: '一次绘制上千个轻量标注点（单次 DrawCall），用于压测与密集标记。', code: t(`
const list = [];
for (let i = 0; i < 2000; i++) list.push({ id: 'm' + i, entityId: viewer.scene.getByTypes(['Static'])[0].eid, position: [(Math.random() - 0.5) * 20, Math.random() * 3, (Math.random() - 0.5) * 16] });
viewer.annotations.set(list);
return viewer.diagnostics.getMetrics().annotations;
`) },
    ],
  },
  {
    id: 'platform', title: '平台接口', examples: [
      { id: 'platform.session', title: '当前会话', api: 'platform.session', description: '返回当前登录角色。', code: t(`
return await platform.session();
`) },
      { id: 'platform.scenes', title: '场景列表与版本', api: 'platform.listScenes / releases', description: '列出场景及其已发布版本。', code: t(`
const scenes = await platform.listScenes();
const result = [];
for (const scene of scenes) result.push({ ...scene, releases: (await platform.releases(scene.sceneId)).map(r => r.revision) });
return result;
`) },
      { id: 'platform.release', title: '读取发布版本', api: 'platform.release', description: '读取当前场景的发布清单。', code: t(`
const release = await platform.release(ctx.sceneId === 'debug-empty' ? 'line-a' : ctx.sceneId || 'line-a');
return { revision: release.revision, entities: release.document.entities.length, assets: release.document.assets };
`) },
      { id: 'platform.assets', title: '资产与转换任务', api: 'platform.listAssets / listJobs', description: '列出资产版本与转换任务。', code: t(`
const assets = await platform.listAssets();
const jobs = await platform.listJobs();
return { assets: assets.map(a => ({ id: a.assetId, revision: a.assetRevision, nodes: a.metadata.nodes.length })), jobs: jobs.slice(0, 5).map(j => ({ id: j.id, status: j.status })) };
`) },
      { id: 'platform.model', title: '动态加载资产库模型', api: 'platform.registerAsset / scene.add', description: '读取一个已入库版本，注册哈希引用并添加模型；可将 assetId/revision 替换为自己的导入结果。', code: t(`
const assets = await platform.listAssets();
const asset = assets.find(item => !item.report.synthetic) || assets[0];
if (!asset) throw new Error('请先在资产编辑器导入并校验模型');
await platform.registerAsset(viewer, asset.assetId, asset.assetRevision);
const [model] = await viewer.scene.add({
  type: 'Static', entityName: asset.name, customId: 'imported-model-demo',
  asset: { assetId: asset.assetId, assetRevision: asset.assetRevision },
  location: [0, 0, 0]
});
await viewer.camera.focus(model, 0);
return { eid: model.eid, assetRevision: asset.assetRevision, bounds: viewer.scene.getBoundingBox([model]) };
`) },
      { id: 'platform.error', title: '错误：场景不存在', api: 'platform.release', description: '平台返回 E_NOT_FOUND，并携带请求编号。', expectError: true, code: t(`
await platform.release('no-such-scene');
`) },
    ],
  },
];

for (const group of groups) {
  if (group.id === 'camera') group.examples.push(...cameraExtras);
  group.examples.push(...(exitExtras[group.id] || []));
}
groups.splice(groups.findIndex(group => group.id === 'tools') + 1, 0, ...extraGroups);
groups.unshift(dslGroup);
export const examples = groups.flatMap(group => group.examples.map(example => ({ ...example, group: group.id })));
export function findExample(id: string) { return examples.find(example => example.id === id) || null; }

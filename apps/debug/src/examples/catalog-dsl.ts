import type { ExampleGroup } from './catalog';

const t = (lines: string) => lines.trim() + '\n';
const REQUIRE = `const dsl = sdk.createDslSession(viewer, { interactions: false });
if (!dsl.semantics) throw new Error('当前案例没有 DSL semantics：请在案例中心「导入 DSL 场景包」并发布后，在上方选择该案例');`;

/** Scene-side DSL contract (0.1.0-draft) commands; require a case imported from a DSL bundle. */
export const dslGroup: ExampleGroup = {
  id: 'dsl', title: 'DSL 场景契约', examples: [
    { id: 'dsl.entities', title: '业务实体与场景实例', api: 'sdk.createDslSession', needsDsl: true, description: '创建 DSL 会话，读取 sceneInstanceId 与全部业务实体（id / kind / 渲染引用 / 能力）。', code: t(`
${REQUIRE}
log('sceneInstanceId', dsl.sceneInstanceId, '合同', dsl.semantics.contract, '来源', dsl.semantics.source);
return dsl.entities().map(entity => ({ id: entity.id, name: entity.name, kind: entity.kind, ref: entity.ref, capabilities: entity.capabilities }));
`) },
    { id: 'dsl.focus', title: 'camera.focus 逐个聚焦', api: 'dsl.execute', needsDsl: true, description: '对每个具备 camera.focus 能力的业务实体执行聚焦；镜头到位后才返回 succeeded。', code: t(`
${REQUIRE}
const results = [];
for (const entity of dsl.entities().filter(item => item.capabilities.includes('camera.focus'))) {
  const result = await dsl.execute({ commandId: 'focus-' + entity.id, type: 'camera.focus', payload: { entityId: entity.id, durationMs: 700 } });
  log(entity.id, result.status, result.data || result.error);
  results.push(result);
  await sleep(300);
}
return results.map(item => item.status);
`) },
    { id: 'dsl.flyToView', title: 'camera.flyToView 预设视角', api: 'dsl.execute', needsDsl: true, description: '依次飞到场景 DSL 定义的预设视角，最后 camera.reset 回到初始视角。', code: t(`
${REQUIRE}
for (const view of dsl.semantics.views) {
  const result = await dsl.execute({ commandId: 'view-' + view.id, type: 'camera.flyToView', payload: { viewId: view.id, durationMs: 800 } });
  log(view.id, 'fov', view.fov ?? '—', result.status);
  await sleep(300);
}
return dsl.execute({ commandId: 'reset-view', type: 'camera.reset', payload: { durationMs: 800 } });
`) },
    { id: 'dsl.inspect', title: '巡检：选中 + 高亮 + 隐藏屋顶', api: 'dsl.execute', needsDsl: true, description: '对应场景包 commands.json：选中告警设备、按通道高亮、临时隐藏屋顶，再清除并 scene.resetSession。', code: t(`
${REQUIRE}
const target = dsl.entities({ id: 'AC-N03' })[0] || dsl.entities({ kind: 'equipment.air-conditioner' })[0] || dsl.entities()[0];
const roofs = dsl.entities({ kind: 'building.roof' }).map(entity => entity.id);
const steps = [
  { type: 'selection.set', payload: { entityIds: [target.id] } },
  { type: 'highlight.set', payload: { entityIds: [target.id], channelId: 'inspection' } },
  { type: 'camera.focus', payload: { entityId: target.id, durationMs: 800 } },
  ...(roofs.length ? [{ type: 'visibility.set', payload: { entityIds: roofs, visible: false } }] : []),
];
const results = [];
for (const [index, step] of steps.entries()) results.push(await dsl.execute({ commandId: 'inspect-' + index, ...step }));
await sleep(1500);
results.push(await dsl.execute({ commandId: 'inspect-clear', type: 'highlight.clear', payload: { channelId: 'inspection' } }));
results.push(await dsl.execute({ commandId: 'inspect-reset', type: 'scene.resetSession', payload: {} }));
return results.map(item => item.type + ' → ' + item.status);
`) },
    { id: 'dsl.guards', title: '幂等、冲突与过期实例', api: 'dsl.execute', needsDsl: true, description: '同 commandId 同参数幂等；同 ID 不同参数返回 COMMAND_ID_CONFLICT；旧 sceneInstanceId 返回 STALE_SCENE_INSTANCE；未知实体返回 ENTITY_NOT_FOUND。', code: t(`
${REQUIRE}
const id = dsl.entities()[0].id;
const other = sdk.createDslSession(viewer, { interactions: false });
log('同一次加载的两个会话共享 sceneInstanceId', other.sceneInstanceId === dsl.sceneInstanceId, viewer.scene.getInstanceId());
other.dispose();
const first = dsl.execute({ commandId: 'same', type: 'selection.set', payload: { entityIds: [id] } });
const again = dsl.execute({ commandId: 'same', type: 'selection.set', payload: { entityIds: [id] } });
log('幂等（同一 Promise）', first === again);
const conflict = await dsl.execute({ commandId: 'same', type: 'selection.set', payload: { entityIds: [] } });
const stale = await dsl.execute({ commandId: 'stale', sceneInstanceId: 'scene-run-old', type: 'camera.reset', payload: {} });
const missing = await dsl.execute({ commandId: 'missing', type: 'camera.focus', payload: { entityId: 'NO-SUCH-ENTITY' } });
await dsl.execute({ commandId: 'guards-reset', type: 'scene.resetSession', payload: {} });
return { conflict: conflict.error, stale: stale.error, missing: missing.error };
`) },
    { id: 'dsl.superseded', title: '新相机命令替代旧命令', api: 'dsl.execute', needsDsl: true, description: '连续发出两个聚焦，旧命令以 cancelled / COMMAND_SUPERSEDED 终结，新命令 succeeded。', code: t(`
${REQUIRE}
const [a, b] = dsl.entities().filter(item => item.capabilities.includes('camera.focus'));
const older = dsl.execute({ commandId: 'older', type: 'camera.focus', payload: { entityId: a.id, durationMs: 1500 } });
await sleep(200);
const newer = dsl.execute({ commandId: 'newer', type: 'camera.focus', payload: { entityId: (b || a).id, durationMs: 600 } });
return { older: await older, newer: await newer };
`) },
    { id: 'dsl.interactions', title: '点击交互（interactions）', api: 'sdk.createDslSession', needsDsl: true, description: '开启场景 interactions：在三维视图中点击设备，按 DSL 定义依次执行 selection.set → camera.focus。10 秒内的结果打印在日志中。', code: t(`
const dsl = sdk.createDslSession(viewer, { interactions: true, onResult: (result) => log('interaction', result.type, result.status, result.data || result.error) });
if (!dsl.semantics) throw new Error('当前案例没有 DSL semantics');
log('请在三维视图中点击任一设备（10 秒）', dsl.semantics.interactions.length, '条交互');
await sleep(10000);
dsl.dispose();
return 'done';
`) },
    { id: 'dsl.nodeVisibility', title: '部件显隐（底层 API）', api: 'viewer.hierarchy.setNodeVisible', needsDsl: true, description: 'DSL visibility.set 的底层能力：按 { entityId, nodeKey } 隐藏语义节点子树，showAllNodes 恢复。', code: t(`
${REQUIRE}
const refs = dsl.entities({ kind: 'building.roof' }).map(entity => dsl.resolve(entity.id));
viewer.hierarchy.setNodeVisible(refs.length ? refs : [dsl.resolve(dsl.entities()[0].id)], false);
log('已隐藏', viewer.hierarchy.getHiddenNodes());
await sleep(1500);
viewer.hierarchy.showAllNodes();
return viewer.hierarchy.getHiddenNodes().length;
`) },
  ],
};

import type { Example, ExampleGroup } from './catalog';

const pump = true;
const t = (lines: string) => lines.trim() + '\n';

/** Camera examples appended to the Camera group. */
export const cameraExtras: Example[] = [
  { id: 'camera.resetPose', title: '复位相机', api: 'viewer.camera.resetPose', description: '飞到别处后复位到场景初始视角。', code: t(`
await viewer.camera.flyTo({ id: 'x', name: 'x', position: [20, 15, -20], target: [0, 0, 0] }, 600);
await sleep(300);
await viewer.camera.resetPose(800);
return viewer.camera.getPose();
`) },
  { id: 'camera.move', title: '相机平移', api: 'viewer.camera.move', description: '向前、向右、向上各平移一段距离。', code: t(`
await viewer.camera.move({ direction: 'forward', distance: 4, durationMs: 600 });
await viewer.camera.move({ direction: 'right', distance: 3, durationMs: 600 });
await viewer.camera.move({ direction: 'up', distance: 2, durationMs: 600 });
return viewer.camera.getPose();
`) },
  { id: 'camera.rotate', title: '相机旋转', api: 'viewer.camera.rotate', description: '绕目标点向左转 90°，再向上 20°。', code: t(`
await viewer.camera.rotate({ direction: 'left', angle: 90, durationMs: 800 });
await viewer.camera.rotate({ direction: 'up', angle: 20, durationMs: 500 });
return viewer.camera.getPose();
`) },
  { id: 'camera.selfRotate', title: '开启相机自转', api: 'viewer.camera.toggleSelfRotate(true)', description: '展厅模式：相机绕目标点持续旋转。用“关闭相机自转”示例或 toggleSelfRotate(false) 退出。', code: t(`
viewer.camera.toggleSelfRotate(true, { speed: 20, direction: 'CounterClockwise' });
return { selfRotating: viewer.camera.isSelfRotating() };
`) },
  { id: 'camera.selfRotateOff', title: '关闭相机自转', api: 'viewer.camera.toggleSelfRotate(false)', description: '开启 2 秒后关闭。', code: t(`
viewer.camera.toggleSelfRotate(true, { speed: 30 });
await sleep(2000);
viewer.camera.toggleSelfRotate(false);
return { selfRotating: viewer.camera.isSelfRotating() };
`) },
  { id: 'camera.follow', title: '相机跟随', api: 'viewer.camera.follow / stopFollow', description: '设备沿路线移动，相机跟随；5 秒后结束跟随。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0003']);
viewer.motion.playLocation({ entity: device, locations: [[3.5, 0, 0], [3.5, 0, 6], [-3.5, 0, 6], [-3.5, 0, 3]], duration: 6, turnAlong: true });
await viewer.camera.follow(device, { durationMs: 500 });
log('跟随中', viewer.camera.getFollow());
await sleep(5000);
viewer.camera.stopFollow();
return viewer.camera.getFollow();
`) },
  { id: 'camera.speed', title: '相机速度', api: 'viewer.camera.setSpeed / resetSpeed', description: '把鼠标旋转与缩放速度调为 3 倍，用鼠标体验；resetSpeed() 恢复。', code: t(`
const speed = viewer.camera.setSpeed({ rotateSpeed: 3, zoomSpeed: 3, panSpeed: 2 });
log('当前速度', speed, '运行其他示例时自动恢复，或调用 viewer.camera.resetSpeed()');
return speed;
`) },
  { id: 'camera.fps', title: '第一人称（FPS）', api: "viewer.camera.setMode('FPS')", description: "切到第一人称：拖拽转视角，WASD/方向键行走，Shift 加速，Q/E 下降/上升。用“回到 RTS”示例或 setMode('RTS') 退出。", code: t(`
const state = await viewer.camera.setMode({ mode: 'FPS', durationMs: 800, location: [0, 0, 8], rotation: { pitch: -5, yaw: 0 } });
log('点击三维视图后用 WASD 行走');
return state;
`) },
  { id: 'camera.tps', title: '第三人称（TPS）', api: "viewer.camera.setMode('TPS')", description: '切到第三人称：显示角色，WASD 移动角色，拖拽绕角色转视角，滚轮调相机臂长；相机臂遇到模型自动拉近。', code: t(`
const state = await viewer.camera.setMode({ mode: 'TPS', durationMs: 800 });
log('点击三维视图后用 WASD 移动角色');
return state;
`) },
  { id: 'camera.rts', title: '回到 RTS', api: "viewer.camera.setMode('RTS')", description: '回到默认环绕模式。', code: t(`
return viewer.camera.setMode({ mode: 'RTS', durationMs: 600 });
`) },
  { id: 'camera.collision', title: '相机碰撞（物理）', api: "camera.setCollision({ mode: 'profile', collisionProfile: 'pawn' })", description: '开启物理碰撞后，FPS 行走或 RTS 缩放都无法穿过模型。', code: t(`
viewer.camera.setCollision({ mode: 'profile', collisionProfile: 'pawn' });
await viewer.camera.setMode({ mode: 'FPS', durationMs: 600, location: [0, 0, 8], rotation: { pitch: 0, yaw: 0 } });
log('向模型走去（W），会被挡住并沿墙滑动');
return viewer.camera.getCollision();
`) },
  { id: 'camera.bounds', title: '碰撞边界', api: "camera.setCollision({ mode: 'bounds', customPoints }) / showCollisionBounds", description: '把相机限制在 12×12 米、高 1–15 米的范围内并显示边界线框。', code: t(`
viewer.camera.setCollision({ mode: 'bounds', customPoints: [[-6, 1, -6], [6, 1, -6], [6, 15, 6], [-6, 15, 6]], useHeightLimit: true });
viewer.camera.showCollisionBounds(true);
await viewer.camera.flyTo({ id: 'far', name: 'far', position: [30, 25, 30], target: [0, 0, 0] }, 600);
await sleep(100);
return { pose: viewer.camera.getPose(), collision: viewer.camera.getCollision() };
`) },
  { id: 'camera.ground', title: '地面自适应', api: 'viewer.camera.setGroundAdaption', description: "avoid（默认）相机不钻地；keepHeight 平移时保持离地高度；none 不处理。", code: t(`
viewer.camera.setGroundAdaption({ mode: 'keepHeight' });
log('平移相机经过模型时会随地形抬升');
return viewer.camera.getGroundAdaption();
`) },
  { id: 'camera.modeError', title: '错误：未知相机模式', api: 'viewer.camera.setMode', description: '只接受 RTS / FPS / TPS。', expectError: true, code: t(`
await viewer.camera.setMode({ mode: 'Drone_01' });
`) },
];

export const extraGroups: ExampleGroup[] = [
  {
    id: 'pick-tools', title: '取点工具', examples: [
      { id: 'pick.point', title: '开始取点', api: 'viewer.tools.startPickPoint', description: '左键点击模型或地面取点，显示标记与坐标。用“结束取点”或 endPickPoint() 退出。', code: t(`
viewer.tools.startPickPoint({ coordinateShow: true, iconShow: true, coordZRef: 'surface' });
viewer.events.on('tools.pointPicked', e => log('取点', e.index, e.point));
log('请在三维视图中点击取点；取点期间点击不会选中实体');
`) },
      { id: 'pick.pointEnd', title: '结束取点（返回结果）', api: 'viewer.tools.endPickPoint', description: '开始取点后有 4 秒时间点击，随后自动结束、返回点列表并清除标记。', code: t(`
viewer.tools.startPickPoint();
log('请在 4 秒内点击若干点');
await sleep(4000);
log('getPickedPoints', viewer.tools.getPickedPoints());
const points = viewer.tools.endPickPoint();
return { points, active: viewer.tools.getActive() };
`) },
      { id: 'pick.polyline', title: '开始取线', api: 'viewer.tools.startPickPolyline', description: '单击加点，双击或 Esc 结束当前折线，可继续画下一条。用“结束取线”或 endPickPolyline() 退出。', code: t(`
viewer.tools.startPickPolyline({ color: '4fd8ff', coordZRef: 'ground' });
viewer.events.on('tools.polylinePicked', e => log('完成折线', e.index, e.points));
log('单击加点，双击结束当前折线');
`) },
      { id: 'pick.polylineEnd', title: '结束取线（返回结果）', api: 'viewer.tools.endPickPolyline', description: '开始取线后有 6 秒时间单击加点、双击断线，随后自动结束并返回全部折线。', code: t(`
viewer.tools.startPickPolyline({ coordZRef: 'ground' });
log('请在 6 秒内单击加点，双击结束当前折线');
await sleep(6000);
const lines = viewer.tools.endPickPolyline();
return { lines, active: viewer.tools.getActive() };
`) },
      { id: 'pick.worldPoint', title: '屏幕坐标转世界坐标', api: 'viewer.picking.worldPointByScreenPos', description: '画面中心与左下角对应的世界坐标（模型优先，否则地面）。', code: t(`
const rect = overlay.getBoundingClientRect();
return {
  center: viewer.picking.worldPointByScreenPos(rect.width / 2, rect.height / 2),
  bottomLeft: viewer.picking.worldPointByScreenPos(10, rect.height - 10),
};
`) },
      { id: 'pick.viewport', title: '获取画面内实体', api: 'viewer.picking.getEntitiesInViewport', description: '对比全景与聚焦单台设备时画面内的实体。', needsPump: pump, code: t(`
await viewer.camera.resetPose(0);
const all = viewer.picking.getEntitiesInViewport().map(e => e.eid);
await viewer.camera.focus({ entityId: 'device-0001', nodeKey: 'cover' }, 0);
const near = viewer.picking.getEntitiesInViewport(['Static']).map(e => e.eid);
return { all, near };
`) },
      { id: 'pick.measure', title: '开始测量', api: 'viewer.measurements.start', description: '依次点击两个模型表面点测距。用“结束测量”、Esc 或 measurements.end() 退出。', code: t(`
viewer.measurements.start();
viewer.events.on('measurement.changed', m => log('测量', m.points.length, m.distance === null ? '' : m.distance.toFixed(3) + ' m'));
return { active: viewer.measurements.isActive() };
`) },
      { id: 'pick.measureEnd', title: '结束测量', api: 'viewer.measurements.end', description: '开始后 1 秒结束，测量图形一并清除。', code: t(`
viewer.measurements.start();
await sleep(1000);
viewer.measurements.end();
return { active: viewer.measurements.isActive(), points: viewer.measurements.get().points };
`) },
    ],
  },
  {
    id: 'environment', title: '环境', examples: [
      { id: 'env.time', title: '设置时间', api: 'viewer.environment.setSkylightTime', description: '依次切换到清晨、正午、黄昏、夜晚。用“恢复场景环境”或 environment.reset() 退出。', code: t(`
for (const time of ['07:00', '12:30', '18:20', '22:00']) {
  viewer.environment.setSkylightTime(time, 0);
  log('时间', viewer.environment.getSkylightTime());
  await sleep(900);
}
return viewer.environment.getEnvironment();
`) },
      { id: 'env.timeTransition', title: '时间平滑过渡', api: 'setSkylightTime(time, durationSeconds)', description: '6 秒内从 06:00 过渡到 20:00。', code: t(`
viewer.environment.setSkylightTime('06:00', 0);
viewer.environment.setSkylightTime('20:00', 6);
await sleep(6200);
return viewer.environment.getSkylightTime();
`) },
      { id: 'env.weather', title: '设置天气', api: 'viewer.environment.setSceneWeather', description: '晴 → 中雨 → 大雪 → 雾。', code: t(`
viewer.environment.setSkylightTime('14:00');
for (const weather of ['Sunny', 'ModerateRain', 'HeavySnow', 'Foggy']) {
  viewer.environment.setSceneWeather(weather, 1);
  log('天气', weather);
  await sleep(1800);
}
return viewer.environment.getSceneWeather();
`) },
      { id: 'env.custom', title: '自定义光照与雾', api: 'viewer.environment.setSceneCustomSettings', description: '指定太阳高度/方位、暖色阳光与淡蓝雾。', code: t(`
viewer.environment.setSceneCustomSettings({
  sunLight: { sunElevation: 15, sunAzimuth: 220, sunLightIntensity: 5, sunLightColor: { r: 1, g: 0.75, b: 0.5, a: 1 } },
  fog: { fogDensity: 0.02, fogInscatteringColor: { r: 0.55, g: 0.7, b: 0.9, a: 1 } },
});
return viewer.environment.getSceneCustomSettings();
`) },
      { id: 'env.post', title: '画面后期', api: 'viewer.environment.setScenePostSettings', description: '依次演示曝光、饱和度、对比度、泛光、滤镜。', code: t(`
const steps = [
  { exposure: 1.8 }, { exposure: 1.15, saturation: 1.8 }, { saturation: 0.2 }, { saturation: 1, contrast: 1.6 },
  { contrast: 1, bloomIntensity: 1.2, bloomThreshold: 0.5 }, { bloomIntensity: 0, filter: 'sepia' }, { filter: 'cold' },
];
for (const step of steps) { viewer.environment.setScenePostSettings(step); log('post', step); await sleep(900); }
return viewer.environment.getScenePostSettings();
`) },
      { id: 'env.reset', title: '恢复场景环境', api: 'viewer.environment.reset', description: '设置夜晚大雨与滤镜后，一键恢复场景原始外观。', code: t(`
viewer.environment.setSkylightTime('21:00');
viewer.environment.setSceneWeather('HeavyRain');
viewer.environment.setScenePostSettings({ filter: 'grayscale' });
await sleep(1500);
viewer.environment.reset();
return viewer.environment.getEnvironment();
`) },
      { id: 'env.error', title: '错误：时间格式', api: 'viewer.environment.setSkylightTime', description: '时间必须为 HH:mm。', expectError: true, code: t(`
viewer.environment.setSkylightTime('25:61');
`) },
    ],
  },
  {
    id: 'motion', title: '实体运动', examples: [
      { id: 'motion.location', title: '位移动画', api: 'viewer.motion.playLocation', description: 'POI 沿关键帧往返移动（循环）。用“停止运动”或 motion.stop() 退出。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [-4, 2.5, 3], poiStyle: { labelContent: ['巡检车', 'ffffff', '14'] } }));
viewer.motion.playLocation({ entity: poi, locations: [[-4, 2.5, 3], [0, 2.5, 4], [4, 2.5, 3]], duration: 3, loopTime: -1, turnAround: true, smooth: true, easeType: 'EaseInOut' });
viewer.events.on('motion.ended', e => log('motion.ended', e));
return viewer.motion.get(poi);
`) },
      { id: 'motion.model', title: '模型位移（朝向运动方向）', api: 'playLocation({ turnAlong })', description: '3 号泵沿路线行驶并朝向前进方向，结束后位置写入实体数据。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0003']);
viewer.events.on('motion.ended', e => log('结束', e.location));
viewer.motion.playLocation({ entity: device, locations: [[3.5, 0, 0], [3.5, 0, 5], [-3.5, 0, 5]], duration: 4, turnAlong: true });
await sleep(4300);
return device.getData().location;
`) },
      { id: 'motion.rotation', title: '旋转动画', api: 'viewer.motion.playRotation', description: '三维文字在关键帧角度之间来回旋转。', code: t(`
const [text] = await viewer.scene.add(new sdk.Text3D({ location: [0, 2.6, 0], text3DStyle: { text: '旋转文字', color: '4fd8ffff' } }));
viewer.motion.playRotation({ entity: text, rotators: [{ yaw: -45 }, { yaw: 45 }], duration: 1.5, loopTime: 4, reverse: false, easeType: 'InOut' });
`) },
      { id: 'motion.scale', title: '缩放动画', api: 'viewer.motion.playScale', description: '1 号泵放大再缩回（往返 3 次）。', needsPump: pump, code: t(`
const [device] = viewer.scene.getByCustomId(['device-0001']);
viewer.motion.playScale({ entity: device, scales: [[1, 1, 1], [1.4, 1.4, 1.4], [1, 1, 1]], duration: 1.2, loopTime: 3 });
`) },
      { id: 'motion.selfRotation', title: '自转', api: 'viewer.motion.playSelfRotation', description: '阀门绕 Y 轴持续自转，2 秒后暂停，再 1 秒后继续。', needsPump: pump, code: t(`
const [valve] = viewer.scene.getByCustomId(['device-0004']);
viewer.motion.playSelfRotation({ entity: valve, rotateAxis: 'Y', rotateDirection: 'Clockwise', rotateSpeed: 120 });
await sleep(2000);
viewer.motion.update('selfRotation', { entity: valve, state: 'Paused' });
log('暂停', viewer.motion.get(valve));
await sleep(1000);
viewer.motion.update('selfRotation', { entity: valve, state: 'Playing' });
return viewer.motion.get(valve);
`) },
      { id: 'motion.path', title: '沿路径移动', api: 'viewer.motion.moveAlongPath', description: 'POI 沿 Path 移动，路径已走过部分显示 passColor；每经过一个路径点输出一次。', code: t(`
const [path] = await viewer.scene.add(new sdk.Path({ polyline: { coordinates: [[-6, 0, 4], [-2, 0, 4], [-2, 0, -4], [4, 0, -4], [6, 0, 2]] }, pathStyle: { type: 'arrow', width: 0.8, opacity: 1, color: 'ff8a2aff', passColor: '2f8cffff' } }));
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [-6, 0, 4], poiStyle: { labelContent: ['AGV-01', 'ffffff', '14'] } }));
viewer.events.on('motion.progress', e => { if (e.passedPointIndex !== undefined) log('经过路径点', e.passedPointIndex); });
viewer.events.on('motion.ended', e => log('到达终点', e.location));
viewer.motion.moveAlongPath({ entity: poi, path, time: 6, offset: [0, 0.3, 0] });
await viewer.camera.flyTo({ id: 'p', name: 'p', position: [0, 16, 12], target: [0, 0, 0] }, 600);
`) },
      { id: 'motion.update', title: '修改运行中的动画', api: 'viewer.motion.update', description: '运行中把位移动画改为更快、无限循环。', code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [-4, 2, 2] }));
viewer.motion.playLocation({ entity: poi, locations: [[-4, 2, 2], [4, 2, 2]], duration: 4 });
await sleep(1000);
viewer.motion.update('location', { entity: poi, duration: 1, loopTime: -1, turnAround: true });
return viewer.motion.get(poi);
`) },
      { id: 'motion.stop', title: '停止运动（保留 / 复位）', api: 'viewer.motion.stop', description: '两台设备同时移动；一台停下保留位置，另一台停下回到原位。', needsPump: pump, code: t(`
const [a, b] = viewer.scene.getByCustomId(['device-0001', 'device-0003']);
viewer.motion.playLocation({ entity: a, locations: [[-3.5, 0, 0], [-3.5, 0, 6]], duration: 4 });
viewer.motion.playLocation({ entity: b, locations: [[3.5, 0, 0], [3.5, 0, 6]], duration: 4 });
await sleep(1500);
await viewer.motion.stop(a);
await viewer.motion.stop(b, undefined, { restore: true });
return { kept: a.getLocation(), restored: b.getLocation(), running: viewer.motion.list() };
`) },
      { id: 'motion.error', title: '错误：类型不支持', api: 'viewer.motion.playRotation', description: 'POI 没有旋转属性，不能做旋转动画。', expectError: true, code: t(`
const [poi] = await viewer.scene.add(new sdk.Poi({ location: [0, 2, 0] }));
viewer.motion.playRotation({ entity: poi, rotators: [{ yaw: 0 }, { yaw: 90 }] });
`) },
    ],
  },
];

/** Exit examples for interactive modes, appended to their groups. */
export const exitExtras: Record<string, Example[]> = {
  operate: [
    { id: 'operate.gizmoExit', title: '退出 Gizmo', api: 'viewer.authoring.detachGizmo', description: '挂上旋转手柄 1.5 秒后退出（也可按 Esc）；getGizmo() 查询当前状态。', needsPump: pump, code: t(`
viewer.authoring.attachGizmo('device-0002', 'rotate');
log('当前 Gizmo', viewer.authoring.getGizmo());
await sleep(1500);
viewer.authoring.detachGizmo();
return viewer.authoring.getGizmo();
`) },
    { id: 'operate.boxSelectExit', title: '取消鼠标框选', api: 'viewer.picking.cancelBoxSelect', description: '进入框选后 1.5 秒取消（也可按 Esc）。', code: t(`
const pending = viewer.picking.startBoxSelect();
log('框选中', viewer.picking.isBoxSelecting());
await sleep(1500);
viewer.picking.cancelBoxSelect();
try { await pending; } catch (error) { log('框选已取消', error.code); }
return viewer.picking.isBoxSelecting();
`) },
  ],
  selection: [
    { id: 'selection.styleReset', title: '恢复选中样式', api: 'viewer.selection.resetStyle', description: '切换为包围框后恢复默认描边。', needsPump: pump, code: t(`
viewer.selection.setStyle({ mode: 'box', color: '#ff4d4f' });
viewer.selection.set({ entityId: 'device-0002' });
await sleep(1200);
viewer.selection.resetStyle();
return viewer.selection.getStyle();
`) },
  ],
};

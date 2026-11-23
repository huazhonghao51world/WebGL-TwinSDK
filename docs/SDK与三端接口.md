# SDK 与三端接口：P0 实现契约

版本：`@twin/sdk@0.1.0`；场景 schema：`1.0.0`。

以 [公共导出](../packages/sdk/src/index.ts)、[运行时实现](../packages/runtime/src/viewer.ts)、[实体层](../packages/runtime/src/entity/)、[数据契约](../packages/contracts/src/index.ts) 为准。接口理念对齐 wdpapi 2.6（`App.Scene.Add / GetByCustomId / Update / Delete …`、`new App.Poi({...})`），但不兼容其调用写法；本文只记录已实现、可调用的 API。

## 0. 交付码接入（业务团队推荐）

业务新项目从内部源安装 `@twin/web-sdk`，一次调用即可渲染已发布案例，无需登录会话：

```typescript
import { createTwinApp } from '@twin/web-sdk';
const app = await createTwinApp({ container, serverUrl: 'http://10.0.0.2:5184/api', deliveryCode: 'TWN-DEMO-LINEA-0001' });
app.viewer.camera.setMode('FPS');           // 之后即为下文的完整 viewer 接口
app.events.on('app.updated', e => {});      // 交付码跟随发布版，重新发布后自动更新
```

交付码配置、内部源发布与业务团队接入清单见 [交付码接入与内部源发布](./交付码接入与内部源发布.md)。

## 1. 二开接入

```typescript
import { createTwinViewer, TwinPlatformClient, Poi, type EntityEvent } from '@twin/sdk';

export async function mountTwin(container: HTMLElement, onPick: (event: EntityEvent | null) => void) {
  const platform = new TwinPlatformClient('/api');
  await platform.session(); // 先由页面登录表单建立会话；未登录会明确失败。

  const release = await platform.release('line-a', 'published');
  const viewer = createTwinViewer({ container, assets: platform.assets, pixelRatio: 1 });
  const off = viewer.events.on('entity.click', onPick);
  await viewer.scene.load(release.document);

  // 业务数据 → 实体：给业务设备 device-0002 挂一个 POI
  const [device] = viewer.scene.getByCustomId(['device-0002']);
  const box = viewer.scene.getBoundingBox([device])[0];
  await viewer.scene.add(new Poi({
    location: [box.center[0], box.max[1] + 0.2, box.center[2]],
    customId: 'poi-device-0002',
    poiStyle: { labelContent: ['2 号泵 · 56.2 °C', 'ffffff', '14'] },
  }));

  return { viewer, dispose() { off(); viewer.dispose(); } };
}
```

不依赖本平台时，可自行实现 `AssetProvider.metadata(ref, signal)` 和 `AssetProvider.binary(ref, signal)`；需提供校验过的元数据、稳定 glTF nodeIndex 和匹配的 GLB。完整、无 Vue 的消费示例见 [package-consumer](../examples/package-consumer)。

## 2. 实体模型

### 真实资产导入与动态加载（2026-10-30）

`platform.importModel(file, options, preparation)` 是浏览器入口：

```typescript
const job = await platform.importModel(file, {
  assetId: 'chair-001', name: '椅子', licenseAcknowledged: true,
}, {
  textures: textureFiles, fbxUnit: 'cm', fbxUpAxis: 'Y',
  onProgress: stage => console.log(stage),
});
// UI 应轮询 getJob(job.id)，ready 后继续；failed 显示 error，不应无限等待。
const completed = await platform.getJob(job.id);
if (completed.status === 'failed') throw new Error(completed.error?.message);
if (completed.status !== 'ready' || !completed.assetRevision) {
  throw new Error('任务仍在处理中，请稍后查询');
}
const asset = await platform.registerAsset(viewer, completed.assetId, completed.assetRevision);
const [model] = await viewer.scene.add({
  type: 'Static', entityName: asset.name,
  asset: { assetId: asset.assetId, assetRevision: asset.assetRevision },
  location: [0, 0, 0],
});
await viewer.camera.focus(model, 0);
await model.setLocation([1, 0, 0]);
await model.delete();
```

- `importModel` 自动提取节点和动画；`importAsset(blob, metadata)` 保留原有高级 GLB 导入行为。
- FBX 在本机转换后才提交持久化任务；中途关闭页面不会在服务端自动续转。保真警告写入报告，纹理缺失/不支持会阻断。
- `platform.registerAsset` 从平台取得版本与哈希，再调用 `viewer.scene.registerAsset(ref)`。Viewer 必须已加载场景；注册与模型添加会重载模型图并保留覆盖物和相机，原生动画播放状态不保证继续。并发结构修改应由调用方串行 await。
- 注册已存在的同一版本/哈希不重复操作；同版本不同哈希报错。viewer 角色只能访问已发布资产，导入需要 editor/admin。
- 动态添加仅修改当前 Viewer，不自动保存或发布。持久化请使用编辑器，或显式通过草稿的 If-Match 保存与发布。
- 独立资产预览/底板：`createAssetScene(asset, sceneId, name?)` 生成只有一个模型的米制场景文档，可传给 `viewer.scene.load` 或 `platform.createScene`。这不是超大场景流式分块功能。
- `prepareModel(file, preparation)` 可单独做本机转换，返回 `model / original / sourceFormat / warnings`；不能用其结果跳过平台校验。
- `platform.downloadOriginal(assetId, revision)` 返回 `{ filename, blob }` 并校验原件哈希；旧资产没有源记录会返回 E_NOT_FOUND，未公开的 FBX 原件不授予 viewer 读取。

场景里的一切对象都是**实体**：发布场景中的设备模型（类型 `Static`）和通过 API 即时创建的**覆盖物**（`Poi`、`Window`、`Range`、`Path`、`Parabola`、`Text3D`、`HeatMap`、`HighlightArea`）。实体创建后真实存在于场景中，可随时更新、删除。

### 2.1 通用字段（wdpapi BasicInfo / Visible / EntityFlag）

| 字段 | 说明 |
|---|---|
| `eid` | 场景内唯一 ID。可在创建时指定；不指定时自动生成（如 `poi-1a2b3c4d`）。模型的 eid 即发布场景的 entityId |
| `type` | 实体类型 |
| `entityName` / `customId` / `customData` | 名称、业务 ID、业务附加数据。模型的 customId 即业务设备 ID（businessId） |
| `parentEid` | 父实体 |
| `bVisible` / `bLocked` | 显隐；锁定后不响应点击、悬停与选择 |

### 2.2 场景级通用行为（`viewer.scene`）

| 分组 | 方法 |
|---|---|
| 创建 | `add(entity \| json \| list)`、`create(defaults, batch)`（wdpapi Create）、`creates(jsonList)` |
| 查询 | `getAll`、`getByEids`、`getByCustomId`、`getByEntityName`、`getByTypes`、`getTypesByEids`、`getBoundingBox` |
| 更新 | `update(entities, data)`、`updates([{ entity, data }])`、`updateByCustomId`、`updateByCustomIds([{ customId, ... }])`、`updateByEntityName`、`updateByEntityNames` |
| 位姿与状态 | `setLocation`、`setLocations`、`setRotator`、`setScale3d`、`setVisible`、`setLocked` |
| 删除 | `delete(entities)`、`clearByEids`、`clearByCustomId`、`clearByEntityName`、`clearByTypes`、`clear(typesToIgnore)` |
| 样式 | `setEntityOutline({ entities, bOutline, color, bCanbeOccluded })`、`setEntityHighlight({ entities, bHighlight, color })` |
| 覆盖物 | `covering.get(type?)`、`covering.clear()`、`covering.clearByTypes(types)` |

`entities` 参数可传实体对象或 eid。更新为局部更新，样式对象（`poiStyle` 等）与 `visible2D` 自动合并；`eid`、`type` 不可更新。模型的位姿、显隐更新即时生效；改名、改业务 ID、改资产等结构变化会重载场景文档，覆盖物与实体对象引用保持不变。

### 2.3 实例行为（wdpapi ObjectCore / ObjectCommon）

`get`、`getData`、`update`、`delete`、`setVisible`、`setLocked`、`setEntityName`、`setCustomId`、`setCustomData`、`getLocation` / `setLocation`、`setRotator` / `setScale3d`（Static、Text3D）、`snapTo`（落地）、`setEntityOutline`、`setEntityHighlight`、`onClick` / `onDbClick` / `onMouseEnter` / `onMouseOut`（返回取消函数）。

实体对象在 `scene.add` 之前只是数据；未加入场景时调用场景方法返回 `E_SCENE_NOT_READY`。描边、高亮作用于模型实体；屏幕类和特效类覆盖物使用自身样式字段，调用会返回 `E_CAPABILITY_UNAVAILABLE`。

### 2.4 覆盖物字段（对齐 wdpapi 原子定义）

颜色使用 wdpapi HEXA 字符串（`RRGGBB` 或 `RRGGBBAA`，可带 `#`）；`rotator` 为角度制 `{ pitch, yaw, roll }`；二维多边形坐标为地面 `[x, z]`，高度用 `coordZ`。

| 类型 | 几何 | 样式字段 | 说明 |
|---|---|---|---|
| Poi | `location` | `poiStyle`：markerNormalUrl / markerActivateUrl / markerSize / labelBgImageUrl / labelBgSize / labelBgOffset / labelContent `[文字, 颜色, 字号]` / labelContentOffset / labelTop / textBoxWidth / labelContentJustification / labelContentAutoWrap；`visible2D`：camera.hideDistance / hideType / scaleMode、interaction.clickTop / hoverTop、entity.overlapOrder | WebGL 精灵，悬停/点击切换激活图标，可截图；未给图片时使用内置标记 |
| Window | `location` | `windowStyle`：url / size / offset；`visible2D` | iframe 承载网页（sandbox）；url 仅允许 http(s) 或相对路径 |
| Range | `polygon2D`（首环外轮廓，其余为内环）或 `circlePolygon2D` | `rangeStyle`：type（17 种围栏）/ fillAreaType（9 种填充）/ height / strokeWeight / color / fillAreaColor / bBlocked | 二选一；动态着色器 |
| Path | `polyline.coordinates`、`bClosed` | `pathStyle`：type（17 种，含 round_pipe / square_pipe / pipe1 / pipe2 管线）/ width / speedupFactor / opacity / color / passColor | 平面带或三维管线，流动纹理 |
| Parabola | `polyline.coordinates`（相邻两点一段） | `parabolaStyle`：topHeight / topScale / type（arrow / solid / scanline）/ width / color / gather | gather=true 时流向起点 |
| Text3D | `location`、`rotator`、`scale3d` | `text3DStyle`：text / color / type（7 种风格）/ outline / portrait / space / faceToCamera；`visible2D.camera.hideDistance` | 一行文字约 1 m 高 |
| HeatMap | `points.features: [{ point, value }]` | `heatMapStyle`：type（plane / fit）/ brushDiameter / blendMode（additive / max）/ mappingValueRange / mappingHeightRange / gradientSetting / colorMapping | additive 叠加超出范围时按峰值归一 |
| HighlightArea | `polygon2D` | `highlightAreaStyle`：interiorColor / exteriorColor / exteriorOutlineColor / bFeathering 等 | 区域内着色、区域外压暗并描边 |

暂未实现（字段可传入但不生效）：Poi 文字滚动（scrollSpeed / scrollPolicy）、Range 碰撞（bBlocked）、HeatMap `fit` 贴合任意模型表面（当前投影到点位最低高度平面）、HighlightArea 区域外饱和度/亮度/对比度后处理与 customColors、Path passColor（需配合实体沿路径运动）。

### 2.5 其他能力

| 域 | 方法 | 语义 |
|---|---|---|
| Viewer | getState、getCapabilities、whenFrameRendered、dispose | 生命周期、能力/限制、帧提交、幂等销毁 |
| scene | load、unload、getDocument、getRevision | load 可取消，完成时至少已提交一帧；文档返回副本 |
| hierarchy | getTree、getNodes | 模型语义节点（nodeKey） |
| camera | getPose、setPose、focus、flyTo、playTour、stop、setLimits、getLimits、resetLimits、getNodeCameras、setCameraCuts、getCameraCuts、clearCameraCuts | `focus` 接受节点引用、实体、eid 或实体数组；飞行 Promise 表示动作完成；`setCameraCuts` 按模型内置相机（UE 运镜）和切镜表驱动视图，时间跟随当前动画片段 |
| selection | set、get、clear、isolate、setStyle、getStyle | 模型/部件选中；默认 GPU 描边，实例化模型回落为包围框 |
| outline | set、remove、clear、list | 按节点引用分组的描边（部件级），最多 8 组 |
| animations | playClip、pause、resume、seek、setRate、stop、getState | GLB 内置动画 |
| clipping | setPlane、clear | 剖切 |
| coordinates | worldToScreen | 世界坐标转容器像素 |
| picking | pick、box、startBoxSelect、cancelBoxSelect、isBoxSelecting | 屏幕拾取、区域与鼠标框选 |
| measurements | enable、clear、get、distance | 交互测距（米） |
| annotations | set、projectAnchor、clear | 大批量轻量标注点（单次绘制），用于密集标记与压测 |
| authoring | attachGizmo、detachGizmo | 变换手柄 |
| viewport | setPixelRatio、capture | 截图支持 png/jpeg/webp 与 0.5–4 倍分辨率，包含 WebGL 覆盖物，不含 Window 网页 |
| diagnostics | getMetrics、reset、exportSession、getNodePose | 帧时间、DrawCall、覆盖物数、监听数等 |

鼠标交互：**左键平移**（贴地平移）、**右键旋转**、滚轮缩放。

### 2.6 第一层补齐能力（2026-10-30）

| 域 | 方法 | 退出 / 恢复 |
|---|---|---|
| 取点工具（wdpapi PickerPoint / PickerPolyline） | `tools.startPickPoint({ coordinateShow, iconShow, coordZRef })`、`getPickedPoints`、`startPickPolyline({ ..., color })`、`getPickedPolylines`、`finishPolyline` | `tools.endPickPoint()` / `endPickPolyline()`（返回结果并清除）、`tools.end()`；取点期间点击不选中实体 |
| 坐标拾取 | `picking.worldPointByScreenPos(x, y)`、`picking.getEntitiesInViewport(types, exclude)` | 无状态 |
| 测量 | `measurements.start()`、`get()`、`distance(a, b)` | `measurements.end()` 或 Esc |
| 环境（wdpapi Environment） | `environment.setSkylightTime('HH:mm', 秒)`、`setSceneWeather(14 种预设, 秒)`、`setSceneCustomSettings({ skyLight, sunLight, fog, weather })`、`setScenePostSettings({ exposure, saturation, contrast, bloomIntensity, bloomThreshold, filter, filterIntensity })`、`get*` | `environment.reset()` 恢复场景原始外观；加载新场景时自动恢复 |
| 实体运动（wdpapi Animation / Bound） | `motion.playLocation / playRotation / playScale / playSelfRotation`、`motion.moveAlongPath({ entity, path, time, bLoop, bReverse, offset, rotator, turnAlong })`、`motion.update(kind, { entity, state 或新参数 })`、`get`、`list` | `motion.stop(entity, kind?, { restore })`：默认保留当前位置并写入实体数据，`restore: true` 回到动画前位姿；`stopAll` |
| 相机 | `camera.resetPose`、`move`、`rotate`、`toggleSelfRotate(true, { speed, direction })`、`follow(entity)`、`setSpeed({ rotateSpeed, zoomSpeed, panSpeed })` | `toggleSelfRotate(false)`、`stopFollow()`、`resetSpeed()`、`resetLimits()`、`stop()` |
| 相机模式（wdpapi SetCameraMode） | `camera.setMode({ mode: 'RTS' \| 'FPS' \| 'TPS', durationMs, location, rotation: { pitch, yaw } })`、`getMode()`；FPS/TPS 下拖拽转视角、WASD/方向键移动、Shift 加速、Q/E 升降（FPS）、滚轮前进（FPS）/ 调相机臂长（TPS，遇模型自动拉近）；完成时触发 `camera.modeChanged` | `camera.setMode('RTS')`；自转与跟随仅 RTS 可用 |
| 相机碰撞（wdpapi SetCameraCollision / SetGroundAdaption / ShowCollisionBounds） | `camera.setCollision({ mode: none/profile/bounds/mixed, collisionProfile: noCollision/pawn, customPoints: [x,y,z][], useHeightLimit })`（增量合并，y 为高度）、`setGroundAdaption({ mode: none/avoid/keepHeight })`、`showCollisionBounds(true)` | `resetCollision()`、`setGroundAdaption({ mode: 'avoid' })`（默认）、`showCollisionBounds(false)`；`getCollision / getGroundAdaption / isCollisionBoundsVisible` 查询 |

所有进入模式的接口都有对应的退出接口和状态查询：

- Gizmo：`authoring.attachGizmo` → `detachGizmo()` 或 Esc，`getGizmo()` 查询。
- 框选：`startBoxSelect` → `cancelBoxSelect()` 或 Esc，`isBoxSelecting()` 查询。
- 选中样式：`setStyle` → `resetStyle()`。
- 像素比：`setPixelRatio` → `setPixelRatio(1)`，`getPixelRatio()` 查询。
- Esc 按顺序退出：框选 → 当前折线 → 测量 → Gizmo。开始任一交互模式（取点、测量、框选、Gizmo）会自动退出其他模式。

新增事件：`tools.pointPicked`、`tools.polylinePicked`、`motion.progress`（节流 100ms，经过路径点时附带 `passedPointIndex`）、`motion.ended`。

每个接口的参数含义、取值、默认值、返回值、错误与退出方式，见联调台脚本编辑区的“API 说明”按钮。数据源为 [api-docs.ts](../apps/debug/src/examples/api-docs.ts)；E2E 会校验 viewer 的每个公开方法都有说明。

## 3. 数据、单位与变换

- 场景：右手系、Y-up、长度 m。
- 实体 API 的 `rotator` 为角度制（pitch→X、yaw→Y、roll→Z）；场景文档 `transform.rotation` 仍为 XYZ 顺序的 Euler **弧度**，两者由 SDK 自动换算。
- glTF 节点、骨骼和动画内部保留四元数。
- `nodeKey` 是资产语义键；`nodeIndex` 由导入阶段校验/归一化，随资产 revision 固定。
- 普通调用方不应使用 Mesh uuid、instanceIndex 或对象引用作为业务键；业务关联使用 `customId`。
- 旧版场景文档中的 `bindings`、`explodeProfiles`、`procedures` 在读取时自动剔除。

## 4. 事件

`viewer.events.on(name, handler)` 返回取消订阅函数；`once()` 为单次订阅。实体级回调用 `entity.onClick` 等。

```text
viewer.ready / viewer.error / viewer.contextLost / viewer.contextRestored
scene.loading / scene.progress / scene.loaded / scene.unloaded
entity.click / entity.dblclick / entity.mouseenter / entity.mouseout
selection.changed / entity.transformed
camera.changed / camera.transitionEnded
animation.started / animation.finished / animation.cancelled
measurement.changed / picking.boxSelected
```

实体事件载荷为 `{ eid, type, entity, nodeKey?, position? }`；点击空白处 `entity.click` 为 `null`，指针离开全部实体时 `entity.mouseout` 为 `null`。POI 位于最上层，优先于其后的模型命中；锁定实体不会被命中。

## 5. 业务数据驱动

SDK 不内置工况/遥测协议。业务侧负责接入数据并决定可视化方式，通过实体 API 落到场景，例如：

```typescript
// 温度越限：模型高亮 + POI 文字变色
const [device] = viewer.scene.getByCustomId([reading.customId]);
device.setEntityHighlight({ bHighlight: reading.alarm !== 'none', color: 'ff566dff' });
await viewer.scene.updateByCustomIds([
  { customId: `poi-${reading.customId}`, poiStyle: { labelContent: [`${reading.temperature.toFixed(1)} °C`, 'ff566d', '14'] } },
]);
```

演示大屏 [Dashboard.vue](../apps/demo/src/Dashboard.vue) 即按此方式实现：模拟数据源只产出数值，大屏用 POI 显示温度、用实体高亮表示告警，并自行维护告警列表与历史快照。

## 6. C 端平台 API

所有接口在 `/api` 下。健康检查和建立会话除外，其余需要 Cookie 会话。

| 方法与路径 | 权限 | 输入/结果 |
|---|---|---|
| GET /health | 无 | 模式、版本、PID；用于本机就绪检查 |
| POST /session | 无 | `{key}`；建立 HttpOnly Cookie 会话 |
| GET /session、DELETE /session | 已登录 | 角色/项目、注销 |
| GET /assets | 已登录 | viewer 只看到曾发布的资产版本 |
| GET /assets/{id}/versions/{revision} | 已登录 | 元数据、hash、报告；未发布版本对 viewer 禁止 |
| POST /assets/import | editor/admin | multipart：model 文件 + metadata JSON；返回持久化 job |
| GET /jobs、GET /jobs/{id} | editor/admin | 导入阶段/失败原因 |
| POST /jobs/{id}/retry | editor/admin | 失败且未超过次数上限才可重试 |
| GET /objects/{hash} | 已登录 | 验证 hash 后返回内容；viewer 仅可读发布资产引用 |
| GET /scenes | 已登录 | 场景列表；viewer 仅看到已发布场景 |
| POST /scenes | editor/admin | 新场景文档，必须为 draft |
| GET /scenes/{id}/draft | editor/admin | 文档、版本、ETag |
| PATCH /scenes/{id}/draft | editor/admin | 完整草稿文档 + `If-Match: "版本号"` |
| POST /scenes/{id}/releases | editor/admin | `If-Match`；校验并原子发布 |
| GET /scenes/{id}/releases | 已登录 | 历史发布记录 |
| GET /scenes/{id}/releases/{revision} | 已登录 | 指定不可变版本；revision 可为 published |
| POST /scenes/{id}/published-pointer | admin | `{revision, expectedPublishedRevision}`；回滚 |
| GET /audit | admin | 最近的管理操作审计 |

实现见 [app.ts](../services/platform/src/app.ts)、[store.ts](../services/platform/src/store.ts)。

身份/项目在当前版本固定为单项目本机开发域，**不是生产多租户授权模型**。不要仅用 UI 隐藏按钮实现权限。

## 7. 失败与释放

失败使用 `TwinError(code, message, details, requestId)`；HTTP 同步给出相应状态，例如 401、403、409、422、429。

- 不支持的资产、失效关键绑定、错误单位、过量队列、场景未 ready 等均明确失败。
- 新场景加载取消旧请求，过时解码结果释放且不能写回新场景。
- `dispose()` 终止渲染、观察器、控件、事件、动画、媒体相关视图资源和独占 GPU 对象；重复调用无副作用。
- 对页面生命周期而言，业务数据订阅由二开应用释放，Viewer 由 SDK 释放，两者都必须处理。
- 资产服务、业务服务和显示器扫描延迟不在 `whenFrameRendered()` 的完成语义内。

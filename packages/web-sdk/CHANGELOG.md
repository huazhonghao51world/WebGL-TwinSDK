# Changelog

## 0.6.2

- POI 标签：`labelBgSize` 为 `[0,0]` 时宽高按文字自适应（取整，避免半像素裁切）；文字块在标签内始终垂直居中，`labelContentOffset` 含义为左右 / 上下留白。配合 `labelContentJustification: 'Center'` 即水平垂直居中。

## 0.6.1

- 基于 0.6.0（保留模型运镜 `getNodeCameras` / `setCameraCuts` 等全部功能），合入 0.5.7 的性能修复，正式发布：
  - 镜头拖动 / 移动鼠标不再做全模型悬停射线检测（国产 CPU 上曾跌至个位数帧）；鼠标与相机静止 150ms 后才拾取，无模型悬停监听时只拾取 POI。
  - 模型材质与原生 three.js 一致共享，仅染色 / PBR 覆写时为该网格复制，清除后换回共享材质。
  - 拾取加速（BVH）恢复；BatchedMesh 合批与惰性矩阵仍保持关闭（原生渲染路径）。
- 0.5.7 未单独发布，其内容以本版本为准。

## 0.6.0

- 新增模型运镜（UE Sequencer 相机导出到 GLB 后在网页回放）：
  - `camera.getNodeCameras(entityId)`：列出模型内置的透视相机（glTF `node.camera`），返回 `nodeKey`、节点名路径、垂直 FOV 和宽高比。
  - `camera.setCameraCuts({ entityId, shots: [{ camera, fromMs }], matchFov })`：按切镜表用模型内置相机驱动视图。`camera` 可写 nodeKey 或路径上的任一节点名（如 `CineCameraActor_SQ3_1`）。每帧按该实体当前动画片段时间（`animations.getState().timeMs`）选镜头，复制相机世界姿态和 FOV；暂停、跳转、倍速自动同步，无需再维护第二条时钟。运镜期间鼠标导航暂停。
  - `camera.getCameraCuts()` / `camera.clearCameraCuts()`：读取状态 / 结束运镜并恢复原视角和 FOV；重新加载场景时自动结束。
  - 新事件 `camera.cutChanged`：切到另一台相机时触发（开始运镜时也触发一次）。

## 0.5.7

- 修复：镜头旋转/拖动以及移动鼠标时帧率骤降（国产 CPU 上为个位数）。原因是悬停拾取在每次 pointermove（最快 80ms 一次）都对整个模型做射线检测，拖动镜头时也会执行。
  - 按住鼠标拖动、或相机仍在运动（含阻尼惯性、飞行、漫游）时不做悬停拾取；鼠标与相机都静止 150ms 后才拾取一次。
  - 没有任何监听 `entity.mouseenter` / `entity.mouseout`（含实体级 `onMouseEnter`/`onMouseOut`）时，悬停只拾取 POI 等覆盖物，不对模型做射线检测；POI 悬停高亮不受影响。
  - 恢复拾取加速（物体级 BVH + `three-mesh-bvh`），只影响点击、悬停和地面射线，不参与渲染；BatchedMesh 合批与惰性矩阵仍保持关闭（原生渲染路径）。
- 模型材质与原生 three.js 一致：不再为每个网格复制材质（此前复制使着色器切换 / 纹理绑定翻倍）。仅在部件被染色或实体设置了 PBR 覆写时为该网格复制材质，清除后换回共享材质并释放副本。

## 0.5.6

- 原生 three.js 渲染版（基于 0.5.4，不含 0.5.5 改动），用于国产化显卡（风华 3 号）性能对比：注释掉 0.2.1/0.2.2 引入的全部刻意优化——静态模型 `BatchedMesh` 合批、静态节点惰性矩阵（lazyMatrix / matrixAutoUpdate=false）、物体级 BVH 与 `three-mesh-bvh` 三角形 BVH 拾取。每个 Mesh 由 three.js 原生逐个绘制与拾取，接口不变。代码中以 `[native-three 0.5.6]` 标记，可逐处恢复。

## 0.5.4

- ?? AI ???move_along_path ???? POI ?????????/??????????????????marker=true??? markerId ???????????????? AGV????????????????????? POI ???????????

## 0.5.3

- 场景 AI 助手（`@twin/web-sdk/agent`）支持 DSL 案例与案例专属函数：
  - 语义实体（`semantics.entities`，模型内部节点级设备）并入设备目录，可检索、聚焦、描边、高亮、显隐、打点、范围、路径、热力、测距；支持编号/名称宽松匹配（如"CNC01""2号加工中心"）。
  - 当前案例绑定的 customApi 自动生成 `case_*` 工具供大模型调用（`createSceneAgent({ app })` 自动读取 `app.customApi`，案例换版后自动更新）；`reset_scene` 同时调用案例的 `resetScene`。
  - 新增通用工具 `play_tour`：按预设视角路线漫游，到站暂停并弹出站点信息。
  - 本地规则（无大模型时）覆盖灯塔工厂需求：设备四态、报警注入/解除、健康视图、爆炸拆解、透视建筑/地下管网、生产仿真与溯源、产品/设备跟随、库存与出库、布局编辑与作业仿真、面积/距离测量、昼夜时间、第一人称、PBR 调参、路线漫游、一键复位。

## 0.5.2

- 修复：距离测量（`measurements.start`）点选两点后场景中只有连线、没有数值；现在在线段中点显示距离与高差标签，`measurement.changed` 事件同时返回 `distance`。

## 0.5.1

- 修复：在 webpack 4（vue-cli）等打包的交付端中，场景侧 customApi 包因动态 import 被打包器改写而无法加载（Cannot find module 'blob:…'）；改为浏览器原生动态加载。

## 0.5.0

- 新增 `app.customApi`：调用案例专属功能（定制 SDK 内置函数与场景侧接口包），随案例发布版本冻结，自动更新到新版本时同步切换。`list()` / `call(name, params)` / `fn.name(params)`，参数按声明校验。
- 新增 `viewer.extensions`（受控底层扩展宿主）：three.js 场景 / 相机 / 渲染器、每帧回调、渲染接管、相机接管、节点着色、网格与包围盒、按节点名查找；接口包效果统一登记，重载 / 销毁时自动还原。
- 自动更新到新的发布版本时，customApi 与场景一起切换。

## 0.3.2

- 修复：`scene.getRenderedColors` 在合批渲染（0.2.1 起）下读取不到颜色、忽略案例文档的颜色覆盖，导致 Agent「找黄色 / 蓝色设备」命中 0 个；现返回设备自身颜色（覆盖色优先，忽略高亮等临时样式）。
- 0.3.1 为误发布（内容与 0.3.0 相同），请勿使用。

## 0.3.0

- SDK 新增公开接口 `scene.getRenderedColors(entityId)`（按实际渲染材质统计颜色）与 `scene.getClipNames(entityId)`（模型动画片段）；Agent 不再读取 viewer 内部字段。
- Agent 每个执行步骤记录 `sdkCalls`：该步真实调用的 SDK 公开接口、入参、返回摘要 / 错误、耗时，随对话上报平台，在「Agent 管理 → 对话记录」步骤详情中查看。
- Agent 执行器对照 `TwinViewer` 类型做编译期检查；新增 SDK 接口清单（`sdk-surface.json`）与执行器覆盖登记（`coverage.json` / `sdk-exclusions.json`），测试保证三者一致。

## 0.2.2

- 合批按材质内容分组：CAD/FBX 导出的「每个 Mesh 一个材质」模型此前几乎没有合批（7000+ draw call、2 万+ 纹理），现在合为少量批次；仅颜色不同的材质也合批（颜色走逐实例颜色，效果一致）。

## 0.2.1

- 渲染性能（接口不变；画质与 0.1.0 逐像素对比一致，见 `npm run test:visual`）：
  - 静态模型按材质合批为 `BatchedMesh`（multi-draw，逐实例视锥剔除与前后排序）；原 Mesh 保留为拾取代理。描边/PBR 覆写的部件自动拆出单独绘制。
  - POI 统一进纹理数组图集，全部 POI 两次 draw call；位图 mip 链与原 CanvasTexture 完全相同。批量创建分片执行，不再卡死页面；WebGL 上下文恢复后自动重建。
  - 拾取、遮挡、地面贴合等射线：物体级 BVH + `three-mesh-bvh` 三角形 BVH。
  - 静态节点不再每帧重算矩阵；三维遍历跳过静态代理。
  - 实测（RTX 3070，1080p，`npm run test:perf-lab`）：500 万面 18→399 FPS；1 万 POI 19→190 FPS；500 万面 + 1 万 POI 11→101 FPS；2000 万面 / 3.2 万个 Mesh 135 FPS。
- 修正 0.2.0 中带入的过渡版 POI 渲染（大量 POI 时 GPU 开销高、文字边缘与 0.1.0 有差异）。

## 0.2.0

- 新增 `@twin/web-sdk/agent`：场景 AI 助手（`createSceneAgent({ app })`），大模型由平台网关代理，Key 不进浏览器。
  - 每轮对话（问题、执行步骤、回复、结局、耗时、token）自动记录到平台，供「Agent 管理」后台分析。
  - `agent.feedback(turnId, { rating, reasons, comment })`：用户对结果打「满意 / 部分满足 / 不符合」。
  - 新工具 `move_along_path`：沿路径巡航、绕建筑一圈（`aroundEntity`），一次调用完成；`add_path` 返回 `pathIds` 可被引用。
  - `move_to` 支持多个途经点；定位设备默认描边（不再染色覆盖设备原色）；超出轮数时汇报已完成的步骤。
- `DeliveryClient.request(path, { body })`：以交付码令牌调用其他 `/delivery/*` 接口。
- 新错误码 `E_UPSTREAM`（大模型接口失败）。

## 0.1.0

- `createTwinApp`：交付码换取短期令牌 → 渲染当前发布版场景，内容哈希校验。
- 交付码跟随发布版自动更新（`app.updated` 事件），保留业务覆盖物与相机视角。
- 完整 viewer 能力：相机（含 RTS / FPS / TPS、碰撞、地面自适应）、实体与覆盖物、运动、环境、取点、测量、剖切等。
- 兼容非安全上下文（局域网 http 页面）：内置 SHA-256 与 UUID 回退实现。

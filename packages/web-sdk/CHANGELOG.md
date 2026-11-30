# Changelog

## 0.7.11

（0.7.10 发布时构建失败，包内仍是 0.7.9 的代码，请勿使用。）

- 阴影刷新限频：移动的投影物体、扩展调用 `updateShadows()` 时，阴影图最多 10 Hz 重绘（低配 0.5 Hz），不再每帧整图重绘。只有投影物体移动才标记阴影过期。
- 自动实例化成员支持 `userData.twinCulled = true` 剔除；实例的投影随成员的 `castShadow` 变化（扩展可关掉室内、小物体投影）。

## 0.7.9

- 修复骨骼动画错乱：POI 图标上传直接调用 `gl.pixelStorei(UNPACK_FLIP_Y_WEBGL, true)`，绕过 three 的状态缓存，之后骨骼矩阵 DataTexture 上传被上下翻转，蒙皮网格（机械臂等）用错骨骼矩阵。改为经 `renderer.state.pixelStorei` 设置。

## 0.7.8

- `viewer.extensions.getAnimations(entityId)`：返回模型实体的 glTF 动画片段，供场景配置包用 AnimationMixer 在实体上驱动 UE Sequencer 序列。

## 0.7.7

- 新增 Path 预设 `flow_light`：近乎透明的通道、细亮芯与朝终点滑动的柔和流光（简约、有透感），可用 `color` 覆盖主色。
- `createSceneAgent({ persona })`：助手名称写入 system prompt，用于自称与自我介绍（如“AI小新”）。

## 0.7.6

- 低显存模式（compact：贴图 512、关抗锯齿、像素比 ≤ 1、阴影限额、POI CPU mip）只由页面地址 `?gpu=compact` 决定（查询串或 hash 路由参数均可），不再按显卡型号自动降档。
- WebGL 上下文丢失后不再自动记住低显存模式并刷新页面，只输出提示；`reloadOnContextLoss` 选项保留但不再生效。旧版本留在当前标签页的降档标记在未指定 `?gpu=compact` 时自动清除。

## 0.7.5

- 本地缓存命中加速：交付资产在写入 IndexedDB 前已校验过 SHA-256。非安全上下文（局域网 http，无 WebCrypto）下读取缓存不再用 JS 实现重新计算哈希（约 200 MB 场景节省数秒），安全上下文仍用原生摘要复核。

## 0.7.4

- 场景“完全加载”信号：`deferReveal` 场景在 `viewer.scene.reveal()` 逐个显示实体时派发 `scene.progress`（`stage: 'reveal'`），全部显示完成后派发 `scene.revealed`；新增 `viewer.scene.isRevealed()`。
- `createTwinApp` 进度：`deferReveal` 时下载 / 解析占 10–80%，返回时报告 80%，其余由页面在应用场景配置包与 `reveal` 期间报告。
- `viewer.scene.reveal()` 并发调用共享同一次显示。

## 0.7.3

- 与 0.7.2 内容相同，重新构建（0.7.2 发布时构建在 SDK 接口清单检查阶段中止，包内仍是 0.7.1 的产物）。请勿使用 0.7.2。

## 0.7.2

- 控制台签名横幅的“内核”改为读取实际的 three.js 版本（此前写死为 r180，实际内核 0.7.1 起已是 r187）。
- `viewer.getCapabilities()` 新增 `threeRevision`。

## 0.7.1

- 与 0.7.0 内容相同，重新构建：0.7.0 发布时构建在类型检查阶段中止，包内仍是 0.6.15 的产物（three 0.180）。请勿使用 0.7.0。

## 0.7.0

- three.js 升级到 **0.187.0**（与场景组工作台 xy-source 一致）。场景配置包（customApi）由宿主注入 three，同步运行在 0.187 上：包内按 0.187 编写的自定义着色器片段、PMREM 环境贴图预滤波与工作台完全相同。
- 阴影类型改为 `PCFShadowMap`（three r182 起已移除 PCFSoft，自动回退并告警；与工作台一致）。
- 依赖 `@types/three` 0.187.0。

## 0.6.15

- 场景资产并行下载与解码（此前逐个串行），贴图解码仍共用一个限流队列（最多 4 张同时解码）。
- `viewer.scene.reveal()` 的逐个实体显示顺序改为资产解码完成的先后顺序（同场景组工作台：谁先就绪谁先出现，最大的库区楼 / 生产楼最后）。

## 0.6.14

- `viewer.scene.reveal()` 改为逐个实体显示（同场景组工作台的逐块加载）：从网格最少的实体到最多的实体，每次只编译该实体的着色器、显示后等两帧让驱动完成缓冲区与贴图上传，再显示下一个。不再在同一帧内编译并上传整个场景（弱显卡 / 国产卡在这一帧上 GPU 超时、上下文丢失）。

## 0.6.13

- 国产 / Mesa 驱动显卡（含芯动风华三号）兼容：POI 图集改为 CPU 生成各级 mip 后用 `texSubImage3D` 直接上传，不再经帧缓冲做 GPU 拷贝（这些驱动上会出现帧缓冲附件尺寸不一致、着色器校验失败与上下文丢失）；图集一次分配，不再用 GPU 拷贝扩容。低显存模式同样启用。
- 低显存模式：阴影贴图上限平行光 1024² / 聚光灯 256²，只保留最强一盏平行光与最多两盏聚光灯投影（业务或场景配置包之后调大也会被限制）；动画播放时阴影最多 2 s 刷新一次；描边 / 后处理合成目标不用 MSAA 与半精度浮点。
- 识别 Mesa 驱动为低显存显卡。

## 0.6.12

- 静态阴影：动画播放或运镜期间阴影限频刷新（低显存模式 500 ms，其他 200 ms），不再每帧重绘全部阴影贴图；动画停止后补刷一次。

## 0.6.11

- 自动实例化（`autoInstancing`，默认开启）：静态模型内几何体与材质相同、24 m 网格内 3 个以上的网格，加载时合为一个 `InstancedMesh` 绘制（参照场景组工作台对室内设备的合批）。原网格留在层级中用于拾取、节点显隐、包围盒与 `getMeshes()`；被染色、描边或被扩展换材质的网格自动改为单独绘制。XY 1.1.4 室内设备由约 6700 次绘制降为数百次。
- 静态阴影：不再每帧重绘阴影贴图，仅在投影光源变化、模型移动 / 显隐 / 换材质、动画播放或运镜时刷新（同场景组工作台）。业务自行设置 `shadowMap.autoUpdate = false` 时由业务控制。

## 0.6.10

- 新增延迟显示：`createTwinApp({ deferReveal: true })` / `viewer.scene.load(doc, { deferReveal: true })` 加载后模型保持隐藏，业务应用场景配置包（灯光、材质）后调用 `viewer.scene.reveal()`。reveal 先按最终灯光用 `compileAsync` 并行编译全部材质，再显示场景并生成阴影；避免先按默认灯光画一帧、配置包改灯后再全部重编，弱显卡（国产卡）在这一帧上 GPU 超时卡死。自动换版时同样生效。

## 0.6.9

- GPU 显存预算：模型贴图在解码时按最长边缩小（不先按原尺寸解码），同时最多解码 4 张。新增选项 `textureMaxSize`（`createTwinApp` / `createTwinViewer`）：默认 `'auto'` 为 1024；国产 / 集显 / 软件渲染显卡（按 WebGL 渲染器名识别）、URL 带 `?gpu=compact`、或本标签页发生过 WebGL 上下文丢失时为 512，并关闭抗锯齿、像素比不超过 1。`'original'` 保持原尺寸。
- WebGL 上下文丢失（显存不足 / 驱动重置）后，记住低显存模式并自动刷新页面一次（同一标签页不会重复刷新），同时写入 `xybk:compact-webgl` 让场景配置包降低阴影分辨率。可用 `reloadOnContextLoss: false` 关闭。
- `diagnostics.getMetrics()` 新增 `gpuProfile`、`textureMaxSize`。

## 0.6.8

- Path `evacuation` preset: chevrons now point along the direction of travel (they were drawn backwards while moving forwards).

## 0.6.7

- Fire: lighter and finer effect - fewer particles (flame 180 / embers 40 / smoke 48 at medium), smaller flame sprites, thinner smoke column, smaller ground glow, and sprite size capped in pixels to bound overdraw in close-ups.
- Fire: `fireStyle.light` now defaults to `false` (adding a point light recompiled every lit material and stalled the frame).

## 0.6.6

- 新增覆盖物 `Fire`（火情特效）：`scene.add({ type: 'Fire', location, fireStyle })`。GPU 粒子实现的火焰 + 火星 + 烟柱 + 地面光晕 + 闪烁点光源；`fireStyle`：`intensity`、`scale`、`radius`、`flameColor` / `coreColor`、`smoke` / `smokeColor` / `smokeHeight`、`glow`、`light`、`wind`、`speed`。
- Path 新增预设 `evacuation`（疏散路线）：安全绿发光通道 + 白色边线 + 流向出口的箭头。

## 0.6.5

- 支持 `EXT_meshopt_compression`：Meshopt 压缩的 GLB 直接加载（three.js 自带 WASM 解码器），无需导入前解压，下载与缓存体积约为解压后的 40%。平台导入同步放行该扩展；DSL 包校验同样接受。
- 0.6.4 发布包的 CHANGELOG 说明有误，实际实现为 IndexedDB 本地缓存（见下）。

## 0.6.4

- 加载提速：模型等交付对象（按内容哈希寻址、不可变）下载并校验后存入浏览器 IndexedDB，再次打开同一案例直接从本地读取，无需重新下载；换版后只下载变化的对象。http 内网地址下也可用（不依赖 HTTPS）。超过 30 天未使用的对象自动清理；浏览器不支持、隐私模式或空间不足时退回每次下载。读取缓存时同样校验 sha256，损坏的条目会被丢弃并重新下载。

## 0.6.3

- 场景配置包（customApi 扩展）替换网格材质后，染色 / 高亮清除时不再把材质换回模型原始材质：扩展换上的材质被视为新的共享材质。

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

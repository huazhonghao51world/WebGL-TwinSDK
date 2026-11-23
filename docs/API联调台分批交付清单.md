# API 联调台分批交付清单

确认日期：2026-10-29。状态：下述批次已交付；当前继续建设真实资产导入闭环（2026-10-30）。

## 范围

- 现有 16 个 API 分组全部补齐联调示例。
- 12 项新增 SDK 能力全部开发。
- 场景案例：泵站产线、空场景、任意已发布场景。不含压力测试。
- 代码方式：可编辑代码后运行，和参考平台一致。

## 联调台形式

参照 `E:\All_in_wdp\wdp_master_front_ends\wdp5_api_debug_platform` 的布局：

```text
┌──────────────────┬──────────────────────┬──────────────────────────┐
│ 场景案例下拉       │ 可编辑的示例代码       │ 三维视图                  │
│ [加载案例]         │ [运行] [重置] [复制]   │                          │
├──────────────────┤                      ├──────────────────────────┤
│ API 目录（可搜索）  │                      │ 返回值 / 日志 / 错误       │
│ ▸ 相机             │                      │ 事件监听（实时）            │
│   · 聚焦设备       │                      │ 执行耗时、请求编号          │
│   · 飞行到视点     │                      │                          │
│ ▸ 选择 ...        │                      │                          │
└──────────────────┴──────────────────────┴──────────────────────────┘
```

- 独立页面，端口 5188，直接调用 `@twin/sdk`，与业务大屏使用同一套代码。
- 示例代码可直接使用 `viewer`（当前三维视图）、`platform`（平台接口）、`log()`（输出到右侧面板）。
- 运行前自动清理上一段示例遗留的事件监听、高亮和临时对象。
- 支持“重置案例”，一键回到加载时的状态。
- 每个 API 至少一个可直接看到三维效果的示例；部分 API 配错误示例，展示参数校验和报错。

## 第一批：联调台框架 + 已有 16 组示例（约 2–3 天）— 已完成 2026-10-29

> 交付：`apps/debug`（端口 5188，`npm run dev` 一并启动），共 16 组 74 段示例（含 12 段错误示例）。
> 验证：`npm run test:e2e:debug` 在泵站产线案例下逐个运行全部示例，校验成功/报错符合预期，清理后监听数、场景文档、标注、动画、选择、爆炸量回到基线；另覆盖界面运行、事件面板、重置案例、空场景、切换已发布场景。完整构建、21 项单元测试、12 项 E2E 均通过。

- [x] 三栏界面、案例切换、代码编辑与运行
- [x] 返回值 / 日志 / 错误面板、事件面板、耗时与请求编号
- [x] 运行前清理、重置案例
- [x] 16 组示例，约 60–70 段：
  - [x] Viewer 生命周期
  - [x] 场景
  - [x] 实体
  - [x] 层级
  - [x] 相机
  - [x] 选择
  - [x] 外观状态
  - [x] 工业拆装
  - [x] 模型动画
  - [x] 工况与告警
  - [x] 剖切
  - [x] 测量与拾取
  - [x] 标注
  - [x] 事件
  - [x] 诊断
  - [x] 平台

交付后即可开始联调现有 SDK。

## 第二批：高频新增 6 项（约 4–5 天）— 已完成 2026-10-29

每项交付：SDK 接口 → 类型与参数校验 → 资源释放 → 联调示例 → 自动化测试。

- [x] 描边高亮（替代当前包围框）：`viewer.outline`、`selection.setStyle`
- [x] POI 标记：`viewer.poi`、`poi.click` 事件
- [x] 三维挂接 HTML 窗口：`viewer.overlays`
- [x] 视点书签：`viewer.bookmarks`
- [x] 相机限制：`camera.setLimits / getLimits / resetLimits`
- [x] 相机模式 RTS / FPS（第一人称）/ TPS（第三人称）：`camera.setMode / getMode`（验证：`tests/e2e/camera-modes.spec.ts`）
- [x] 相机碰撞与地面自适应：`camera.setCollision / getCollision / resetCollision`、`setGroundAdaption / getGroundAdaption`、`showCollisionBounds`
- [x] 截图与框选拾取：`viewport.capture(options)`、`picking.box / startBoxSelect`

> 联调台同步改造：三维视图居中、脚本编辑与回调日志在右侧；CodeMirror 6 语法高亮；左/右/上下窗格可拖拽并记忆尺寸；返回值、日志和 SDK 真实事件同步打印到 F12 控制台。
> 验证：`tests/e2e/batch2.spec.ts`（描边像素、POI 点击与纹理释放、HTML 窗口跟随/遮挡/防注入、鼠标框选、2 倍截图、相机限制与禁用缩放）、`tests/features.test.ts`，以及全部 22 组 106 段联调示例（含 18 段错误示例）。

## 实体模型改造（2026-10-29，第二批之后）

按 wdpapi 理念重构：设备模型与覆盖物统一为实体，通过 API 即时创建、更新、删除。

- [x] 鼠标左键平移、右键旋转
- [x] 实体通用字段 eid / type / entityName / customId / customData / parentEid / bVisible / bLocked
- [x] 场景级通用行为：add / create / creates、getBy*（eid、customId、entityName、类型）、update / updates / updateBy*、setLocation(s) / setRotator / setScale3d / setVisible / setLocked、delete / clearBy* / clear、setEntityOutline / setEntityHighlight、getBoundingBox、covering.get / clear
- [x] 实例行为：get / update / delete / setVisible / setLocation / snapTo / setEntityOutline / setEntityHighlight / onClick / onDbClick / onMouseEnter / onMouseOut
- [x] 覆盖物：Poi、Window（原 HTML 窗口，改为 url + iframe）、Range、Path（含管线）、Parabola、Text3D、HeatMap、HighlightArea，字段与枚举取自 wdpapi 源码
- [x] 删除无出处能力：工业拆装/检修流程、工况绑定与遥测、appearance.setState、运行时视点书签、旧 poi / overlays 接口
- [x] 联调台按参考平台菜单重排为 25 组 138 段示例（含 16 段错误示例）；演示大屏改为业务侧通过实体 API 驱动可视化
- [x] 验证：23 项单元测试、21 项 E2E（含 8 类覆盖物像素与资源释放、CRUD、事件、Window、描边高亮、鼠标键位、框选、相机限制），SDK 包外部安装检查

## 第三批：剩余能力（按 wdpapi 出处重新确认）

- [x] 路径 / 管线（含流动效果）→ Path
- [x] 区域围栏 → Range
- [x] 三维文字 → Text3D
- [x] 平面热力图 → HeatMap
- [x] 环境：对应 wdpapi Environment（SetSkylightTime、SetSceneWeather、SetSceneCustomSettings、SetScenePostSettings）
- [x] 实体运动：对应 wdpapi Animation（PlayLocationAnimation / PlayRotationAnimation / PlayScaleAnimation / PlaySelfRotationAnimation）与 Bound 沿路径移动（MoveAlongPath，配合 Path passColor）
- [x] 取点工具（PickerPoint / PickerPolyline）、屏幕坐标转世界坐标、画面内实体、测量 start / end
- [x] 相机：复位、平移、旋转、自转、跟随、速度
- [x] 所有进入模式的接口补齐退出 / 恢复与状态查询；Esc 退出交互模式
- [x] 联调台“API 说明”弹窗：131 条接口说明（参数、类型、默认值、取值、返回值、错误、退出方式、对应 wdpapi），按当前示例自动识别，可搜索全部接口

## 约定

1. 接口理念对齐 wdpapi（实体 + 通用行为 + 覆盖物类型字段），调用写法为新 SDK 风格（`viewer.scene.add(new Poi({...}))`），不兼容旧写法。
2. 覆盖物为运行时实体：可通过 SDK 即时创建、更新和删除，暂不写入场景发布文件，也不能在编辑器中编辑。如需编辑器支持并随版本发布，每类另加约半天到一天。
3. 示例代码在浏览器中直接执行。联调台限本机使用并要求登录，不作为对外服务部署。
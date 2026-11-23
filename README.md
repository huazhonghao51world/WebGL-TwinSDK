# Three.js 数字孪生 P0 工程版

一个**不依赖 WDP、UE、cloudapi 或像素流**的本地 WebGL2 数字孪生闭环：

```text
资产导入/校验 -> 场景编辑 -> 持久化草稿 -> 不可变发布版本
                                                   |
独立二开大屏 <- 自有 SDK（实体 + 覆盖物）<- Three.js 运行时 <- 版本化 GLB/元数据
     |
业务数据 -> 实体 API（POI / 高亮 / Window …）-> 三维联动
```

当前交付是可运行、可测试的 P0 开发版，不是生产平台，也不是所有原 wdpapi 功能的完整重写。

- 依据：[完整架构与 Demo 方案](../threejs-twin-research/数字孪生自有SDK架构与初探Demo解决方案.md)。
- 资产协作：[资产交接清单](./docs/资产交接清单.md)、[元数据示例](./docs/asset-metadata.example.json)。
- 验证证据：[P0 验证与交付记录](./docs/P0验证与交付记录.md)。
- 接入说明：[SDK 与三端接口](./docs/SDK与三端接口.md)。

## 1. 立即运行

已验证环境：Windows、Node.js 22.20.0、npm 11.6.2。Node 22 的 `node:sqlite` 会输出实验性 API 提示；这是已知开发环境限制，不应当作生产部署承诺。

```powershell
Set-Location 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0'
npm ci
npm run dev
```

默认入口（顶部悬浮导航可在各站点间切换，登录会话共享）：

- 案例中心 / 编辑器：<http://127.0.0.1:5186>（案例列表 → 创建/编辑 → 保存 → 发布 → API 联调；资产库、Agent 管理也在此站点）
- API 联调台：<http://127.0.0.1:5188>（选择已发布案例 → 选择示例 → 编辑并运行；`npm run test:e2e:debug` 运行全部示例）
- 业务大屏：<http://127.0.0.1:5185>

局域网开放：`npm run dev:lan`。API 与三个页面改为监听 0.0.0.0，本机各网卡 IP 自动写入 `TWIN_PUBLIC_HOSTS`，使编辑器、联调台的登录会话接受这些主机名；访问地址以启动日志为准，如 `http://10.67.8.183:5186`。也可手动设置 `TWIN_API_HOST`、`TWIN_WEB_HOST`、`TWIN_PUBLIC_HOSTS`。
- API 健康检查：<http://127.0.0.1:5184/api/health>

启动器会：

1. 检查三个端口是否空闲，不结束已有进程。
2. 构建 SDK/平台包。
3. 初始化 SQLite 和内容寻址文件存储。
4. 通过**与上传资产相同的导入/校验链路**生成工业 GLB 样板。
5. 创建并发布 `line-a` 和 `stress-lab`。
6. 启动 API、独立资产 Worker、两个 Vite 应用，并检查服务就绪。

默认样板：

| 场景 | 内容 |
|---|---|
| line-a | 3 台泵组 + 1 台阀组，设备树、构件、原生动画；大屏用 POI 显示模拟温度、用实体高亮表示告警 |
| stress-lab | 1,000 台刚性实例化设备、10,000 个语义节点、9,000 个绘制实例、3,000 个 GPU 标注 |

所有样板和模拟数据均明确标记，不能代替真实资产保真与生产数据验收。

### 首次登录

平台使用账号密码登录（暂不区分权限），内置管理员账号：

| 用户名 | 密码 |
|---|---|
| `admin` | `admin123` |

可在启动进程中用 `TWIN_ADMIN_USER`、`TWIN_ADMIN_PASSWORD` 覆盖。登录后使用 HttpOnly、SameSite=Strict Cookie（8 小时），同一主机名下编辑器、API 联调台与业务大屏共享会话；密码不写入前端源码、不通过 URL 传递、不存入 localStorage。内置口令仅用于内网开发环境，部署到共享网络前务必通过环境变量修改。

### 修改端口或数据目录

```powershell
$env:TWIN_API_PORT = '5384'
$env:TWIN_DEMO_PORT = '5385'
$env:TWIN_EDITOR_PORT = '5386'
$env:TWIN_DATA_DIR = 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\.data-local'
npm run dev
```

保持仅绑定 `127.0.0.1`。本版没有面向公网的部署模式；不要直接修改 host 后暴露给局域网或公网。

在启动终端使用 Ctrl+C 停止整个开发栈。重新启动不会覆盖已有草稿、发布版本或导入资产。

## 2. 体验三端闭环

### 主流程：案例列表 → 创建/编辑 → 保存 → 发布 → API 联调

1. 登录 <http://127.0.0.1:5186>，进入「案例中心」：卡片/列表查看全部案例的发布状态、实体与资产数量、DSL 合同版本。
2. 点击「新建案例」：选择**空白案例**、**基于资产**（以资产库模型为底板）或**导入 DSL 场景包**（见下节）。
3. 案例编辑器：
   - 左侧「场景大纲」：DSL 业务实体（只读，可聚焦/高亮/临时隐藏）、模型实例与节点；「案例资产」：本案例引用的资产，并可从资产库预览放置。
   - 右侧「属性 / 视点 / 发布 / 协议」：编辑名称、业务 ID、父子关系、位姿、显隐、基础色/PBR；管理视点（第一个为初始视角）；查看版本历史、回滚、SDK 接入片段；直接编辑协议 JSON。
   - 画布工具：选择/移动/旋转/缩放 Gizmo、聚焦、回到初始视点、恢复会话。
4. 「保存」（Ctrl+S）持久化草稿（乐观锁）；撤销/重做为 Ctrl+Z / Ctrl+Shift+Z。
5. 「校验并发布」：资产 hash、节点映射、DSL 业务实体引用等不满足时明确失败；成功后生成不可变版本。
6. 「API 联调」：在联调台自动加载该案例的已发布版本，逐条运行示例或自写脚本。
7. 「发布」页签中可「大屏验证」任一版本；admin 可将发布指针回滚，已有大屏不会被强制热更新。

### 导入 DSL 场景包（场景侧合同 0.1.0-draft）

场景侧交付的目录（如 `threejs-twin-research/demo`）包含 `scene/scene.json`、`asset-lock.json`、`registry.json`、`metadata/*.json`、`assets/*.glb`，可选 `package.manifest.json`。

1. 案例中心 → 「导入 DSL 场景包」→ 选择交付包根目录（或拖入文件夹）。
2. 浏览器端校验并给出诊断：整包清单摘要、锁文件与场景一致性、GLB sha256、`extras.twinNodeId` 节点映射、实体/视角/绑定/交互引用、注册表登记；存在错误时不能导入。
3. 填写案例名称与 ID，勾选资产授权 →「导入并创建案例」：GLB 按清单节点生成元数据（`nodeKey = nodeId`）经 Worker 校验入库，再生成案例草稿：
   - `models` → 模型实体（四元数转 XYZ 欧拉角）；`camera.views` → 视点（`initialViewId` 置首）；
   - `entities / bindings / interactions / presentation / requiredCapabilities` → 场景文档 `semantics`，随发布版本与交付码一并下发。
4. 编辑器中核对后保存、发布，再进入 API 联调台运行「DSL 场景契约」分组示例。

二开侧使用 DSL 命令：

```ts
import { createTwinApp, createDslSession } from '@twin/sdk';
const app = await createTwinApp({ container, serverUrl, deliveryCode });
const dsl = createDslSession(app.viewer);            // interactions 默认开启
const result = await dsl.execute({ commandId: 'c1', type: 'camera.focus', payload: { entityId: 'AC-N03' } });
// result.status: 'succeeded' | 'failed' | 'cancelled'；error.code 为合同错误码
```

支持合同 8 个核心命令（camera.focus / camera.flyToView / camera.reset / selection.set / visibility.set / highlight.set / highlight.clear / scene.resetSession），`sceneInstanceId` 由运行时按每次加载生成（`viewer.scene.getInstanceId()`），同 `commandId` 幂等、不同参数返回 `COMMAND_ID_CONFLICT`，被新相机操作打断返回 `cancelled / COMMAND_SUPERSEDED`。

当前限制：环境与状态样式预设只有名称（使用默认环境与高亮色）；绑定已保存但平台未接实时数据源；插件声明不执行；`selection.set` 仅单选；只导入每个资产的一个画质变体（优先 standard / baseline）。可选的 `KHR_lights_punctual` 扩展若仅有灯光参数类校验错误，会记录为资产报告中的容忍项而非拒绝。

### 案例专属功能 customApi（定制 SDK）

公共 SDK 之外，案例专属能力由研发在代码仓的定制 SDK `packages/custom-sdk`（`@twin/custom-sdk`）中封装开发，随 `@twin/sdk` 一起构建交付；平台只负责**登记、绑定到案例版本、联调、交付**，不在平台上写代码。DSL 中的功能类声明不再作为功能来源。

**研发一个函数**（代码侧）：

```ts
// packages/custom-sdk/src/features/pump.ts
export const focusDevice = defineCustomApi<{ entityId: string; durationMs: number }>({
  featureId: 'pump.focus-device', version: 1, name: 'focusDevice', title: '聚焦设备',
  category: '设备', originSceneIds: ['line-a'], source: 'packages/custom-sdk/src/features/pump.ts',
  params: [{ name: 'entityId', type: 'entityId', required: true }, { name: 'durationMs', type: 'number', default: 600 }],
}, async ({ viewer, params, api, log, signal }) => {
  viewer.selection.set({ entityId: params.entityId }, 'api');
  await viewer.camera.focus({ entityId: params.entityId }, params.durationMs);
});
```

在 `src/registry.ts` 的 `CUSTOM_APIS` 中注册，`npm run dev` / 构建后生效。不兼容修改请新增 `version: 2` 的条目，并保留旧版本，直到没有已发布案例引用它。

**平台侧使用**：

1. 资产库 →「专属功能」：列出定制 SDK 中的全部函数（按来源案例分组、参数、版本、引用案例）。可点「复用到案例」，以「函数@版本」绑定到任意案例，并可改调用名。
2. 案例 →「API 联调」→ 左侧「案例专属 customApi」：点 `+` 引入函数。点函数会显示文档，并生成一段调用脚本（参数可改），「运行」直接作用于当前场景。有新版本时可「升级到 vN」，也可以「解绑」。普通示例脚本里也能用 `customApi.call(...)`。
3. 发布案例时冻结当时的绑定，发布记录里可见 `name@vN`。交付侧只按该发布版本的绑定激活函数；回滚发布，绑定也一起回滚。

**二开调用**：

```ts
const app = await createTwinApp({ container, serverUrl, deliveryCode });
app.customApi.list();
await app.customApi.call('focusDevice', { entityId: 'device-0002' });
```

**校验与报错**：参数按声明校验，缺必填、类型不符或多传参数会抛 `E_INVALID_ARGUMENT`。名称不存在抛 `E_NOT_FOUND`。二开所用 SDK 构建里没有对应的函数版本时，抛 `E_CAPABILITY_UNAVAILABLE`，需要升级 SDK。

**接口**：`GET /api/custom-features`、`GET/PUT /api/scenes/:id/custom-apis?revision=draft|published|r-…`，交付侧 `GET /api/delivery/custom-apis`。

#### 场景侧接口包（customApi package）

除了在 `@twin/custom-sdk` 里由我们自己开发的函数，场景侧也可以交付打包好的接口包：`manifest.json` + 单个 ESM 入口文件。接口包的上传方式：

- 在 API 联调里用「上传接口包」按钮上传；
- 或放在 DSL 包的 `customApi/` 目录，随 DSL 包一起导入。

**运行方式**：函数通过 `host`（`viewer.extensions`）拿到受控的 three.js 能力，包括场景、相机、渲染器、每帧回调、渲染接管、相机接管，以及登记可回收的状态。退出联调、重新加载场景或销毁视图时，平台统一 `reset` 还原。

**存储**：接口包按内容哈希存储。同一个 `featureId@version` 的实现不可修改。发布案例时冻结函数绑定，交付侧只能读取该发布版本引用的包。

**模板与开发约定**：见 `../threejs-twin-research/customapi-template/README.md`。

**接口**：`GET/POST /api/custom-api-packages`。
### 业务联动

- 设备树定位三维，三维点选返回实体 `eid / type / nodeKey`，打开详情；点击设备上方 POI 同样定位设备。
- 模拟数据源只产出数值；大屏通过 `scene.updates` 刷新 POI 温度文字、通过 `setEntityHighlight` 表示预警/严重告警，并自行维护告警列表。
- 资产实际携带的原生动画片段、暂停/seek/倍速。
- 相机聚焦/总览，实体隔离，单剖切平面，点击两个表面测距。鼠标左键平移、右键旋转。
- “历史快照”回放最近最多 60 份每秒采集的模拟数据，并按同样方式映射到实体。
- “全画幅测试”让三维绘图缓冲区覆盖完整窗口，同时保留大屏面板、图表和工具。
- “导出诊断”输出版本、绘图尺寸、帧耗时、资源计数、覆盖物与监听数量等统计。

### 导入自己的 GLB / FBX

1. 打开顶部导航「资产库」→「导入 GLB / FBX」。默认自动生成基础节点与动画元数据，无需手写 JSON；已有 GLB 元数据仍可用「自定义元数据」模式导入。
2. 填写名称、资产 ID，确认使用授权。FBX 需明确源单位（m/cm/mm）、向上轴（Y/Z），并提供外置 PNG/JPEG/WebP 贴图。
3. FBX 使用 Three.js 在本机浏览器转换为自包含 GLB；缺贴图、贴图解码错误、加载器纹理损失警告会阻断。转换完成后上传原件和 GLB。**本机转换阶段还不是服务端持久任务**，关闭页面后需重新提交。
4. 观察 queued/running/ready/failed。Worker 独立检查 GLB 边界、节点/动画和 **本地 Khronos glTF Validator** 结果，不因浏览器转换成功而跳过校验。
5. ready 后在资产库点击「预览」核对米制尺寸、朝向、材质、动画及质检警告，可「以此资产新建案例」；或在案例编辑器「案例资产」页签中「预览放置」到当前案例。
6. 保存、发布，在独立大屏验证。SDK 可通过 `platform.registerAsset` + `viewer.scene.add` 动态加载已入库版本；联调台“平台接口 → 动态加载资产库模型”有可运行示例。
7. 场景引用缺失的资产版本会阻止发布，不会按同名对象偷偷匹配。原件哈希与文件名保留在资产 `source` 中，标准 GLB 和元数据继续使用内容寻址存储。

当前范围：模型与选中贴图合计不超过 500 MiB，转换输出同样不超过 500 MiB（API/Worker 开发进程堆上限已相应调到 3 GiB/4 GiB）；大文件 FBX 在浏览器内转换会占用数倍内存，数百 MiB 时建议直接交付 GLB；运行资产为自包含、dense accessor 的 GLB 2.0。FBX 采用浏览器端转换，适合中小型交付；不承诺复杂程序材质、非烘焙约束和动画无损转换。坐标声明和尺寸须人工复核。

明确不支持：CAD/IFC、超大底板分块/LOD、GLB 外链或 data-URI 纹理/缓冲区、稀疏 accessor，以及尚未启用的 Draco/Meshopt/KTX2 必需扩展。失败任务不会创建成功的空模型。FBX 外置贴图嵌入输出 GLB，独立贴图原件不另外归档，请模型组保留完整源工程。

自动节点标识只保证在当前资产版本内稳定，不推导跨导出 GUID、BOM、业务编码或工艺。预览确认是使用前检查，不代表已完成真实工程尺寸/保真验收。

骨骼模型的标准加载/原生动画由 GLTFLoader 支持，但真实骨骼资产尚需交付后验证；P0 刚性实例化不接受骨骼模型。

## 3. 工程结构

| 位置 | 职责 |
|---|---|
| [packages/contracts](./packages/contracts) | Zod 契约、错误码、场景/资产/发布 DTO、稳定 ID 约束 |
| [packages/runtime](./packages/runtime) | Three.js、本地模型加载、语义/渲染分离、实例化、实体与覆盖物（[entity/](./packages/runtime/src/entity)）、相机、动画、拾取和释放 |
| [packages/sdk](./packages/sdk) | 二开公共入口、类型与 HTTP/资产 Provider、DSL 场景包导入与命令会话（[dsl.ts](./packages/sdk/src/dsl.ts)）；无 Vue 依赖 |
| [packages/editor-kernel](./packages/editor-kernel) | 编辑命令、快照、dirty、撤销/重做 |
| [services/platform](./services/platform) | SQLite、内容寻址文件、导入 Worker、权限、草稿/发布/回滚 |
| [apps/demo](./apps/demo) | 独立二开大屏、模拟数据适配器、图表与业务交互 |
| [apps/editor](./apps/editor) | PaaS 主站：案例中心、案例编辑器（大纲/资产/属性/视点/发布/协议）、资产库、DSL 导入、Agent 管理 |
| [apps/shared](./apps/shared) | 设计系统（UI/UX Pro Max 生成的 tokens）、悬浮导航、登录门禁、图标 |
| [examples/package-consumer](./examples/package-consumer) | 不依赖 Vue 的真实 SDK 压缩包消费示例 |
| [tests](./tests) | 契约/平台/数据测试与浏览器端到端、性能脚本 |

两个应用通过包名导入构建后的 SDK，不使用指向 SDK 源文件的 Vite alias。

## 4. 持久化和一致性

默认数据目录中的内容：

```text
.data/
  platform.sqlite          资产版本、任务、场景草稿、发布记录、审计
  objects/                 以 SHA-256 命名的 GLB、元数据和发布清单
  access-keys.json          旧版访问码文件（已改为账号登录，不再生成或读取）
```

- 对象先完整写入临时文件，再通过链接原子进入内容寻址空间；读取时验证 hash。
- 草稿保存要求 `If-Match`，并使用 SQLite 事务中的版本比较，冲突返回 409。
- 发布先检查资产和绑定，再写不可变 manifest，最后在事务中写 release 和发布指针。
- 校验失败或草稿在发布期间变化，不更新发布指针。
- 回滚比较当前发布 revision，防止覆盖别人的并发发布。
- Worker 使用数据库任务、租约和尝试次数；校验失败可观察，失败重试有上限。
- 页面、API 进程重启后可读取同一发布版本。

这是经确认采用的 **SQLite + 本地内容寻址文件开发部署**，不是已经接好的 PostgreSQL/S3。服务边界和公开协议已建立，但生产存储适配、迁移、备份恢复、租户隔离和 SSO 需要后续实施与验收。

## 5. 构建与测试

```powershell
npm run build
npm test

# 浏览器缺失时安装；只写当前工程的 .tooling 目录
npm run setup:browser
npm run test:e2e

# 在工作区外的新临时工程安装真实 tgz，检查类型、ESM 和浏览器打包
npm run test:package
```

端到端测试使用独立的 5284/5285/5286 端口、随机凭证和临时数据库，结束后清理自己的测试数据，不操作默认开发数据。

测试覆盖资产 HTTP 导入/Worker、编辑发布到独立大屏、真实画布拾取、剖切、表面测量、原生动画、8 类覆盖物渲染与释放、实体增删改查与事件、鼠标键位、取消、多实例、资源计数、WebGL context 恢复，以及文件服务对访问码的阻断。

### 可复现性能脚本

```powershell
# 默认：真实 GPU，1080p 与 4K 各 5 轮，每轮 60 秒
npm run test:benchmark

# 仅用于调试的短测，不能替代正式验收
$env:TWIN_BENCHMARK_SECONDS = '5'
$env:TWIN_BENCHMARK_REPEATS = '1'
npm run test:benchmark
```

Windows 硬件模式使用独立 Chromium + D3D11，并检查实际 renderer 不是 SwiftShader。无可用真实 GPU 时明确失败；要研究软件渲染可显式设置 `TWIN_GPU_MODE=software`，两类结果不得混算。

输出到 [artifacts/validation](./artifacts/validation)，记录浏览器、CPU、内存、GPU、原生绘图尺寸、场景规模、实际接收速率、帧耗时和数据提交时延。

注意：

- 默认功能测试可采用软件渲染，这不代表目标 GPU 性能。
- 标注“4K”前必须检查实际缓冲区为 3840×2160，不能只看浏览器窗口大小。
- 帧时间统计基于 rAF；数据时延为 **SDK applyBatch 入口到对应状态的帧提交**，不含设备到浏览器网络时延，也不等于显示器扫描完成。
- `geometries / textures` 是对象计数，不是显存字节。
- 合成资产测得的帧率不能作为真实工业模型的性能承诺。

## 6. SDK 压缩包交付

```powershell
npm run build:packages
npm run pack:sdk
```

输出到 [artifacts/packages](./artifacts/packages)：

```text
twin-contracts-0.1.0.tgz
twin-runtime-0.1.0.tgz
twin-sdk-0.1.0.tgz
twin-editor-kernel-0.1.0.tgz
```

二开业务通常安装前三个；编辑器内核是独立可选包。本次没有向公共 npm 发布任何包。

独立消费示例：

```powershell
Set-Location 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\examples\package-consumer'
npm install
npm run dev
```

示例默认端口 5187，代理已启动的 5184 API。如果复制到其他目录，调整三个本地 tgz 的依赖路径和代理配置。

### 内部源与交付码（业务团队推荐方式）

面向业务团队的单包 `@twin/web-sdk` 发布到 Verdaccio 内部源；业务项目只需「交付码 + 平台地址」即可渲染已发布案例：

```powershell
npm run build:web-sdk     # 构建 packages/web-sdk/dist（ES2019，内置 three.js）
npm run publish:web-sdk   # 构建并发布到 Verdaccio（http://localhost:4873/）
```

交付码配置、Verdaccio 操作步骤、版本规则与 Vue 模板 `twin-vue-starter` 见 [交付码接入与内部源发布](./docs/交付码接入与内部源发布.md)。

## 7. 当前明确边界

- 已实现核心 P0 三端闭环；真实资产保真、真实业务网关、最低规格终端和完整长稳验收仍以实际资料为准。
- 标准 GLB 校验/打包不是 CAD 转换或网格优化；没有宣称执行了未实现的转换流程。
- 剖切是平面裁剪，不含实体封口、精确体积或 CAD 布尔运算。
- 覆盖物（POI、Window、Range 等）是运行时实体，不写入发布文档。
- 实例化只接受刚性、无原生动画片段、单材质 primitive；实例化 PBR 标量变化需重新分批加载，不能偷偷影响所有实例。
- 当前业务数据适配器为模拟源；真实 WS/SSE/MQTT 网关、数据质量语义与端到端延迟须接入后验证。
- 告警有独立 eventId 去重和 alarmId 生命周期；每个数据模式最多保留 50,000 个事件 ID。达到容量明确报错，生产告警历史仍由业务系统负责。
- 会话态显隐/高亮/锁定不会自动保存到发布文档。
- 浏览器接收完整几何后无法保证不可提取；敏感 CAD/内部结构必须在交付前处理为允许下发的展示级资产。

## 8. 主要依赖

Three.js、Vue、Zod、Fastify、glTF Transform 为主要实现依赖；Khronos glTF Validator 用于本地格式校验。第三方许可随依赖包提供，包含 MIT、Apache-2.0 等；输入资产的授权必须单独确认，不能因工具开源而自动获得资产发布权。

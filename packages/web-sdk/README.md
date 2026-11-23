# @twin/web-sdk

输入**交付码**即可渲染已发布案例的 3D 场景，并通过 SDK 接口做业务二次开发。

- 单文件自包含：已内置 three.js（以 `THREE` 导出）、zod 与渲染运行时，**无需额外依赖**。
- 编译目标 ES2019：Vue CLI 4 / webpack 4、Vite、webpack 5 及 `<script>` 标签均可直接使用。
- 交付码**跟随当前发布版**：案例重新发布后场景自动更新，业务添加的覆盖物与相机视角会保留。

## 安装

```bash
# 项目根目录 .npmrc（向平台管理员索取账号后执行 npm login --registry http://<源地址>:4873/）
@twin:registry=http://<源地址>:4873/

npm i @twin/web-sdk
```

## 快速开始

```js
import { createTwinApp } from '@twin/web-sdk';

const app = await createTwinApp({
  container: document.getElementById('scene'),   // 需有宽高
  serverUrl: 'http://<平台地址>:5184/api',
  deliveryCode: 'TWN-DEMO-LINEA-0001',
  onProgress: ({ stage, percent }) => console.log(stage, percent),
});

const { viewer } = app;
viewer.events.on('entity.click', e => console.log('点击', e && e.entity.eid));
await viewer.camera.focus();                                     // 聚焦全场景
await viewer.scene.add({ type: 'Poi', location: [0, 2, 0], poiStyle: { labelContent: ['1 号泵', 'ffffff', '14'] } });
await viewer.camera.setMode('FPS');                              // 第一人称漫游
```

`<script>` 方式：引入 `dist/twin-web-sdk.iife.js`，全局变量为 `TwinSDK`。

## 主要接口

| 入口 | 说明 |
|---|---|
| `createTwinApp(options)` | 交付码 → 渲染场景，返回 `TwinApp` |
| `app.viewer` | 完整 SDK 能力：`camera`、`scene`、`motion`、`environment`、`tools`、`picking`、`selection`、`outline`、`clipping`、`measurements` 等 |
| `app.scene` | `{ sceneId, name, revision }` 当前渲染的发布版本 |
| `app.events` | `app.updating` / `app.updated` / `app.updateFailed` |
| `app.checkForUpdate()` | 立即检查新发布版本 |
| `app.dispose()` | 释放 WebGL 与全部资源（组件卸载时必须调用） |

`createTwinApp` 参数：

| 参数 | 类型 | 说明 |
|---|---|---|
| `container` | `HTMLElement` | 渲染容器 |
| `serverUrl` | `string` | 平台 API 根地址，如 `http://10.0.0.2:5184/api` |
| `deliveryCode` | `string` | 交付码 |
| `autoUpdate` | `boolean \| { intervalMs }` | 自动跟随发布版，默认 `true`，30 秒检查一次（页面隐藏时暂停） |
| `pixelRatio` | `number` | 0.5–2，默认 1 |
| `signal` | `AbortSignal` | 取消加载 |
| `onProgress` | `({ stage, percent }) => void` | `auth` → `download` / `decode` → `ready` |

## 场景 AI 助手（`@twin/web-sdk/agent`）

```js
import { createSceneAgent, describeStep, RATING_OPTIONS, REASON_OPTIONS } from '@twin/web-sdk/agent';

const agent = createSceneAgent({ app, clientName: 'my-bigscreen' });   // app = await createTwinApp(...)
const { turnId, reply, steps, outcome } = await agent.ask('让泵2绕迪士尼巡航一圈', {
  onStep: step => console.log(describeStep(step)),   // 实时步骤，如「沿路径运动：Pump 2 绕 迪士尼 …」
});
// 用户评价（满意 / 部分满足 / 不符合 + 原因 + 备注），进入平台「Agent 管理」统计
await agent.feedback(turnId, { rating: 'unsatisfied', reasons: ['wrong_result'], comment: '路线穿模了' });
agent.reset();     // 新对话
agent.dispose();   // 组件卸载
```

- 大模型在平台「编辑器 → Agent 管理 → 模型配置」中设置（OpenAI 兼容接口），浏览器只持有交付码令牌。
- 平台未配置大模型或不可达时自动降级为本地规则；平台不可达时不记录、`feedback` 不可用（`answer.recorded === false`）。
- 工具在浏览器内执行，作用于 `app.viewer`；Agent 创建的标注统一以 `agent-` 前缀命名，`reset_scene` 可一键还原。
- 每个步骤的 `step.sdkCalls` 记录该步真实调用的 SDK 公开接口（`api`、`args`、`result` / `error`、`ms`），平台对话记录中可查看与按接口筛选。
- Vue CLI 4 / webpack 4 也可直接 `import '@twin/web-sdk/agent'`（包内 `agent/package.json` 兼容旧解析）。

## 控制台日志

- 首次创建场景时打印 SDK 签名（版本、构建时间、作者）。
- `TwinLog` 中文分级日志：`info`（默认，生命周期与关键事件）、`debug`（再加全部修改类接口调用与监听注册）、`trace`（再加查询类接口与高频事件）、`off`（关闭，含签名）。

```js
import { TwinLog } from '@twin/web-sdk';
TwinLog.setLevel('debug');                  // 或控制台：localStorage.setItem('twin:log', 'debug') 后刷新
```

## 错误

所有异步接口失败时抛出 `TwinError`（`error.code` 可用于分支处理）：

| code | 含义 |
|---|---|
| `E_DELIVERY_INVALID` | 交付码不存在或已停用 |
| `E_DELIVERY_EXPIRED` | 交付码已过期 |
| `E_PERMISSION_DENIED` | 当前页面域名不在该交付码的允许列表 |
| `E_STORAGE` | 无法连接平台 |
| `E_UPSTREAM` | 平台调用大模型接口失败（Agent） |
| `E_ASSET_LOAD_FAILED` | 模型下载或校验失败 |
| `E_INVALID_ARGUMENT` | 参数不合法（`error.details` 含字段明细） |

## 约定

- 长度单位米，Y 轴向上。
- 进入类接口均有对应退出接口，如 `camera.setMode('FPS')` ↔ `camera.setMode('RTS')`、`tools.startPickPoint()` ↔ `tools.endPickPoint()`。

## 性能建议

SDK 内部已做合批、剔除与 BVH 拾取，以下为业务侧注意事项：

- 覆盖物请批量创建：`scene.create(defaults, list)` / `scene.add([...])`，避免循环逐个 `await scene.add()`。
- 叠在三维画面上的 `backdrop-filter: blur(...)` 面板，浏览器每帧都要对下方画面重新模糊。独显上影响很小（RTX 3070 上 6 块面板实测差异在测量误差内），集显/低配机器上面板多、模糊半径大时建议改为半透明纯色背景。
- `pixelRatio` 保持 1（默认）即可；调到 2 时像素量变为 4 倍。
- 同一页面不要再常驻第二个 WebGL 上下文（如 echarts-gl 3D 图表）持续动画，它与场景争抢 GPU。

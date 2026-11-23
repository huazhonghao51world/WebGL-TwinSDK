# 灯塔工厂-场景Agent助手

- Copilot 会话 ID：`b22cbdb2-e505-4875-a392-97f1df6e5683`
- 开始时间：2026-11-06T05:53:45.913Z
- 工作目录：E:\All_in_wdp

## 第 1 轮提问（2026-11-06T05:58:21.966Z）

E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0   这个产品中 ，在案例 【灯塔工厂 · 精密零部件智能加工车间】 中 有很多customAPI以及dengta项目交付端的多组公共SDK接口组合的业务。请你参考现在  E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\dengta项目功能需求 功能清单，实现场景Agent助手至少能完成这些需求功能，同时还要满足基本得物体聚焦，生成遮盖物等等基本操作。

### 最终回答

场景 Agent 助手现在可以在灯塔工厂案例里操作节点级设备、调用案例专属函数，需求清单里的功能都已接入。全量类型检查（`npm run typecheck`）和 `npx vitest run` 都通过（12 个测试文件、75 个用例）。目前只用模拟的 viewer 和函数集测试过，还没在真实页面里跑过。

**原来的问题**
- **设备找不到**：灯塔案例只有 1 个整体模型 `factory`，56 个业务设备（CNC、AGV、管网、电能表等）都是模型内部的节点。Agent 原来只认整体模型，所以这些设备一个也找不到。
- **不会调用案例函数**：案例绑定了 lighthouse-kit 1.3.0 的 42 个专属函数（customApi），Agent 原来完全不会调用。

**改了什么**（都在 `packages/agent/src`）
1. **节点级设备也能操作**（[catalog.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/agent/src/catalog.js)、[tools.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/agent/src/tools.js)）
   - 这些设备现在能检索、聚焦并选中、描边、高亮、显示/隐藏（包括"只看某些设备"），也能打点、加文字、画范围、画路径、做热力图、测距离。
   - 加了中文同义词，比如"空压机""管网""应急物资"能搜到对应设备。
   - 名称支持宽松匹配，如"CNC01""2号加工中心"。
   - 对这类设备做"移动/运动"时会明确报错，并提示改用案例里的布局编辑或运转动画函数。
2. **案例函数自动变成大模型工具**
   - 用 `createSceneAgent({ app })` 创建时，会读取 `app.customApi`，生成 `case_*` 工具。案例换版本后会自动更新。
   - 调用时把设备名称换算成设备编号，参数类型自动转换。调用记录随对话一起上报平台。
   - 系统提示里加了规则：能用案例函数完成的需求优先用它。
   - 工具总数 73 个，在平台网关 100 个的上限内。
3. **新增通用的路线漫游工具 `play_tour`**：按预设视角依次飞过去，每站暂停并弹出站点名和附近设备，对应需求 3.2。"一键复位"现在也会同时撤销案例函数加的效果（报警、拆解、透视、仿真等）。
4. **不连大模型也能用**（[localPlanner.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/agent/src/localPlanner.js)）：本地规则覆盖了设备四态、报警注入/解除、健康视图、爆炸拆解、透视建筑和地下管网、整线生产、溯源、产品/设备跟随、库存与出库、布局编辑与作业仿真、面积/距离测量、昼夜时间、第一人称、调材质、漫游、聚焦、围栏、一键复位。

**需要你知道的**
- 设备状态、健康度这类业务数据，用户没提供时 Agent 用的是**模拟数据**，回复里会注明。
- 要让真实交付端用上，还需要运行 `npm run build:web-sdk` 重新打包 SDK，我没有执行这一步。

**其他改动**
- 新增测试 [agent-dengta.test.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/tests/agent-dengta.test.ts)。
- 用真实的 lighthouse-kit 清单核对过生成的工具，参数和可选值都正确。
- Agent 用到的 SDK 接口从 51 个增加到 58 个，已同步更新 `coverage.json` 和 `sdk-exclusions.json`。
- [CHANGELOG.md](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/web-sdk/CHANGELOG.md) 已补充说明。

<details><summary>过程记录</summary>

先查看两个目录结构。

---

已有 `packages/agent`。读取需求文档与 agent 源码。

---

需求清晰。接下来理解现有 agent 架构（tools/catalog/runtime）以及 customApi 的暴露方式。

---

看 tools.js 的工具清单与结构。

---

Agent 当前只覆盖标准实体操作。查找灯塔案例与 customApi 的接入方式。

---

案例是 `lighthouse-factory`。解析最新场景文档的实体、语义、customApi 绑定。

---

现在找灯塔案例绑定的 customApi 包和交付端怎么调用。

---

customApi 包应在 sqlite 中。先看 SDK 侧 customApi 的调用方式。

---

`app.customApi` 提供 `list()/call()`。查询 sqlite 看灯塔案例绑定了哪些 customApi。

---

Lighthouse-kit 1.3.0 已绑定。列出全部函数及其参数文档。

---

需了解运行时针对节点（nodeRef）的公开 API。

---

没有公开的节点包围盒 API，查看 ExtensionHost 是否提供。

---

再看覆盖率检查脚本与现有测试的 mock 方式，避免破坏 `typecheck`/`test`。

---

先跑基线测试（后台），同时开始编码。

---

Baseline 运行中。看 labels.js 和 ExtensionHost 的 setNodeColor / OutlineStyle 细节。

---

基线全绿。查 OutlineStyle 定义后开始实现。

---

开始改 catalog.js：并入语义节点设备。

---

host.js 增加 customApi 绑定：

---

现在改 tools.js：节点设备分派 + 案例函数工具 + 路线漫游。

---

添加 `play_tour` 工具定义与执行器，并让 reset_scene 同时复位案例函数效果：

---

现在加入案例函数（customApi）的动态工具生成与执行：

---

确认 customApi 元数据字段名：

---

Now update runtime.js (dynamic tools + system prompt guidance):

---

检查平台网关是否对 tools 有白名单/数量限制：

---

上限 100 个，32+42=74 满足。确认 steps.name 校验：

---

更新 labels.js：

---

本地规划器加入灯塔需求清单的意图规则（无大模型时也可用）：

---

修正视角切换冲突，并更新 summarizeLocally：

---

更新类型声明 index.d.ts：

---

修复类型错误，并从 sdk-exclusions.json 移除现已被使用的 API：

---

No side effects. Retry with absolute paths via node:

---

类型与覆盖率检查通过（执行器使用 SDK API 51→58）。编写灯塔场景的单元测试：

---

测试全部通过。检查各应用如何创建 Agent，确保真实交付端会自动带上 customApi：

---

交付端用 `createSceneAgent({ app })` 即可自动接入 `app.customApi`。再用真实 lighthouse-kit 1.3.0 清单校验生成的工具定义：

---

真实清单生成 73 个工具（上限 100），枚举/参数映射正确。最后补充 CHANGELOG 文档并跑全量 typecheck：

</details>

## 第 2 轮提问（2026-11-06T06:33:06.584Z）

1.现在在dengta交付端的AI助手UI设计简陋，请你重新设计AI助手组件，包括其中的聊天框、对话气泡、过度动画等等所有组件都需要你完美重构一次。
2.让真实交付端用上

### 最终回答

AI 助手组件已重写，新版 Agent 也已在真实交付端跑通：本地打开灯塔工厂页面，输入"聚焦立式加工中心 #1 并爆炸拆解"，Agent 依次聚焦设备、执行爆炸拆解，场景中设备展开并带构件标注。目前只实测了这一条指令，其他快捷指令还没逐条在页面上点过。

## 1. AI 助手组件重写
文件是 [agentChat.vue](E:/All_in_wdp/wdpapi_sdk/dengta-twinProject/src/components/agentChat.vue)。原有的对话、停止、评价反馈、新对话逻辑都保留，界面全部重做：

- **唤起按钮**：渐变光球加旋转光环，边框有流光，状态文字会随"加载中 / 执行中"变化；面板收起时有新回复会出现红点。
- **面板**：深色毛玻璃风格；标题栏显示当前状态（大模型在线 / 本地规则模式 / 正在执行），并有放宽、新对话、收起三个按钮。
- **对话气泡**：
  - 用户消息靠右、蓝紫渐变；助手消息靠左，带光球头像。
  - 回复里的设备编号（如 CNC-01）会高亮显示。
  - 出错的回复用红色样式区分。
- **执行过程**：
  - 等待时显示跳动圆点和"正在理解你的需求 / 正在操作场景"。
  - 执行中实时列出每一步。
  - 完成后折叠成"执行 N 步 · 耗时"，可展开查看；案例专属函数的步骤用紫点标出，失败步骤为红色。
- **消息操作**：显示时间，可复制回复、再问一次；评价改成图标按钮，选"部分满足 / 不符合"时会展开原因表单。
- **快捷指令**：按灯塔需求分 4 组（场景浏览 / 设备监控 / 产线仿真 / 分析测量），共 20 条，可折叠。
- **输入框**：随内容自动增高；Enter 发送，Shift+Enter 换行，↑ 调出上一条；发送按钮在执行时变成停止按钮。
- **快捷键**：Alt+A 打开或收起面板，Esc 收起。
- **动画**：面板弹出 / 收起、消息入场、快捷指令切换、折叠展开、"回到最新"按钮都有过渡；系统开启"减少动态效果"时会自动关闭动画。

## 2. 真实交付端已接入
1. `@twin/web-sdk` 升级到 0.5.3，已构建并发布到本机 Verdaccio（`localhost:4873`），版本说明写进了 CHANGELOG。
2. dengta 交付端已执行 `npm install @twin/web-sdk@0.5.3`，`package.json` 和 lock 文件都已更新；生产构建 `npm run build` 通过。
3. 组件创建 Agent 时把 `customApi` 改为按需读取，案例换版本后会自动用上新的案例函数。

旧版组件备份在会话目录：`files/agentChat.vue.bak`。测试用的开发服务器已经停掉。

其他机器的 `.npmrc` 指向 `10.67.8.183:4873`，我只确认了本机 4873 能发布。如果这个地址就是本机，在其他机器上拉取依赖即可用上 0.5.3。

<details><summary>过程记录</summary>

先定位 dengta 交付端工程及其中的 AI 助手组件。

---

组件找到。看 SDK 在交付端的安装来源与版本：

---

SDK 来自本机 Verdaccio（4873 在运行）。先重写 UI 组件，再发布 SDK 0.5.3 并在交付端升级。看一下页面布局与全局样式约定：

---

开始重写组件（保持原业务逻辑与 SDK 接口，重做全部视觉与交互）：

---

组件已重写。确认交付端连接的是灯塔案例交付码：

---

交付码正是灯塔案例。发布 SDK 0.5.3：升版本、构建、发布到 Verdaccio。

---

PowerShell 写入了 BOM，用 node 修正后重建：

---

已发布 `@twin/web-sdk@0.5.3`。在交付端升级并构建验证：

---

构建通过。启动交付端开发服务做真实页面验证：

---

面板渲染正常。发一条指令实测真实场景：

---

Agent 已在真实场景依次调用 `聚焦设备 CNC-01` → `爆炸拆解 CNC-01`。等待完成看效果：

---

真实交付端端到端跑通：大模型调用了案例函数，加工中心 #1 已在场景中爆炸拆解并带构件标注，回复气泡、步骤时间线和评价按钮都正常显示。

</details>

## 第 3 轮提问（2026-11-06T06:53:36.086Z）

为什么不能生成POI点沿刚刚AI生成的路径移动？

### 最终回答

原来不能做到，是因为 Agent 的"沿路径运动"工具只接受模型级设备，Agent 生成的 POI 不能作为运动对象；AGV 是厂房模型内部的节点，也被直接拒绝。底层 SDK 本身支持让 POI 沿路径移动，只是 Agent 这一层没打通。

现在已经能用了，我在真实交付端验证过：
- **巡检车辆 POI**：输入"按上料机器人、立式加工中心 #1、激光焊接工作站、自动包装机的顺序画一条巡检路线，然后生成一个巡检车辆 POI 沿这条路径移动"，Agent 画出约 39 米的路线，生成"巡检车辆"POI，每圈约 19.5 秒循环移动。
- **AGV 绕行**：输入"再让 AGV #1 绕立式加工中心 #2 巡航一圈"，生成一个名为"潜伏式 AGV #1"的 POI，绕设备循环巡航。

**改了什么**（`packages/agent/src/tools.js`）
- **生成标记点并移动**：大模型可以新建一个 POI（比如"巡检车辆""巡检点"），让它沿已画好的路径、绕行路线或指定坐标移动。
- **继续操作同一个标记点**：调用后会返回这个标记点的编号，后续对话可以再引用它。
- **节点设备用同名 POI 代替**：AGV 这类模型内部设备本身仍然不能移动。现在不再报错，而是自动生成一个同名 POI 代它沿路线移动，回复里会说明这一点。
- **清除时先停运动**：清除 POI 标注时会先停止标记点的运动。
- **提示词和无大模型模式**：系统提示已说明这些用法；无大模型时，说"标记点/巡检车辆沿路径移动"会自动使用最近画的那条路径。

测试已补充并通过。SDK 发布为 0.5.4，dengta 交付端已升级到这个版本。

进行中的步骤文字有一次截图显示得异常偏大，之后在执行中和结束后再截图都正常，我没能复现，所以没有处理。你那边如果也看到，告诉我再查。

<details><summary>过程记录</summary>

原因：`move_along_path` 只能移动"模型级设备"，而 POI 是 Agent 生成的覆盖物、AGV 是模型内部节点，所以都被拒绝。SDK 的 `motion.moveAlongPath` 本身支持覆盖物，我来补上"标记点沿路径移动"能力。先看现有实现：

---

确认 `offset` 是 PathMotion 的合法字段，并处理清除标注时同步停掉标记点运动：

---

同步更新系统提示、对话记忆字段，以及本地规则对该句式的支持：

---

添加测试覆盖这两种情况：

---

通过。发布 0.5.4 并更新交付端：

---

Quoting 出错（版本未升，发布因版本重复失败）。改用脚本文件：

---

在真实交付端验证：

---

巡检车辆 POI 已生成并沿路线循环移动。不过面板里执行中的步骤文字显示异常偏大，需要检查：

---

最终状态显示正常。再触发一次，在执行过程中截图确认之前的大字是否只是瞬时现象：

</details>

## 第 4 轮提问（2026-11-06T10:17:47.785Z）

上下料机器人机械臂在上下料的时候，直接与立式加工中心严重穿模穿帮，请你解决。

### 最终回答

机械臂穿模已修复，并在真实交付端连续截图确认：

- `rb-1.png`：机械臂从左侧打开的门洞伸进 1 号加工中心；
- `rb-3.png`：转到 2 号加工中心，同样从开门处进入；
- `rb-5.png`：回到输送线取料，与机床没有接触。

截图在会话目录 `files/rb-0.png` ~ `rb-5.png`。

**原因**（问题在机械臂动作逻辑，模型本身没问题）
- **夹具藏在固定面板后面**：加工中心前脸右侧是固定防护罩，防护门打开后真正的开口只有左侧约 0.75 m 宽。但工件夹具在机床中线上，正好被固定罩挡住，机械臂只能"穿墙"伸进去。
- **转运时手臂斜扫机床**：原来的动作只给起点和终点的关节角度，中间按角度平均过渡。从输送线回转约 180° 到机床时，大臂和小臂会斜着扫过前防护罩、主轴箱和主轴。

**修复**（只改了灯塔案例的 customApi 包 lighthouse-kit，没有改模型）
1. **工作台先移到门洞前**：像真实立式加工中心一样，上下料时工作台沿 X 方向移到门洞正后方，加工时再移回主轴下面。工件跟着工作台一起移动。
2. **门口先转身，再直线进出**：机械臂先在门外完成大角度回转，等门打开后，沿直线穿过门洞，再垂直下探、夹取或放下，然后原路退出。
3. **门开得更大**：防护门开启行程从 1.25 m 加到 1.55 m，让出整个门洞。
4. **地轨行程延伸 0.6 m**：让机械臂能对正 1 号机的门洞，延伸后正好落在地轨端头内。
5. **停产时复位**：停止生产会把工作台和防护门恢复原位。

**怎么验证的**
- 写了一个临时仿真脚本，按建模尺寸复刻机械臂关节和机床各块防护罩，用真实的动作代码逐帧检测大臂、小臂、手腕、夹爪有没有碰到罩体。
- 旧逻辑：两台机床的上下料共检出 6272 个穿模采样点，涉及前防护罩、主轴箱、主轴、侧罩。
- 新逻辑：与所有罩体零接触。唯一的接触是夹取瞬间手指贴着台面，属于正常夹持。

**部署情况**
- 我注意到另一个会话正在并行构建和发布灯塔案例（`.test-data/lh-check4.mjs` 在跑）。
- 平台当前**已发布**的版本 r-6fec8367 用的 lighthouse-kit 1.5.0 包，与我构建的代码逐字节相同，也就是已经包含这次修复，交付端刷新页面即可生效。
- 因此我没有再重复发布，版本号保持 1.5.0，与线上一致。你可以跟那个会话的负责人同步一下，避免互相覆盖。

修改的文件：
- [robots.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/lighthouse-scene/kit/src/lib/robots.js)
- [production.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/lighthouse-scene/kit/src/lib/production.js)

<details><summary>过程记录</summary>

机械臂动画在 lighthouse-kit 的生产仿真里。先找该包源码：

---

机械臂的 IK 规划是关节空间直线插值，在传送带和加工中心工位之间转运时会直接扫过机床外壳。查看工位、轨道和机床几何：

---

实现。先改 robots.js：支持"门外预备位 → 笛卡尔直线穿门"的进出路径：

---

Now production.js：工作台 X 向移到上下料位、门洞路径点、加大门行程、地轨延伸到门洞对位：

---

调整工作台行程速度，并在停止生产时复位工作台：

---

用数值仿真验证碰撞，而不是靠肉眼：复刻机器人关节层级与机床防护罩包围盒，逐帧采样手臂/夹爪/工件点做穿模检测。先看 core.js 如何取节点：

---

编写碰撞仿真脚本（临时文件，复刻建模尺寸，用真实的 robots.js 逐帧驱动）：

---

本地 kit 已是 1.5.0（比之前查到的 1.3.0 新）。查看平台当前绑定版本以及此前的发布方式：

---

沿用既有发布流程，但只替换 customApi 包（不动模型资产）。升版本 1.5.1 → 构建 → 打包：

---

构建产物哈希与平台上已部署的 1.5.0 相同，需要确认新代码是否真的打进去了：

---

Now visually verify in the real delivery page:

---

生产已启动。切到加工单元视角，连续截图观察上下料过程：

</details>

## 第 5 轮提问（2026-11-06T10:48:23.380Z）

产品全流程过程中，阶段工艺的进度百分比，可以做成进度环，代替数字

### 最终回答

已验证：工序进行中，面板显示动作名加进度环（aria 标签依次为 24%、31%、41%、58%），文字里不再有数字；非加工阶段（输送、AGV）自动隐藏进度环。

产品全流程跟随里的阶段工艺进度，已经从百分比数字改成进度环，场景标签和页面右侧面板两处都改了，并已发布到交付端。

**1. 场景里跟着产品走的标签**
- 标签右侧新增一个环形进度：灰色底环，彩色进度弧（从标签主题色渐变到白色），弧的前端有一个光点，中心有一个色点。
- 工序完成时，环变成绿色并显示对勾。
- 原来进度每变 1% 都要重新生成整个标签；现在同一工序内只重绘这张标签的图片，每 0.5% 才刷新一次。
- 只有加工、焊接、探伤、包装这类有进度的工序才显示环；输送、机器人搬运、AGV 转运时不显示。

**2. 交付端右侧面板"当前动作"**
- 原来的"动作名 + 百分比数字 + 细进度条"，改成"动作名 + 进度环"。
- 进度环是蓝到黄的渐变，变化时有过渡动画，中心色点会呼吸闪烁，完成时变绿并显示对勾。
- 读屏软件仍能读到"工序进度 xx%"。

**发布和验证**
- lighthouse-kit 升到 1.5.1 并已发布，发布记录号是 r-e9a71fcd。如需回滚，目标是 r-a022ad38。
- 我新写了一个只替换案例函数包的发布脚本 `.tooling/update-lighthouse-kit.mjs`。发布前它会先检查草稿里有没有别人未发布的改动，有就自动停止，避免把别人的改动一起发出去。
- 在真实交付端跟随产品，面板依次显示粗加工 24%、31%，焊接 41%，包装 58% 的进度环，文字中不再有百分比数字；到输送、AGV 阶段，环自动消失。
- 场景里的 3D 标签我没能截图确认：截图截不到三维画面，浏览器窗口也太窄看不清。这部分只做了代码层面的检查，建议你在页面上实际看一眼。

修改的文件：
- [core.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/lighthouse-scene/kit/src/lib/core.js)：标签增加进度环
- [production.js](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/lighthouse-scene/kit/src/lib/production.js)：产品跟随标签改用进度环
- [index.vue](E:/All_in_wdp/wdpapi_sdk/dengta-twinProject/src/views/page_2/page_2_2/index.vue)：右侧面板"当前动作"改为进度环

<details><summary>过程记录</summary>

先定位产品跟随时显示百分比的位置：

---

Now use the ring in the product-follow label (key excludes the percentage, so the sprite is reused and only the ring updates):

---

检查交付端页面是否也有阶段进度百分比显示：

---

The product-follow panel in the page also shows the % number plus a bar. Let me view it:

---

页面右侧"当前动作"同样用数字 + 进度条，一并改成进度环。查看相关样式：

---

移除我误加的冗余样式块：

---

构建 kit，并检查交付端组件能编译：

---

没有其他会话在运行。代码已变化，升到 1.5.1，并写一个只替换 customApi 包的发布脚本（发布前先确认草稿里没有别人未发布的改动）：

---

草稿无未发布改动。但包清单显示 1.5.0，而我刚构建的是 1.5.1；另外已发布版本又变成了新的 r-a022ad38。检查是否有其他进程刚刚重新构建过：

---

那次 dry-run 是和构建并行跑的，读到的是旧清单，现在已经是 1.5.1。重新检查后发布：

---

发布成功。在真实交付端验证（刷新加载新版本，启动产品跟随，等到加工工序时截图）：

---

Full screenshot is too small; crop the 3D label and the panel:

---

浏览器视口只有 419×920，截图看不清。把视口调到 1920×1080，等下一道加工工序再截图：

---

Follow finished; restart it at the larger viewport and capture during machining:

---

图片查看器缓存了同名文件，改用新文件名重新截取：

---

截图文件写在浏览器宿主那边，本机读不到。改用页面截图工具直接截取元素：

---

截图工具会把整页压缩得太小。改为在页面内截取局部、以 base64 返回，再写到本地查看：

---

截图通道受浏览器缩放影响，看不清细节（WebGL 画面也截不到）。改为直接在页面中检查进度环的实际渲染状态：

</details>

## 本会话修改/创建的文件

- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\catalog.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\host.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\index.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\tools.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\runtime.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\labels.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\localPlanner.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\agent\src\index.d.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\tests\agent-dengta.test.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\web-sdk\CHANGELOG.md`
- `E:\All_in_wdp\wdpapi_sdk\dengta-twinProject\src\components\agentChat.vue`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\lighthouse-scene\kit\src\lib\robots.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\lighthouse-scene\kit\src\lib\production.js`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\lighthouse-scene\collide-check.tmp.mjs`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\lighthouse-scene\kit\src\lib\core.js`
- `E:\All_in_wdp\wdpapi_sdk\dengta-twinProject\src\views\page_2\page_2_2\index.vue`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\.tooling\update-lighthouse-kit.mjs`

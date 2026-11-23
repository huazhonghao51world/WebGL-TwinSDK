# VTK文件封装公共接口调研

- Copilot 会话 ID：`d0663ff6-800f-4f73-b2ab-77b7d6ce3e1b`
- 开始时间：2026-11-05T02:24:28.825Z
- 工作目录：E:\All_in_wdp

## 第 1 轮提问（2026-11-05T02:26:54.463Z）

调研一下现在webGL项目threejs-twin-p0 TwinSDK能否实现封装 vtk文件为一个公共接口，目前我对此完全不清楚，接口设计也不明白，你先看看这个测试文件，说说你的想法 E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材\test

### 最终回答

## 结论：能做，而且很适合做成一个新的“场数据（仿真结果）实体”

### 1. 这个 test.vtk 是什么

| 项目 | 内容 |
|---|---|
| 格式 | VTK Legacy **5.1**，**二进制**（大端），`UNSTRUCTURED_GRID` |
| 网格 | 2113 个节点，9277 个单元，全部是 **类型 10 = 四节点四面体（Tet4）** |
| 节点结果 | `mises`（Mises 等效应力）、主应力 max/mid/min、应力分量 S11–S23、位移 U1/U2/U3/U_magnitude，共 14 个标量 |
| 坐标范围 | 约 2776 × 3548 × 568，单位不明（像 mm），**Z 轴向上** |
| 异常点 | mises 取值只有 **4e-20 ~ 6e-19**，基本是 0。可能是单位换算有问题，也可能是导出时的载荷工况不对，需要问一下素材提供方 |

这是一份典型的 **Abaqus 有限元应力分析结果**。数据量很小，Web 端渲染完全没压力。

### 2. 和 TwinSDK 现状的契合度

运行时的实体系统已经有成熟的扩展点：
- 实体类型用 zod 定义在 [schema.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/schema.ts)。
- 统一走 [manager.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/manager.ts) 的 `add/create/update/listen` 流程。
- 覆盖物渲染器在 [coverings.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/coverings.ts)，其中已有一个 `HeatMapRenderer`（按数值上色）可以参考。

所以不需要另起一套 API。**新增一种实体类型，比如 `FieldMesh` / `SimResult`** 就能接进来，事件、显隐、高亮、拾取等现有能力都能直接复用。

### 3. 技术路线建议

**解析放在服务端资产导入链路，不在浏览器里直接读 .vtk**
- 现有工程已经有“上传 → 导入/校验 → 版本化”的 Worker。可以在这里把 VTK 转成：
  - 表面几何：四面体只需要提取外表面三角形。共享一次的面就是外表面，几十行代码就能算出来。
  - 每个场一份 `Float32Array` 二进制数据，加上一份元数据 JSON（场名、最小/最大值、单位、单元类型）。
- 不建议直接引入 vtk.js：
  - 体积大，而且和 Three.js 是两套渲染体系。
  - 它的 Legacy 读取器对 5.1 版本的 `OFFSETS/CONNECTIVITY` 二进制格式支持不可靠。
  - 自己写一个只覆盖 Legacy ASCII/Binary + `UNSTRUCTURED_GRID` + `POINT_DATA` 的解析器，大约 300 行，可控性更高。
- 浏览器端只需要：BufferGeometry + 一个自定义 shader（标量 → 色带纹理采样），切换场时只换 attribute，不用重新加载模型。

### 4. 接口草案（风格对齐现有实体 API）

```ts
// 创建
const [sim] = await twin.entity.add([{
  type: 'FieldMesh',
  assetRef: 'asset://sim/test-vtk@v1',   // 导入后生成的资产
  location: [x, y, z], rotator: {...}, scale3d: [0.001,0.001,0.001], // mm→m
  upAxis: 'Z',                            // 自动转 Three 的 Y-up
  style: {
    field: 'mises',                       // 当前着色字段
    colorMap: 'jet' | 'viridis' | 'rainbow' | customStops,
    range: 'auto' | [min, max],           // 解决本例的极小值问题
    showEdges: false, opacity: 1,
    deformScale: 0                        // >0 时按 U1/U2/U3 显示变形
  }
}]);

// 运行时
sim.update({ style: { field: 'U_magnitude', range: 'auto' } });
await sim.getFields();          // [{name, min, max, unit}]
sim.on('click', e => e.value);  // 拾取点的插值结果，用来弹窗或 POI 联动
twin.ui.legend(sim)             // 色标图例（可选）
```

后续可扩展的能力，按优先级排：剖切面（clip plane）、等值面、阈值过滤、多帧（时间步）动画、VTU/VTP 格式。

### 5. 建议的 P0 范围

1. 导入链路：支持 Legacy VTK（ASCII 和 Binary 都要），单元类型支持 Tet4、Hex8、三角形/四边形，转成表面几何 + 场数据。
2. `FieldMesh` 实体：场切换、色带、自动/手动量程、图例、点击取值。
3. 用这份 test.vtk 做 E2E 用例，同时在 API 联调台加一个示例。

### 需要你确认的问题

1. 这类仿真文件是业务方**预先上传**，还是需要**运行时由业务接口动态推送**？这决定解析放在服务端还是前端。
2. 坐标单位和放置方式：是叠加到某个设备模型上（需要配准），还是单独展示？
3. 只做静态结果，还是要做多时间步动画、剖切这类分析功能？
4. mises 量级异常（约 1e-19）需要跟素材方核实。

确认后我可以先做一个最小原型：解析器 + `FieldMesh` 渲染，在 debug 页面里验证这份文件。

<details><summary>过程记录</summary>

The file is test.vtk. Let me inspect its header/structure and find the TwinSDK.

---

Binary legacy VTK 5.1 unstructured grid with stress (mises) results. Let me parse details and look at the SDK.

---

Now checking how entities/coverings are registered in the runtime, to see where a VTK entity would plug in.

</details>

## 第 2 轮提问（2026-11-05T02:35:39.810Z）

1. 这类仿真文件是业务方通过接口参数传入两种地址：http(s)://  或者 本地机器绝对路径（渲染机所在机器 file://E:），后续可以考虑对象存储。
2. 坐标单位和放置方式：参数控制几种形式，都可以，越全面越好
3. 我没能理解这个问题，请你再具体问我
4. demo数据无需关心。

### 最终回答

需求明确了，下面是针对你的选择整理的接口设计。目前只是方案，还没有写代码。

## 范围
- **要做**：着色显示、切换物理量、点击取值、多时间步动画。
- **暂不做**：剖切、阈值过滤、变形显示、等值面。这几项后续可以作为 `style` 字段扩展，不影响现有接口。
- **数据来源**：`http(s)://` 由浏览器直接下载。`file://` 由 P0 API 服务按目录白名单代为读取。以后接对象存储，只需要再加一种地址处理方式。
- **单位和放置**：全部做成参数，见下面的接口。

## 加载流程
```
业务传 url ──► 地址解析层 ──► 下载（流式，带进度）──► Web Worker 解析
   http(s)://  → 浏览器直接下载（要求对方开放跨域 CORS）
   file://E:\  → GET /api/vtk/fetch?path=...（服务端检查白名单，防止 ../ 路径穿越）
   (以后) s3://、oss:// → 服务端签名后中转
Worker：解析 VTK → 提取外表面 → 生成几何数据和各物理量数组 → 零拷贝传回主线程
主线程：Three.js 渲染，用自定义着色器按数值上色
```
真实文件大小还不清楚，所以默认按“可能很大”设计：
- 解析放在 Worker 里，不卡界面。
- 同一个 url 只解析一次，结果缓存在内存，并按 LRU 淘汰。
- 动画帧预加载 N 帧。如果每一帧的网格都相同，只传数值数组，几何体共用一份。

## 接口草案
```ts
const [sim] = await twin.entity.add([{
  type: 'FieldMesh',
  source: {
    url: 'https://x/result.vtk' | 'file://E:/sim/result.vtk',
    // 时间步：二选一
    frames?: string[] | { pattern: 'file://E:/sim/step_{i}.vtk', start: 0, end: 100, step: 1 },
    times?: number[],                 // 每帧对应的物理时间，可选
    headers?: Record<string,string>,  // http 鉴权用
  },
  transform: {
    unit: 'mm' | 'cm' | 'm' | 'inch' | number,  // 换算成米
    upAxis: 'Z' | 'Y',
    anchor: 'origin' | 'center' | 'bottomCenter', // 模型的哪个点对齐到 location
    location: [x, y, z], rotator: { pitch, yaw, roll },
    scale?: number,
    fitTo?: { eid: string, mode: 'contain' | 'match' } // 自动贴合到某个已有设备模型
  },
  style: {
    field: 'mises',
    component?: 'magnitude' | 0 | 1 | 2,   // 向量场取模长还是某个分量
    colorMap: 'jet' | 'viridis' | 'rainbow' | 'coolwarm' | Array<[number, string]>,
    range: 'auto' | 'global' | [min, max], // global：所有帧统一量程，避免动画时颜色跳变
    opacity: 1, showEdges: false,
    legend?: { visible: true, position: 'right', title?: string, unit?: string }
  }
}]);

// 查询
sim.getFields()        // [{ name, kind: 'scalar'|'vector', min, max, location: 'point'|'cell' }]
sim.getInfo()          // 节点数、单元数、包围盒、帧数
// 交互
sim.on('click', e => e.values)   // { mises: 1.2e6, U_magnitude: 0.3, ... }，按点击位置插值
sim.update({ style: { field: 'U_magnitude' } })
// 动画
sim.player.play({ fps: 10, loop: true }); sim.player.pause(); sim.player.seek(frameIndex)
sim.on('frame', e => e.index)
// 事件
sim.on('progress' | 'loaded' | 'error', ...)
```

## 第一版的格式支持
- Legacy `.vtk`：ASCII 和 Binary，`UNSTRUCTURED_GRID` 和 `POLYDATA`。
- 单元类型：四面体、六面体、楔形、三角形、四边形。
- 结果数据：`POINT_DATA`、`CELL_DATA`、`FIELD`。
- `.vtu`（XML 格式，可能带压缩）放到第二版。

## 工作量（粗估）
| 模块 | 时间 |
|---|---|
| 解析器 + 外表面提取 | 2–3 天 |
| `FieldMesh` 实体 + 着色器 + 色标图例 + 点击取值 | 2–3 天 |
| 服务端白名单代读接口 | 0.5 天 |
| 动画播放器 + 预加载 | 2 天 |
| 测试（含 test.vtk）+ 联调台示例 | 1–2 天 |

建议先做一个最小原型：解析器 + 静态显示 + 切换物理量，用 test.vtk 在 debug 页面里验证效果，验证通过后再补动画。要我现在开始吗？

## 第 3 轮提问（2026-11-05T02:52:48.854Z）

体系不叫 sim ，改为 vtk可以吗？
项目经理发了一套数据给我， 完全看不懂，E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材\01点云流场动态效果\數據文件\geometry_nointake_case\geometry_nointake_case 。 看看 这是什么

### 最终回答

命名改成 `vtk` 没问题：实体类型叫 `Vtk`，代码里的实例变量叫 `vtk`。不过这批数据**不是 VTK 格式**，下面细说。

## 这是什么数据

这是 **OpenFOAM 2412 算出来的喷管/进气道 CFD 流场结果**（RANS 稳态，k-ω 湍流模型），用 `foamToEnsight` 导出成了 **EnSight Gold（二进制）** 格式。

**目录结构**
- 7 个工况：`nozzle_ma2p4` 到 `nozzle_ma3`，对应来流马赫数 2.4、2.5 … 3.0。
- 目录里的 `*_new.tar.gz`（每个约 500 MB）应该是同一份数据的压缩包。只有 ma2p4 和 ma3 是已经解压好的。
- 总共约 5 GB。

**每个工况的内容（以 ma3 为例）**

| 文件 | 内容 |
|---|---|
| `*.case` | 索引文件，说明几何文件和变量文件在哪 |
| `data/constant/geometry`（约 408 MB） | 网格 |
| `data/00100000/*`（每个约 36 MB，U 约 107 MB） | 计算结果，**只有 1 个时间步**（第 100000 迭代步，即收敛后的稳态结果），不是动画序列 |

**网格包含 7 个部件**

| 部件 | 规模 | 说明 |
|---|---|---|
| internalMesh | **约 924 万节点、约 877 万单元**（六面体 + 多面体） | 整个流体域 |
| symmtry | — | 对称面（只算了半个模型） |
| cabin_inlet / outlet / tube01 / tube02 / box | — | 舱体的进口、出口、管道、箱体壁面 |

**物理量**：都是单元值（cell data），包括：
- Mach（马赫数）、U（速度向量）、Umag（速度大小）
- p（压力）、T（温度）、rho（密度）
- k、omega、nut、alphat（湍流相关量）

## 对方案的影响

1. **格式不同**：这是 EnSight，不是 VTK，需要单独写一个 EnSight Gold 解析器。实测结构很规整，我已经能逐部件读出来，开发难度不大。也就是说，接口要做成“多格式”：`Vtk` 实体按扩展名或 `format` 参数选择对应的读取器。
2. **数据量大了几个数量级**：单个工况约 900 万单元，浏览器不能直接加载原始数据，**必须在服务端预处理**：
   - 只提取壁面和对称面，用来做表面着色（几十万面，Web 可以承受）。
   - 体数据降采样成点云或体素，比如 50 万到 200 万个点。
   - 输出 Web 友好的二进制分块，并做缓存。
3. **“点云流场动态效果”的含义**：结合目录名和 `0520中热院效果录屏/*.mp4`，“动态”多半不是指多个时间步（数据里只有 1 帧），而是：
   - 在稳态速度场 U 里撒粒子，让粒子沿流线运动（粒子流）。
   - 或者用点云按 Mach、温度着色，再配合流动动画。
   - 也可能是在 7 个马赫数工况之间切换或插值过渡。

   这需要看录屏和 `显示效果.pptx` 才能确认。

## 建议下一步
1. 我先看一下两个 mp4 和 pptx，搞清楚项目经理要的到底是哪种效果。
2. 接口改成 `twin.entity.add([{ type: 'Vtk', source: { url, format: 'vtk' | 'ensight' | 'auto' }, display: 'surface' | 'points' | 'particles', ... }])`，再加一个服务端预处理接口，用来缓存大文件的处理结果。

要我继续分析录屏和 PPT 吗？

<details><summary>过程记录</summary>

Naming is fine. Let me inspect the data.

</details>

## 第 4 轮提问（2026-11-05T02:55:21.375Z）

所以是不建议 EnSight 做成VTK体系接口？

### 最终回答

可以做进 `Vtk` 体系，而且我建议这么做。上一条我想说的是“文件格式不同，底层要多写一个读取器”，不是“要单独搞一套接口”。

## 为什么能统一

**VTK 本身就是一种数据模型**，不只是一个文件后缀。ParaView 打开 EnSight 文件时，内部也是先转成 VTK 的数据结构（UnstructuredGrid + PointData/CellData），再用同一套方式显示。

两份数据的内容结构其实一样：

| 内容 | test.vtk | EnSight（OpenFOAM 导出） |
|---|---|---|
| 网格 | 点 + 四面体单元 | 点 + 六面体/多面体单元，分多个部件 |
| 结果 | 节点上的 mises、U 等 | 单元上的 Mach、p、T、U 等 |
| 时间步 | 无 | 由 `.case` 文件描述 |

所以可以分层：

```
统一接口：type: 'Vtk'  （着色、切换物理量、点击取值、动画、点云/粒子……）
       │
统一内部数据模型（按 VTK 数据模型：parts / points / cells / pointData / cellData / times）
       │
读取器插件： .vtk(legacy) │ .vtu │ .case(EnSight) │ 以后再加 .cgns / .plt …
```

业务方调用时只是 `url` 不同：

```ts
twin.entity.add([{ type: 'Vtk', source: { url: 'file://E:/x/test.vtk' } }])
twin.entity.add([{ type: 'Vtk', source: { url: 'file://E:/x/nozzle_ma3_test.case', format: 'auto' } }])
```

## 真正要区别对待的是数据量，不是格式

- **小文件**（例如 test.vtk，几 MB）：浏览器里的 Worker 直接解析就够了。
- **大文件**（例如这批 EnSight，单个工况约 900 万单元）：要在渲染机上的服务端先预处理成轻量数据（表面、降采样点云），再交给前端。

这个区别对业务方不可见，接口还是同一个。SDK 内部按文件大小或配置自动选择处理方式；最多再加一个可选参数 `source.preprocess: 'auto' | 'client' | 'server'`。

结论是：EnSight 归入 `Vtk` 体系，对外一个接口，对内多个读取器，再加一层按数据量分流的处理。

## 第 5 轮提问（2026-11-05T02:57:11.983Z）

可以，但是我对于项目经理给的这些数据的文件目录结构是不是复杂了？有标准化建议吗

### 最终回答

这套目录本身是 OpenFOAM `foamToEnsight` 导出的**标准结构**，算不上乱。让人看不懂主要有三个原因：

1. 文件夹套了好几层：`geometry_nointake_case\geometry_nointake_case\nozzle_ma3\Ensight.rans_all\data\00100000\`。
2. 同一份数据同时存在压缩包（`*_new.tar.gz`）和解压后的目录，而且 7 个工况里只有 2 个解压了。
3. 没有任何说明文件：单位、坐标系、工况参数、该看哪个文件，都只能靠猜。

## 建议：EnSight 内部结构不动，外面包一层约定

EnSight 的 `.case` 文件、`data/`、`constant/`、`00100000/` 这些都是工具链（OpenFOAM、ParaView、我们的读取器）依赖的结构。手工改动反而容易出错，所以**只规范它外面的那一层**：

```
<project>/                         例：nozzle_intake/
├─ dataset.json                    必须有：数据集说明（见下）
├─ cases/
│  ├─ ma2p4/                       一个工况一个目录，目录名就是工况 ID
│  │  ├─ result.case               统一入口文件名（.case / .vtk / .vtu）
│  │  └─ data/...                  导出工具生成的原样内容，不动
│  ├─ ma2p5/
│  └─ ...
├─ archive/                        可选：原始压缩包，和解压后的数据分开放
└─ preview/                        可选：截图、录屏、PPT
```

`dataset.json` 示例：

```json
{
  "name": "喷管无进气道算例",
  "solver": "OpenFOAM 2412 / RANS k-omega SST",
  "unit": "m",
  "upAxis": "Z",
  "symmetry": { "plane": "Y=0", "mirror": true },
  "defaultField": "Mach",
  "cases": [
    { "id": "ma2p4", "entry": "cases/ma2p4/result.case", "params": { "Mach": 2.4 } },
    { "id": "ma3",   "entry": "cases/ma3/result.case",   "params": { "Mach": 3.0 } }
  ],
  "fields": { "p": { "unit": "Pa" }, "T": { "unit": "K" }, "U": { "unit": "m/s" } }
}
```

## 这样做对接口的好处

业务方可以只传一个**数据集地址**，SDK 读取 `dataset.json` 后就知道单位、坐标轴、有哪些工况、默认显示哪个物理量。工况切换也变成一个标准能力：

```ts
const [vtk] = await twin.entity.add([{ type: 'Vtk', source: { url: 'file://E:/data/nozzle_intake/dataset.json' } }]);
vtk.update({ case: 'ma2p8', style: { field: 'Mach' } });
```

同时**兼容不规范的数据**：直接传单个 `.vtk` 或 `.case` 文件也能用，单位、坐标轴之类的信息改由接口参数补充。

## 给项目经理或数据方的要求（可以直接转发）

1. 每个工况一个目录，去掉重复嵌套的目录层级。
2. 压缩包和解压后的数据分开放；交付时只给其中一种，最好是解压后的。
3. 必须附带 `dataset.json`，至少写清楚单位、向上的坐标轴、工况参数、各物理量的单位。
4. 如果算的是对称的半模型，要说明对称面的位置，前端可以据此镜像出完整模型。

需要的话，我可以把这套约定写成一份正式的《仿真数据交付规范》文档，并按规范把现在这批数据整理成一个示例目录。

## 第 6 轮提问（2026-11-05T02:59:45.681Z）

可以。执行！

### 最终回答

我写好了一份《仿真数据交付规范》，并按规范整理了两个示例数据集。我用脚本做了自查：两个数据集的 JSON 都能正常读取，每个工况的入口文件都存在，默认物理量在数据里也都能找到。

**1. 规范文档：[仿真数据交付规范.md](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/docs/仿真数据交付规范.md)**

内容包括：支持哪些格式、目录结构怎么放、`dataset.json` 各字段的含义、交付前的自查清单，以及 SDK 怎么加载。第 4 节的自查清单可以直接转发给项目经理或数据方。

**2. 示例数据集：[标准化示例/](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例)**

| 示例 | 内容 |
|---|---|
| [nozzle_nointake](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/nozzle_nointake) | 项目经理那批喷管流场数据，配了 [dataset.json](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/nozzle_nointake/dataset.json)，写明了 7 个部件和 10 个物理量的中文名、单位，以及对称面 |
| [bracket_stress](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/bracket_stress) | test.vtk 结构应力数据，配了 [dataset.json](E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/bracket_stress/dataset.json) |

**几点说明：**
- 喷管示例里的 `cases/ma2p4`、`cases/ma3` 和 `preview/` 是 Windows 目录联接（junction），直接指向原始数据。项目经理的 5 GB 数据没有复制，也没有改动。删除示例目录前请先删除这几个联接（不要用资源管理器递归删除），以免误删原始数据。test.vtk 文件小，是直接复制过去的。
- ma2p5 到 ma2p9 这 5 个工况目前只有压缩包，所以示例里只放了已解压的 ma2p4 和 ma3。解压后在 `cases/` 下照同样方式补上，再在 `dataset.json` 里加一行即可。
- 喷管数据的长度单位是根据网格尺寸推断的：流体域约 50 m 长，Y 方向范围是 0 到 3.5。所以判断单位是米，Y=0 是对称面（只算了半个模型）。哪个轴朝上我暂定为 Z。这些都需要跟数据方确认。
- test.vtk 的单位（mm/MPa）也是推断值，同样需要确认。

下一步可以开始做原型：先写 VTK 和 EnSight 的解析器，再实现 `Vtk` 实体的静态显示，用 bracket_stress 跑通效果。

<details><summary>过程记录</summary>

I'll write the spec doc and build a standardized example. To avoid moving/copying 5 GB of the PM's data, the example will use directory junctions pointing at the original data. First, grabbing bbox/units info for dataset.json.

---

Domain is ~50 m long, Y ∈ [0, 3.5] → units look like meters and Y=0 is a symmetry plane (half model). Now writing the spec.

---

Now building the example datasets (junctions, no copying of the large data).

---

Verifying against the self-check list (JSON valid, entries exist, defaultField present in data).

</details>

## 第 7 轮提问（2026-11-05T03:51:09.368Z）

可以。执行下一步

### 最终回答

I built the `Vtk` entity in TwinSDK, and it works end to end. Both test files load and render: `test.vtk`, and the project manager's real OpenFOAM nozzle data (loaded through `dataset.json` and a `file://` path). Type-checking passes, all 60 unit tests pass, and the new browser tests plus the existing debug-console and entity browser suites (14 tests) all pass. The existing suites run every catalog example, so this also showed the new type didn't break anything.

**How it's called**
```ts
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: 'file://E:/.../dataset.json' },        // or http(s)://, or a single .vtk / .case file
  placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' },
  vtkStyle: { field: 'mises', colorMap: 'jet', range: 'auto' },
}));
vtk.setField('U_magnitude'); vtk.setCase('ma2p8');
vtk.onClick(e => vtk.sample(e.position));   // click to read values
vtk.play({ fps: 5 }); vtk.pause(); vtk.seek(3);
```
It also supports the usual entity operations (location / rotator / scale3d, show/hide, delete, click events), plus a colour legend, mirroring of half models, and a `range: 'global'` option that uses one colour scale across all time steps.

**What I changed**
- **Data reading and rendering:** a new folder [vtk/](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/vtk) under the runtime package.
  - Reads VTK files (ASCII and binary, versions 2.0–5.1) and EnSight Gold (binary geometry, element/node variables, time steps).
  - Draws the model's outer surface, coloured by the selected field.
  - For EnSight, only the files for the field currently shown are downloaded.
- **Hooked into the SDK:** added the new type to [schema.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/schema.ts), [entity.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/entity.ts), [manager.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/manager.ts) and the viewer, and exported it from `@twin/sdk`.
- **Reading local files:** new endpoint `GET /api/files?path=` in [files.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/services/platform/src/files.ts).
  - Only serves folders listed in `TWIN_FILE_ROOTS`, and requires a logged-in session.
  - Real paths are checked, so `../` tricks and junctions pointing outside the whitelist are rejected.
  - Supports partial (range) downloads.
- **Debug console:** a new "Vtk 仿真结果" group with 5 runnable examples, plus API docs.
- **Tests:** [vtk.test.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/tests/vtk.test.ts), [vtk.spec.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/tests/e2e/vtk.spec.ts), and a whitelist test added to `platform.test.ts`.
- **Docs:** section 5 of [仿真数据交付规范.md](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/docs/仿真数据交付规范.md) now describes the implemented API.

**Real nozzle data result (Ma 3 case)**
- The 5 wall parts load as about 930,000 triangles, with Chinese field names and units taken from `dataset.json`.
- The half model is mirrored automatically.
- First load takes about 7.4 s (a 400 MB geometry file); switching fields takes about 6.7 s.
- The walls show mostly dark blue, because Mach is close to 0 at the walls (fluid speed is zero at a solid wall), which is physically correct.

**What you need to do to use it on your running dev servers**
- Your servers on ports 5184–5188 are still running the old code. The browser tests ran against a separate copy on 52xx ports, so yours were not touched.
- Restart with the whitelist set:
  `$env:TWIN_FILE_ROOTS='E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材'; npm run dev`
- I had to log in to the debug console with the default `admin` / `admin123` account, so that default is still active. Worth changing it if the API server is reachable from other machines.

**Current limitations (P0)**
- Parsing runs on the browser's main thread, not a Web Worker yet, so the page freezes briefly while loading. It suits models up to about a million cells.
- `.vtu` and the other VTK XML formats, EnSight ASCII files, and structured EnSight parts are not supported yet.
- The "point cloud / flow" effect in the project manager's folder name needs the 9-million-cell interior mesh. That still needs the server-side preprocessing we discussed and has not been built.
- This folder is not a git repository, so the changes are not version-controlled. You do have the earlier backup at `_backup\threejs-twin-p0-20261105`.

Next step: either build the point-cloud / particle flow effect (needs that server-side preprocessing), or move parsing into a Web Worker. Which do you want first?

<details><summary>过程记录</summary>

I'll study how covering renderers are defined and registered, then build the parser + `Vtk` entity.

---

Now the platform service, to add the whitelisted `file://` read endpoint.

---

I have enough context. Writing the parser layer first (`packages/runtime/src/vtk/`).

---

Now the VTK legacy reader (ASCII + binary, all 5 dataset kinds, v4/v5 cell layouts).

---

Fixing two issues I spotted: binary-block entry when already at line start, and a cleaner 2D structured-cell generator.

---

Now the EnSight Gold reader (case file, binary geometry, per-node/per-element variables, time sets, part filtering).

---

Now surface extraction (boundary faces of 3D cells, 2D cells as-is) and per-vertex field sampling.

---

Now the source loader: URL resolution (`http(s)`, `file://` → platform proxy), `dataset.json`, format detection and frame loading.

---

Loading every EnSight variable per frame would pull ~400 MB for the nozzle case; I'll make variables load lazily per requested field.

---

Now the color maps and the Three.js renderer.

---

Now the schema: `Vtk` entity type with `source` / `placement` / `vtkStyle` / `vtkPlayer`.

---

Now the renderer itself.

---

Wiring into the entity system: renderer factory, manager, entity class, exports, viewer options.

---

Type-check passes. Now verifying the parsers against the real files. Checking how existing tests import the runtime:

---

All 12 tests pass, including reading the PM's real OpenFOAM nozzle data (5 wall parts + Mach). Next the platform `/api/files` endpoint. Checking how the apps reach the API (proxy vs. CORS):

---

Same-origin `/api` proxy is used, so the default `fileEndpoint: '/api/files'` works. Writing the whitelisted file service:

---

Adding a platform test for the endpoint (auth, whitelist, traversal, junction escape, Range):

---

As expected, the generated SDK-surface/agent-coverage manifests need regenerating for the new entity type:

---

All 60 tests and the full typecheck pass. Now verifying rendering in a real browser via the API debug console. Let me find how its examples are defined so I can add a Vtk example:

---

I'll serve the fixture from the debug app's `public/` so examples work over http without `TWIN_FILE_ROOTS`. Checking camera helpers usable to frame an entity:

---

Now the debug-console examples (http fixture, field/colormap switching, value sampling, multi-frame animation via generated Blob frames, error case):

---

Making failures surface as `TwinError` codes like the rest of the SDK (format → `E_UNSUPPORTED_ASSET`, HTTP → `E_NOT_FOUND`/`E_UPSTREAM`, bad field → `E_INVALID_ARGUMENT`):

---

Now update the call sites of `fail` (it throws now) and imports, and drop the stray line in the sample example:

---

Adding API reference entries for the debug console's doc dialog, matching the HeatMap entries' format:

---

Everything green. Now browser verification — checking whether the dev stack is already running:

---

A dev stack is already running (5184–5188). The packages' `dist` was rebuilt by the typecheck, so the debug app should pick up the new runtime. Loading browser tools to verify visually:

---

Logging in (trying the default dev account):

---

The new "Vtk 仿真结果" group appears in the catalog. Running the first example:

---

The e2e runner spins up its own isolated stack on ports 52xx, so it won't disturb your running dev servers. Looking at how `debug.spec.ts` drives examples so I can write a focused Vtk spec:

---

Now a focused e2e spec, and `TWIN_FILE_ROOTS` for the isolated e2e stack so the `file://` path is exercised end-to-end:

---

Everything works except one mapping: an HTTP 403 from the whitelist surfaced as `E_UPSTREAM`. I'll pass through the platform's own error code from the response body:

---

Both e2e tests pass. Let me look at the actual rendering in the screenshots:

---

All 12 regression e2e tests pass (including the "every catalog example, no residue" check and real-pixel/GPU-release checks). Re-running unit tests + full typecheck after the last loader change:

---

Updating the docs: replace the "设计稿" section of the delivery spec with the implemented API and deployment notes.

</details>

## 第 8 轮提问（2026-11-05T05:38:29.039Z）

中文回答我

### 最终回答

`Vtk` 实体已经在 TwinSDK 里做好并跑通，两份数据都能加载显示：
- `test.vtk`；
- 项目经理给的真实 OpenFOAM 喷管数据（通过 `dataset.json` + `file://` 路径加载）。

类型检查通过，60 个单元测试全部通过。新增的浏览器测试，加上原有的联调台和实体浏览器测试（共 14 个）也全部通过。原有测试会把联调台所有示例都跑一遍，所以也说明新类型没有影响已有功能。

**调用方式**
```ts
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: 'file://E:/.../dataset.json' },        // 也可以是 http(s)://，或单个 .vtk / .case 文件
  placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' },
  vtkStyle: { field: 'mises', colorMap: 'jet', range: 'auto' },
}));
vtk.setField('U_magnitude'); vtk.setCase('ma2p8');
vtk.onClick(e => vtk.sample(e.position));   // 点击取值
vtk.play({ fps: 5 }); vtk.pause(); vtk.seek(3);
```
实体的通用能力都支持：位置/旋转/缩放、显隐、删除、点击事件。另外有：
- 色标图例；
- 半模型自动镜像；
- `range: 'global'`：所有时间步共用一个颜色量程。

**改动内容**
- **数据解析和渲染**：在 runtime 包下新增 [vtk/](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/vtk) 目录。
  - 支持 VTK（ASCII 和二进制，版本 2.0–5.1）和 EnSight Gold（二进制几何、单元/节点变量、时间步）。
  - 提取模型外表面，按选中的物理量着色。
  - EnSight 只下载当前显示的物理量对应的文件。
- **接入 SDK**：在 [schema.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/schema.ts)、[entity.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/entity.ts)、[manager.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/entity/manager.ts) 和 viewer 里注册了新类型，并从 `@twin/sdk` 导出。
- **本地文件读取**：在 [files.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/services/platform/src/files.ts) 新增接口 `GET /api/files?path=`。
  - 只能读取 `TWIN_FILE_ROOTS` 白名单里的目录，并且要求已登录。
  - 按真实路径校验，`../` 和指向白名单外的目录联接都会被拒绝。
  - 支持分段下载（Range）。
- **API 联调台**：新增「Vtk 仿真结果」分组，包含 5 个可运行示例和接口说明。
- **测试**：新增 [vtk.test.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/tests/vtk.test.ts)、[vtk.spec.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/tests/e2e/vtk.spec.ts)，并在 `platform.test.ts` 里补了白名单测试。
- **文档**：[仿真数据交付规范.md](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/docs/仿真数据交付规范.md) 第 5 节已改为实际实现的接口说明。

**真实喷管数据的效果（Ma 3 工况）**
- 5 个壁面部件，约 93 万个三角面。
- 物理量的中文名和单位从 `dataset.json` 读取，半模型自动镜像成完整模型。
- 首次加载约 7.4 秒（几何文件 400 MB），切换一个物理量约 6.7 秒。
- 壁面大部分是深蓝色，因为壁面上流体速度为零、马赫数接近 0，物理上是正确的。

**你这边要做的**
- 你正在运行的 5184–5188 端口服务还是旧代码。浏览器测试用的是 52xx 端口上单独起的一套，没有动你的服务。
- 需要设置白名单后重启：
  `$env:TWIN_FILE_ROOTS='E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材'; npm run dev`
- 我是用默认账号 `admin` / `admin123` 登录的联调台，说明这个默认密码还在用。如果 API 服务能被其他机器访问，建议改掉。

**目前的限制（P0）**
- 解析在浏览器主线程完成，还没放进 Web Worker，加载时页面会短暂卡住。适合 100 万单元以内的模型。
- 还不支持 `.vtu` 等 VTK XML 格式、EnSight ASCII 文件和结构化 EnSight 部件。
- 项目经理目录名里提到的「点云流场动态效果」需要用到约 900 万单元的流体内部网格。这一步依赖之前讨论的服务端预处理，还没做。
- 这个目录不是 git 仓库，改动没有版本记录。你之前在 `_backup\threejs-twin-p0-20261105` 有一份备份。

下一步可以做点云/粒子流动效果（需要先做服务端预处理），或者把解析移到 Web Worker 里。你想先做哪个？

## 第 9 轮提问（2026-11-05T05:47:06.858Z）

所以我现在应该怎么验证当前vtk功能？执行代码怎么写

### 最终回答

验证方式有两种：用 API 联调台点现成示例，或者在联调台里粘贴下面的代码运行。最快的是第 3 步的方式 A，不用配置任何东西。

## 1. 重启开发服务

你现在 5184–5188 端口上跑的还是旧代码，必须重启。启动脚本发现端口被占用会直接退出，所以要先关掉旧服务：在原来运行 `npm run dev` 的终端里按 Ctrl+C。然后执行：

```powershell
Set-Location 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0'
$env:TWIN_FILE_ROOTS = 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材'
npm run dev
```

`TWIN_FILE_ROOTS` 是 `file://` 路径的白名单。只测 http 示例的话可以不设，测本地路径就必须设。

## 2. 打开联调台

在 Chrome 里打开 <http://127.0.0.1:5188/?case=empty>，`case=empty` 表示加载空场景。用 `admin` / `admin123` 登录（如果你设置过 `TWIN_ADMIN_PASSWORD`，就用你设的密码）。

## 3. 验证

### 方式 A：直接点现成示例（不需要设白名单）

左侧目录找到「Vtk 仿真结果」，依次点 5 个示例，再点右上角「运行」：
1. **加载 VTK 应力云图**：出现彩色模型和右侧色标。
2. **切换物理量与色带**：颜色和色标会变化几次。
3. **点击取值**：运行后用鼠标点模型，右下角「回调日志」里会输出该点的各项数值。
4. **多时间步动画**：一块波纹平面会动起来。
5. **错误：字段不存在**：应该显示失败，并给出错误码 `E_INVALID_ARGUMENT`。

### 方式 B：自己写代码运行

在右侧代码编辑区粘贴代码，按 Ctrl+Enter 或点「运行」。编辑器里可以直接用 `viewer`、`sdk`、`log`、`sleep` 这几个变量。

**① 用本地路径加载 test.vtk**
```js
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: 'file:///E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/test.vtk' },
  placement: { unit: 'mm', upAxis: 'Z', anchor: 'bottomCenter' },
  vtkStyle: { field: 'mises', colorMap: 'jet' },
}));
await viewer.camera.focus(vtk, 600);
vtk.onClick(e => log('点击取值', vtk.sample(e.position)));
return { info: vtk.getInfo(), fields: vtk.getFields() };
```
预期结果：
- 模型显示出来，返回结果里 `state: 'ready'`，`fields` 有 14 个物理量。
- 点击模型时，日志里会打印该点的全部物理量数值。

**② 切换物理量、色带、量程**（接在 ①后面运行，或者把 ① 的前两行一起贴上）
```js
const vtk = viewer.scene.getByTypes(['Vtk'])[0];
await vtk.setField('U_magnitude');
await vtk.update({ vtkStyle: { colorMap: 'viridis', showEdges: true } });
await sleep(1000);
await vtk.update({ vtkStyle: { field: 'U1', colorMap: 'coolwarm', range: 'auto', opacity: 0.6 } });
return vtk.getInfo().range;
```

**③ 用 dataset.json 加载项目经理的喷管数据**（需要设白名单，加载约 10 秒）
```js
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: 'file:///E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/nozzle_nointake/dataset.json' },
}));
await viewer.camera.focus(vtk, 600);
await vtk.setField('p');          // 静压
await sleep(1000);
await vtk.setCase('ma2p4');       // 切换到 Ma 2.4 工况
return vtk.getInfo();
```
预期结果：
- 舱体和管道显示出来，并按对称面镜像成完整模型。
- 色标标题是中文名和单位，比如「静压 (Pa)」。
- 返回结果里 `cases` 有 2 个工况。

**④ 验证错误处理**
```js
try {
  await viewer.scene.add(new sdk.Vtk({ source: { url: 'file:///C:/Windows/win.ini' } }));
} catch (e) { log('白名单外', e.code); }        // 期望 E_PERMISSION_DENIED

try {
  await viewer.scene.add(new sdk.Vtk({ source: { url: '/samples/bracket_stress.vtk' }, vtkStyle: { field: 'xxx' } }));
} catch (e) { log('字段不存在', e.code, e.message); }  // 期望 E_INVALID_ARGUMENT
```

**清理**：点顶部的「重置」，或者执行 `viewer.scene.covering.clear()`。

## 4. 自动化测试（可选）

不想手动点的话，可以跑自动化测试：
```powershell
npx vitest run tests/vtk.test.ts                 # 解析器单元测试，含真实喷管数据
node scripts/e2e.mjs tests/e2e/vtk.spec.ts       # 浏览器端到端测试，会自己起一套 52xx 端口的服务，不影响你的 dev
```

如果哪一步的结果和预期不一样，把返回值或报错截图发给我。

## 第 10 轮提问（2026-11-05T05:49:19.918Z）

报错：```
E_CAPABILITY_UNAVAILABLE: Failed to load file:///E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/test.vtk: HTTP 422 Local file access is disabled; set TWIN_FILE_ROOTS
null
```

### 最终回答

原因找到了：5184 端口上的 API 服务是 13:40 通过 `npm run dev:lan` 启动的（进程 PID 39564）。这个进程里没有 `TWIN_FILE_ROOTS`，系统和用户级环境变量里也都没有设置。通常是因为 `$env:TWIN_FILE_ROOTS=...` 和启动命令不在同一个终端里执行。`$env:` 只在当前 PowerShell 窗口有效，用 VS Code 的「运行」按钮或别的终端启动都拿不到。

## 解决办法（二选一）

**办法 1：在同一个终端里设置并启动**

先在原来运行 dev 的终端按 Ctrl+C 停掉服务。然后在同一个窗口执行：

```powershell
Set-Location 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0'
$env:TWIN_FILE_ROOTS = 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材'
npm run dev:lan
```

**办法 2：设成永久的用户环境变量，以后不用每次设置**

```powershell
[Environment]::SetEnvironmentVariable('TWIN_FILE_ROOTS', 'E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材', 'User')
```

执行后要**新开一个终端**（VS Code 需要整个重启）再运行 `npm run dev:lan`，已经打开的窗口拿不到新变量。

如果找不到原来的终端，可以直接结束它的启动进程（PID 43532），4 个服务会一起停掉：

```powershell
Stop-Process -Id 43532
```

## 验证白名单是否生效

重启后，在联调台运行下面的代码：

```js
const r = await fetch('/api/files?path=' + encodeURIComponent('E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/test.vtk'), { headers: { range: 'bytes=0-40' } });
return [r.status, await r.text()];
```

- 返回 `206` 和 `# vtk DataFile Version 5.1...`：白名单已生效，可以重新运行之前的示例 ①。
- 仍然返回 `422`：说明还是没拿到环境变量，告诉我你是用哪种方式启动 dev 的（哪个终端或按钮），我帮你查。

需要的话，我也可以把白名单路径写进项目的启动配置，这样不依赖环境变量。

<details><summary>过程记录</summary>

这个错误说明 API 服务进程启动时没有拿到 `TWIN_FILE_ROOTS`。我先确认一下启动脚本会不会把这个环境变量传给 API 服务：

</details>

## 第 11 轮提问（2026-11-05T06:20:20.386Z）

真麻烦，就不能默认允许吗？ 不要搞太复杂。

### 最终回答

改好了：现在不需要设置任何环境变量，`file://` 默认可以读取本机任意文件。

- 读文件仍然要先登录平台。
- 如果以后想限制只能读哪些目录，再设置 `TWIN_FILE_ROOTS` 就行，不设就不限制。
- 平台测试和 Vtk 解析器测试共 30 个，全部通过。文档也同步改了。

**你需要做的：** 重启一次 dev，因为正在运行的 API 服务（进程 PID 39564）还是旧代码。在原来的终端按 Ctrl+C，然后执行：

```powershell
npm run dev:lan
```

如果找不到原来的终端，可以执行 `Stop-Process -Id 43532` 结束它，再重新启动。

重启后在联调台重新运行之前的示例 ①，应该就能正常加载了。

**注意：** 你用的是 `dev:lan`，局域网里的其他机器也能访问这个服务。任何能登录平台的账号，都能读取这台电脑上的任意文件。默认密码 `admin123` 最好改掉。

<details><summary>过程记录</summary>

改成默认允许读取所有本地文件；只有设置了 `TWIN_FILE_ROOTS` 时才限制目录。接口仍然要求登录才能访问。

---

Updating the doc line too:

</details>

## 第 12 轮提问（2026-11-05T06:27:25.483Z）

好，做点云/粒子流动效果（需要先做服务端预处理）

### 最终回答

点云和粒子流动效果已经做好，在真实喷管数据上验证过。我的部分在另一个会话开始改代码之前已全部验证通过：完整类型检查、70 个单元测试、Vtk 浏览器测试（含新增的流动示例）。之后的回归测试跑不起来，原因见最后一节。

**真实喷管数据（Ma 3）的效果**
- 服务端读取约 877 万个单元的流体内部网格（`internalMesh`），降采样为 30 万个点，并生成速度网格。
- 首次预处理约 2.5 秒，峰值内存约 1.2 GB，传输约 28 MB；之后直接读磁盘缓存。
- 浏览器里显示 30 万个点和 3 万个粒子，用真实显卡跑到 60 FPS。
- 能看到喷口处红黄色的高马赫射流，下游管道是青色区域，壁面半透明。
- 默认测试用的是软件渲染（不走显卡），只有 3.5 FPS，那个数字不代表实际效果。

**怎么用**：在 `Vtk` 实体上加 `vtkVolume`。注意壁面要设成半透明，否则会挡住内部的点云。
```js
const [vtk] = await viewer.scene.add(new sdk.Vtk({
  source: { url: 'file:///E:/All_in_wdp/wdpapi_sdk/threejs-twin-research/特效素材/标准化示例/nozzle_nointake/dataset.json' },
  vtkStyle: { field: 'Mach', colorMap: 'jet', opacity: 0.15 },
  vtkVolume: { enabled: true, mode: 'both', points: 300000, pointOpacity: 0.2,
               particles: { count: 30000, speed: 1, trail: 0.25 } },
}));
await viewer.camera.focus(vtk, 600);
return vtk.getInfo().volume;
```
- `mode` 可选 `points`（只显示点云）、`particles`（只显示粒子）、`both`。
- 粒子颜色默认按流速着色，也可以设成固定颜色，比如 `color: '00e5ffff'`。
- `speed` 控制粒子快慢：1 表示最快的流速约 10 秒穿过整个区域。`trail` 是拖尾长度。
- 切换物理量用 `vtk.setField('T')`，点云和壁面一起变色，共用同一个色标。
- 联调台「Vtk 仿真结果」分组里新增了「点云 + 粒子流动」示例，用的是我生成的一个旋流管道数据，不依赖本地文件，点一下就能运行。

**改动内容**
- **服务端**：新增接口 `GET /api/vtk/volume`，在单独的后台线程里计算，不阻塞平台的其他请求。结果缓存在 `.data/vtk-cache/`，相同的请求只算一次。
  - 网格的拓扑结构不展开，直接按单元中心降采样，所以 900 万单元级别的数据也处理得了。
- **共享代码**：解析和降采样代码放在 runtime 的 `@twin/runtime/vtk-core` 入口里，服务端和浏览器共用。
- **浏览器**：新增 [volume-layer.ts](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/packages/runtime/src/vtk/volume-layer.ts)，负责点云和粒子的绘制，粒子沿速度场移动并带拖尾。半模型会自动镜像。
- **测试**：新增降采样、二进制编解码、EnSight 单元中心计算、真实喷管数据，以及接口的鉴权、缓存和错误处理测试。
- **文档**：[仿真数据交付规范.md](E:/All_in_wdp/wdpapi_sdk/threejs-twin-p0/docs/仿真数据交付规范.md) 新增 5.1 节。

**目前的问题和限制**
- **工程现在编译不过，原因不在这次改动**：另一个会话在 14:57–15:01 之间修改了 `contracts/index.ts`、`store.ts`、`client.ts`、`delivery.ts`（在做 `CustomFeature` 相关的功能），还没改完。等那边改好后，需要重新跑一次 `npm run typecheck` 和联调台全量示例测试。那个会话 14:43 和 14:48 也在跑联调台全量测试，会清空 `test-results` 并占用 52xx 端口，最好不要和我的测试同时跑。
- 你的 dev 服务需要等编译恢复后重启，才能用上新功能。
- 粒子在 CPU 上计算，3 万个以内比较流畅。再多就需要改成 GPU 计算，可以作为下一步。
- 缓存只看入口文件（如 dataset.json）的大小和修改时间。如果只改了里面的数据文件，需要手动删除 `.data/vtk-cache/`。
- http(s) 数据源由服务端代为下载，暂时不会转发 `source.headers` 里的鉴权信息。

<details><summary>过程记录</summary>

先看一下平台服务能否复用 runtime 里的解析代码：

---

开始实现。先在 EnSight 读取器里加一个流式求单元中心的函数（不展开 900 万单元的拓扑，省内存）：

---

Now the shared volume module (voxel downsampling, binary encoding, and the source → volume pipeline):

---

Pure subpath entry for the server, and package export:

---

Rewriting with Node to avoid PowerShell's BOM/formatting:

---

Now the platform side: a volume service (disk cache, in-flight dedupe, worker thread) and the worker:

---

编译通过。先用真实喷管数据（`internalMesh` 约 900 万单元）测一下服务端预处理的耗时和内存：

---

ASCII encoding of the probe script mangled the Chinese path; retrying with an env variable:

---

Loader: add the volume endpoint and fetch helper:

---

Now the point-cloud / particle layer:

---

Add mirroring support to the layer (half models):

---

Now wire the layer into the Vtk renderer:

---

`R` collides with a PowerShell alias; doing the edits in a Node script instead:

---

File has CRLF line endings; normalizing and applying the remaining edits:

---

Compiles. Quick review of the mirror function after the rewrite:

---

Exports, then tests (voxelizer/encoding, EnSight part sampling, platform endpoint):

---

PowerShell quoting failed (nothing was applied). Using the edit tool instead:

---

Platform endpoint test (auth, payload decode, cache hit, bad source):

---

Update the e2e spec to include the new example and assert the volume loaded:

---

52xx 端口被另一套端到端测试服务占用了（14:43 启动）。先确认是不是你在跑测试，避免误杀：

---

是你（或其他会话）在 14:43 启动的 `debug.spec.ts -g "every catalog"` 测试在用这些端口，我不动它，等它跑完再运行我的测试。

---

构建失败，但报错的文件（`contracts`、`store.ts`、`client.ts` 里的 `CustomFeature*`）都不是我改的。确认一下：

</details>

## 本会话修改/创建的文件

- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\docs\仿真数据交付规范.md`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材\标准化示例\nozzle_nointake\dataset.json`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-research\特效素材\标准化示例\bracket_stress\dataset.json`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\types.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\legacy.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\ensight.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\surface.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\loader.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\colormap.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\entity\schema.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\renderer.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\entity\coverings.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\entity\manager.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\entity\entity.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\viewer.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\types.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\index.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\tests\vtk.test.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\services\platform\src\files.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\services\platform\src\app.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\services\platform\src\server.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\tests\platform.test.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\sdk\src\index.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\apps\debug\src\examples\catalog.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\apps\debug\src\examples\api-docs.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\playwright.config.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\tests\e2e\vtk.spec.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\tests\e2e\_nozzle.spec.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\volume.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\services\platform\src\volume.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\services\platform\src\volume-worker.ts`
- `E:\All_in_wdp\wdpapi_sdk\threejs-twin-p0\packages\runtime\src\vtk\volume-layer.ts`

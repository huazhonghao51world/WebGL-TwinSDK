# Meshlet 对照测试（three r187 MeshletDrawingPipeline）

真实 XY 场景（场景包 1.1.6：L_Building / L_Building2 / L_Prop / L_Mesh / L_shinei，8652 个网格，1751 万三角形），
同一机位、镜头匀速旋转 10 s，1920×1080，关闭垂直同步。

```powershell
node tools/meshlet-bench/server.mjs                     # http://127.0.0.1:5199/?mode=webgl|webgpu|meshlet&static=1&occlusion=0&lod=1.5
node tools/meshlet-bench/run.mjs --label cpu100         # 依次跑三种模式，结果追加到 results.jsonl
```

## 结果（RTX 3070，Chrome，2026-11-28）

| 模式 | 准备耗时 | 全景 fps | 近景 fps | 每帧三角形 |
|---|---|---|---|---|
| **WebGL（现网）** | 9.0 s | **40.9** | **50.4** | 1770 万 |
| WebGPU 默认管线 | 4.8 s | 9.7 | 10.3 | 1770 万 |
| WebGPU + Meshlet | 36.0 s | 7.0 | 5.0 | 115 万 + 351 万（不支持的回退） |
| WebGPU + Meshlet + 静态 bundle | 34.0 s | 11.6 | 4.4 | — |
| WebGPU + Meshlet + 静态 bundle + 关遮挡剔除 | 33.2 s | 14.9 | 13.1 | — |

CPU 限制到 30%（powercfg 最大处理器状态）：WebGL 43.3 / 49.4，WebGPU 14.3 / 13.7，Meshlet 7.1 / 6.4 —— 与满功率差别不大，瓶颈不在 CPU。

## 结论

- 项目中没有使用（SDK 是 WebGLRenderer，交付端未用 WebGPU）。
- Meshlet 确实把可见三角形从 1770 万降到约 115 万（-93%），但帧率反而是现网 WebGL 的 1/6–1/3：
  WebGPU 后端在这类「数千个独立网格 + 上百种材质」的场景下本身就比 WebGL 慢约 4 倍，meshlet 的逐簇剔除再增加计算开销。
- 约 18% 三角形不支持 meshlet（双面、透明、顶点色、镜像变换），仍走普通绘制。
- 首次准备多 25 秒以上（浏览器内切簇 + 简化）。
- 国产化显卡与麒麟浏览器基本不支持 WebGPU，不支持时整个功能不生效。
- 当前不建议接入；若场景组未来提供大量重复高模（实例化）且目标机器支持 WebGPU，再复测。

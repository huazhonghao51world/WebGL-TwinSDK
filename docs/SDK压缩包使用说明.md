# Twin SDK 0.1.0 内部交付包

本包包含自有 SDK、Three.js 运行时、共享契约和可选编辑内核的 npm 压缩包。它不是一个带数据库/资产服务的独立服务器安装包，也没有发布到公共 npm。

## 安装

在业务工程目录中安装这三个包，三个文件需同时可用：

```powershell
npm install .\twin-contracts-0.1.0.tgz .\twin-runtime-0.1.0.tgz .\twin-sdk-0.1.0.tgz
```

需要编辑历史、撤销/重做时，另行安装：

```powershell
npm install .\twin-editor-kernel-0.1.0.tgz
```

包采用 ESM，包含 TypeScript 声明，适用于 Vite 等现代构建器。核心 SDK 不依赖 Vue/React，不兼容旧 wdpapi 的调用签名。

## 使用已有 P0 平台

业务工程将 `/api` 代理到启动后的 P0 API（默认 `http://127.0.0.1:5184`），并在本机开发平台允许的来源端口上运行。

```typescript
import { createTwinViewer, TwinPlatformClient } from '@twin/sdk';

export async function openScene(container: HTMLElement, localAccessKey: string) {
  const platform = new TwinPlatformClient('/api');
  await platform.login(localAccessKey); // 从登录表单传入，不写进源码/URL。
  const release = await platform.release('line-a', 'published');

  const viewer = createTwinViewer({
    container,
    assets: platform.assets,
    pixelRatio: 1,
  });
  await viewer.scene.load(release.document);

  const off = viewer.events.on('entity.click', selected => {
    console.info('Selected stable entity/node reference:', selected);
  });

  return {
    viewer,
    close() {
      off();
      viewer.dispose();
    },
  };
}
```

业务页面应处理失败 Promise 并显示 TwinError 的 code/message/requestId。多个 Viewer 独立创建/释放，不能直接修改内部 Mesh。

## 使用自己的资产和服务

可实现 `AssetProvider`，提供：

- `metadata(assetRef, signal)`：经过验证、携带稳定 nodeKey/nodeIndex 的资产元数据。
- `binary(assetRef, signal)`：对应 GLB 的 ArrayBuffer。

提供者负责身份、下载、hash 校验和取消；SDK 不需要 WDP、UE 或云渲染订单。SceneDocument 应符合导出的 schema。

## 主要调用

```typescript
await viewer.camera.focus({ entityId: 'device-0001' });
viewer.selection.set({ entityId: 'device-0001', nodeKey: 'cover' }, 'panel');
viewer.industrial.setExplode('device-0001', 0.8);
viewer.industrial.resetInspection('device-0001');
viewer.animations.playClip('device-0001', 'RotorCycle');
viewer.animations.pause();
viewer.animations.seek(500);
await viewer.whenFrameRendered();
```

这些 ID/片段名是 P0 样板示例，实际调用应从场景和资产元数据读取。

## 边界

- 浏览器需要 WebGL2；旋转输入为 XYZ 弧度，长度为米，右手系 Y-up。
- P0 导入管线接受受控、自包含、dense accessor 的 GLB；CAD/FBX 转换和压缩扩展另行接入。
- 爆炸操作面向刚性装配；剖切不含实体封口；不提供物理仿真。
- 当前 HTTP 平台是单项目、本机开发部署；生产需独立的授权、TLS、存储和运维方案。
- SDK 不保证下发给浏览器的几何不可提取。
- `playClip` 表示开始播放；使用状态/事件判断结束。循环动画不会自动完成。
- `.tgz` 已在工作区外进行独立安装、严格类型检查、ESM 导入和浏览器打包验证。

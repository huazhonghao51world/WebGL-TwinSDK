import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function login(page: Page) {
  await page.goto('http://127.0.0.1:5286/#/cases/line-a');
  await page.getByLabel('用户名').fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
}

test('automatic GLB import registers a new version dynamically and preserves runtime overlays', async ({ page }) => {
  await login(page);
  const job = await page.evaluate(async () => {
    const { client } = window.__twinP0!;
    const source = (await client.listAssets())[0];
    const bytes = await client.assets.binary(source, new AbortController().signal);
    return client.importModel(new File([bytes], 'automatic.glb'), {
      assetId: 'automatic-e2e', name: 'Automatic GLB', licenseAcknowledged: true,
    });
  });
  await expect.poll(() => page.evaluate(id => window.__twinP0!.client.getJob(id).then(job => job.status), job.id)).toBe('ready');
  const result = await page.evaluate(async id => {
    const { client, getViewer } = window.__twinP0!;
    const viewer = getViewer()!;
    const completed = await client.getJob(id);
    const [overlay] = await viewer.scene.add({ type: 'Text3D', entityName: 'Keep overlay', location: [0, 2, 0], text3DStyle: { text: 'Keep' } });
    const asset = await client.registerAsset(viewer, completed.assetId, completed.assetRevision!);
    const [entity] = await viewer.scene.add({ type: 'Static', entityName: 'Dynamic model', asset: { assetId: asset.assetId, assetRevision: asset.assetRevision } });
    const box = viewer.scene.getBoundingBox([entity])[0];
    await entity.setLocation([1, 2, 3]);
    const position = entity.getLocation();
    const eid = entity.eid!;
    await entity.delete();
    return {
      size: box.size, position, removed: viewer.scene.getByEids([eid]).length === 0,
      overlayRetained: viewer.scene.getByEids([overlay.eid!]).length === 1,
    };
  }, job.id);
  expect(result.size.every(value => value > 0)).toBe(true);
  expect(result.position).toEqual([1, 2, 3]);
  expect(result.removed).toBe(true);
  expect(result.overlayRetained).toBe(true);
});

test('real FBX imports through UI, previews, creates a base scene, publishes and loads independently', async ({ page, context }, testInfo) => {
  test.skip(!process.env.TWIN_TEST_FBX, 'Set TWIN_TEST_FBX to a licensed local FBX sample');
  await login(page);
  await page.getByTestId('nav-assets').click();
  await page.getByTestId('open-import').click();
  await page.getByLabel('模型', { exact: true }).setInputFiles(process.env.TWIN_TEST_FBX!);
  await page.getByLabel('资产名称', { exact: true }).fill('Real FBX chair');
  await page.getByLabel('资产 ID', { exact: true }).fill('real-fbx-chair');
  await page.getByLabel('源向上轴').selectOption('Z');
  await page.getByLabel('已有使用授权，并允许模型下发浏览器').check();
  await page.getByRole('button', { name: '提交导入任务' }).click();
  await expect.poll(() => page.evaluate(async () => {
    const job = (await window.__twinP0!.client.listJobs()).find(job => job.assetId === 'real-fbx-chair');
    return job?.error?.message || job?.status;
  })).toBe('ready');
  const row = page.getByTestId('asset-library').locator('tr').filter({ hasText: 'Real FBX chair' });
  await row.getByRole('button', { name: '预览' }).click();
  const dialog = page.getByRole('dialog', { name: '资产预览' });
  await expect(dialog.getByTestId('asset-preview-bounds')).toContainText('X ');
  await page.screenshot({ path: testInfo.outputPath('fbx-preview.png') });
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '以此资产新建案例' }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const viewer = window.__twinP0?.getViewer();
    return viewer?.getState() === 'ready' ? viewer.scene.getDocument().name : '';
  })).toContain('Real FBX chair');
  await page.getByTestId('publish').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: '发布成功' })).toBeVisible();
  const data = await page.evaluate(async () => {
    const { client, getViewer } = window.__twinP0!;
    const doc = getViewer()!.scene.getDocument();
    const asset = await client.getAsset(doc.assets[0].assetId, doc.assets[0].assetRevision);
    const release = await client.release(doc.sceneId);
    return { asset, release, box: getViewer()!.scene.getBoundingBox(['model-root'])[0] };
  });
  expect(data.asset.source?.format).toBe('fbx');
  expect(data.asset.source?.originalHash).not.toBe(data.asset.contentHash);
  expect(data.asset.report.triangles).toBeGreaterThan(0);
  expect(data.release.document.bookmarks[0]?.id).toBe('initial-view');
  expect(data.box.size.every(value => Number.isFinite(value) && value > 0)).toBe(true);
  expect(data.box.size[0]).toBeCloseTo(0.3919, 3);
  expect(data.box.size[1]).toBeCloseTo(0.6418, 3);
  expect(data.box.size[2]).toBeCloseTo(0.3768, 3);
  await testInfo.attach('fbx-result', { body: JSON.stringify(data, null, 2), contentType: 'application/json' });
  const dashboard = await context.newPage();
  await dashboard.goto(`http://127.0.0.1:5285/?scene=${data.release.document.sceneId}&revision=${data.release.revision}`);
  await expect.poll(() => dashboard.evaluate(() => window.__twinP0?.getViewer()?.getState())).toBe('ready');
  expect(await dashboard.evaluate(() => window.__twinP0!.getViewer()!.scene.getRevision())).toBe(data.release.revision);
  await dashboard.screenshot({ path: testInfo.outputPath('fbx-published.png') });
});

test('invalid FBX fails visibly before uploading a success-shaped asset', async ({ page }) => {
  await login(page);
  const result = await page.evaluate(async () => {
    const { client } = window.__twinP0!;
    const before = (await client.listAssets()).length;
    try {
      await client.importModel(new File(['not an fbx'], 'broken.fbx'), {
        assetId: 'broken-fbx', name: 'Broken', licenseAcknowledged: true,
      }, { fbxUnit: 'cm', fbxUpAxis: 'Y' });
      throw new Error('Unexpected conversion success');
    } catch (error) {
      return { message: error instanceof Error ? error.message : String(error), before, after: (await client.listAssets()).length };
    }
  });

  expect(result.message).toContain('FBX parsing failed');
  expect(result.after).toBe(result.before);
});

test('FBX missing and corrupt sidecar textures are rejected without remote fetches', async ({ page }) => {
  test.skip(!process.env.TWIN_TEST_FBX, 'Requires the supplied ASCII chair FBX');
  const original = await readFile(process.env.TWIN_TEST_FBX!, 'utf8');
  expect(original).toContain('Objects:');
  const source = original.replace(/Objects:\s*\{/, `Objects: {
\tVideo: 9000001, "Video::missing", "Clip" {
\t\tFilename: "https://invalid.example/missing.png"
\t\tRelativeFilename: "missing.png"
\t}
\tTexture: 9000002, "Texture::missing", "" {
\t\tType: "TextureVideoClip"
\t\tFileName: "missing.png"
\t\tRelativeFilename: "missing.png"
\t}
`).replace(/Connections:\s*\{/, `Connections: {
\tC: "OO",9000001,9000002
`);
  await login(page);
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('invalid.example')) requests.push(request.url()); });
  const errors = await page.evaluate(async source => {
    const client = window.__twinP0!.client;
    const errors: string[] = [];
    for (const textures of [[], [new File(['bad png'], 'missing.png', { type: 'image/png' })]]) {
      try {
        await client.importModel(new File([source], 'missing.fbx'), {
          assetId: 'missing-texture', name: 'Missing texture', licenseAcknowledged: true,
        }, { textures, fbxUnit: 'cm', fbxUpAxis: 'Z' });
        errors.push('unexpected success');
      } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    }
    return errors;
  }, source);
  expect(errors[0]).toContain('Missing texture');
  expect(errors[1]).toContain('Texture decode failed');
  expect(requests).toEqual([]);
});

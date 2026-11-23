import { test, expect, type Page } from '@playwright/test';
import type {} from '../../apps/debug/src/env.d';

const debug = 'http://127.0.0.1:5288';
type W = Window & { clicks?: unknown[]; boxResult?: Promise<{ refs: Array<{ entityId: string }> }> };
async function open(page: Page, query = '?case=pump') {
  await page.goto(`${debug}/${query}`);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinDebug?.isReady() ?? false)).toBe(true);
  await page.evaluate(async () => {
    window.__twinDebug!.getViewer()!.camera.setPose({ id: 'v', name: 'v', position: [9, 7, 12], target: [0, 0.7, 0] });
    await new Promise(resolve => setTimeout(resolve, 150));
  });
}
async function canvasBox(page: Page) { return (await page.getByTestId('canvas-host').boundingBox())!; }
/** Number of pixels that differ from a reference capture taken before the change. */
async function changedPixels(page: Page, change: string): Promise<number> {
  return page.evaluate(async source => {
    const viewer = window.__twinDebug!.getViewer()!;
    const read = async () => {
      const bitmap = await createImageBitmap(await viewer.viewport.capture());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    const before = await read();
    await new Function('viewer', `return (async () => { ${source} })()`)(viewer);
    await new Promise(resolve => setTimeout(resolve, 250));
    const after = await read();
    let changed = 0;
    for (let i = 0; i < before.length; i += 4) {
      if (Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) + Math.abs(before[i + 2] - after[i + 2]) > 60) changed++;
    }
    return changed;
  }, change);
}

test('every covering type renders real pixels and releases GPU resources when cleared', async ({ page }) => {
  await open(page);
  // three.js keeps one shared sprite geometry once any sprite has rendered; create it before taking the baseline.
  await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    await viewer.scene.add({ type: 'Poi', location: [0, 2, 0] });
    await viewer.whenFrameRendered();
    await viewer.scene.covering.clear();
    await viewer.whenFrameRendered();
  });
  const baseline = await page.evaluate(() => {
    const metrics = window.__twinDebug!.getViewer()!.diagnostics.getMetrics();
    return { geometries: metrics.geometries, textures: metrics.textures };
  });
  const cases: Record<string, string> = {
    Poi: "await viewer.scene.add({ type: 'Poi', location: [0, 2.4, 0], poiStyle: { labelContent: ['QA', 'ffffff', '16'] } });",
    Text3D: "await viewer.scene.add({ type: 'Text3D', location: [0, 3, 2], text3DStyle: { text: '测试文字', color: 'ffd23fff' }, scale3d: [2, 2, 2] });",
    Path: "await viewer.scene.add({ type: 'Path', polyline: { coordinates: [[-6, 0, 3], [6, 0, 3]] }, pathStyle: { type: 'arrow', width: 1, opacity: 1 } });",
    Parabola: "await viewer.scene.add({ type: 'Parabola', polyline: { coordinates: [[-3.5, 1, 0], [3.5, 1, 0]] }, parabolaStyle: { topHeight: 3, width: 0.3, type: 'solid' } });",
    Range: "await viewer.scene.add({ type: 'Range', circlePolygon2D: { center: [0, 0], radius: 4 }, rangeStyle: { type: 'box_solid', fillAreaType: 'solid', height: 2 } });",
    HeatMap: "await viewer.scene.add({ type: 'HeatMap', points: { features: Array.from({ length: 50 }, (_, i) => ({ point: [(i % 10) - 5, 0, Math.floor(i / 10) - 2], value: 90 })) } });",
    HighlightArea: "await viewer.scene.add({ type: 'HighlightArea', polygon2D: { coordinates: [[[-2, -2], [2, -2], [2, 2], [-2, 2]]] }, highlightAreaStyle: { exteriorColor: '000000cc' } });",
  };
  for (const [type, source] of Object.entries(cases)) {
    const changed = await changedPixels(page, source);
    expect(changed, `${type} should change the rendered frame`).toBeGreaterThan(300);
    await page.evaluate(() => window.__twinDebug!.getViewer()!.scene.covering.clear());
  }
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => {
    const metrics = window.__twinDebug!.getViewer()!.diagnostics.getMetrics();
    return { geometries: metrics.geometries, textures: metrics.textures, coverings: metrics.coverings };
  });
  expect(after).toEqual({ ...baseline, coverings: 0 });
});

test('entity CRUD follows wdpapi behaviours across eid, customId, entityName and types', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const created = await viewer.scene.create({ type: 'Poi', entityName: 'grp' }, [
      { location: [0, 2, 0], customId: 'a', eid: 'poi-a' }, { location: [1, 2, 0], customId: 'b' },
    ]);
    const generatedEid = created[1].eid;
    await viewer.scene.updateByCustomIds([{ customId: 'a', poiStyle: { labelContent: ['A', 'ffffff', '14'] } }]);
    await viewer.scene.updateByEntityName(['grp'], { bVisible: false });
    const hidden = viewer.scene.getByEntityName(['grp']).every(entity => !entity.bVisible);
    const [model] = viewer.scene.getByCustomId(['device-0002']);
    await model.update({ location: [0, 1, 0], rotator: { yaw: 90 } });
    const modelPose = viewer.scene.getDocument().entities.find(item => item.entityId === 'device-0002')!.transform;
    const types = viewer.scene.getTypesByEids(['poi-a', 'device-0002']);
    const label = viewer.scene.getByEids(['poi-a'])[0].getData().poiStyle.labelContent[0];
    const removed = await viewer.scene.clearByEntityName(['grp']);
    let duplicate = '';
    try { await viewer.scene.add({ type: 'Poi', location: [0, 0, 0], eid: 'device-0001' }); } catch (error) { duplicate = (error as { code: string }).code; }
    return { generatedEid, hidden, modelPose, types, label, removed, left: viewer.scene.covering.get().length, duplicate, stale: created[0].inScene };
  });
  expect(result.generatedEid).toMatch(/^poi-[0-9a-f]{8}$/);
  expect(result).toMatchObject({ hidden: true, types: { 'poi-a': 'Poi', 'device-0002': 'Static' }, label: 'A', removed: 2, left: 0, duplicate: 'E_INVALID_ARGUMENT', stale: false });
  expect(result.modelPose.position).toEqual([0, 1, 0]);
  expect(result.modelPose.rotation[1]).toBeCloseTo(Math.PI / 2, 6);
});

test('POI click and hover reach entity listeners; locked models are skipped', async ({ page }) => {
  await open(page);
  const screen = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const [poi] = await viewer.scene.add({ type: 'Poi', location: [0, 2.6, 2], customId: 'qa', customData: { tag: 42 } });
    (window as W).clicks = [];
    poi.onClick(event => (window as W).clicks!.push({ eid: event.eid, type: event.type, data: event.entity.customData }));
    viewer.events.on('entity.mouseenter', event => (window as W).clicks!.push({ enter: event.type }));
    await new Promise(resolve => setTimeout(resolve, 150));
    return viewer.coordinates.worldToScreen([0, 2.6, 2]);
  });
  const box = await canvasBox(page);
  await page.mouse.move(box.x + screen.x, box.y + screen.y - 20);
  await page.waitForTimeout(150);
  await page.mouse.click(box.x + screen.x, box.y + screen.y - 20);
  await expect.poll(() => page.evaluate(() => (window as W).clicks)).toEqual([{ enter: 'Poi' }, { eid: expect.stringMatching(/^poi-/), type: 'Poi', data: { tag: 42 } }]);
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.selection.get())).toBeNull();

  const locked = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    await viewer.scene.covering.clear();
    await viewer.camera.focus({ entityId: 'device-0001', nodeKey: 'cover' }, 0);
    await viewer.scene.setLocked(viewer.scene.getByCustomId(['device-0001']), true);
    (window as W).clicks = [];
    viewer.events.on('entity.click', event => (window as W).clicks!.push(event ? event.eid : null));
  });
  void locked;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => page.evaluate(() => (window as W).clicks)).toEqual([null]);
});

test('Window follows its anchor, honours hideDistance and rejects unsafe urls', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const [win] = await viewer.scene.add({ type: 'Window', location: [0, 2.6, 0], windowStyle: { url: '/windows/trend.html', size: [200, 120], offset: [0, 0] }, visible2D: { camera: { hideDistance: 30 } } });
    await new Promise(resolve => setTimeout(resolve, 200));
    const element = document.querySelector(`.twin-window[data-eid="${win.eid}"]`) as HTMLElement;
    const host = document.querySelector('[data-testid="canvas-host"]')!.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const anchor = viewer.coordinates.worldToScreen([0, 2.6, 0]);
    const placement = { dx: rect.left + rect.width / 2 - host.left - anchor.x, dy: rect.bottom - host.top - anchor.y };
    viewer.camera.setPose({ id: 'far', name: 'far', position: [40, 30, 40], target: [0, 0, 0] });
    await new Promise(resolve => setTimeout(resolve, 200));
    const hiddenFar = element.style.display === 'none';
    let unsafe = '';
    try { await viewer.scene.add({ type: 'Window', location: [0, 0, 0], windowStyle: { url: 'javascript:alert(1)' } }); } catch (error) { unsafe = (error as { code: string }).code; }
    await win.delete();
    return { placement, hiddenFar, src: element.querySelector('iframe')!.getAttribute('src'), sandbox: element.querySelector('iframe')!.getAttribute('sandbox'), unsafe, removed: !document.contains(element) };
  });
  expect(Math.abs(result.placement.dx)).toBeLessThan(2);
  expect(Math.abs(result.placement.dy)).toBeLessThan(2);
  expect(result).toMatchObject({ hiddenFar: true, src: 'about:blank', unsafe: 'E_INVALID_ARGUMENT', removed: true });
  expect(result.sandbox).toContain('allow-scripts');
});

test('entity outline and highlight change real pixels and model coverings survive structural reloads', async ({ page }) => {
  await open(page);
  const outlined = await changedPixels(page, "viewer.scene.setEntityOutline({ entities: ['device-0002'], color: 'ff00ffff' });");
  expect(outlined).toBeGreaterThan(200);
  const highlighted = await changedPixels(page, "viewer.scene.getByCustomId(['device-0001'])[0].setEntityHighlight({ color: 'ff0000ff' });");
  expect(highlighted).toBeGreaterThan(500);
  const reload = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const [poi] = await viewer.scene.add({ type: 'Poi', location: [0, 2.4, 0] });
    const [valve] = viewer.scene.getByCustomId(['device-0004']);
    await valve.update({ entityName: 'Renamed valve' });
    return { poiStillThere: poi.inScene, valveName: viewer.scene.getByEids(['device-0004'])[0].entityName, sameObject: viewer.scene.getByEids(['device-0004'])[0] === valve, outlineKept: viewer.diagnostics.getMetrics().outlineGroups };
  });
  expect(reload).toEqual({ poiStillThere: true, valveName: 'Renamed valve', sameObject: true, outlineKept: 1 });
});

test('mouse buttons: left drag pans, right drag rotates', async ({ page }) => {
  await open(page);
  const box = await canvasBox(page);
  const pose = () => page.evaluate(() => window.__twinDebug!.getViewer()!.camera.getPose());
  const start = await pose();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(2000);
  const panned = await pose();
  const offset = (a: number[], b: number[]) => a.map((value, index) => value - b[index]);
  const targetMove = offset(panned.target, start.target);
  const cameraMove = offset(panned.position, start.position);
  expect(Math.hypot(...targetMove)).toBeGreaterThan(0.2);
  cameraMove.forEach((value, index) => expect(value).toBeCloseTo(targetMove[index], 1));
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width / 2 + 240, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(2000);
  const rotated = await pose();
  expect(Math.hypot(...offset(rotated.target, panned.target))).toBeLessThan(0.05);
  expect(Math.hypot(...offset(rotated.position, panned.position))).toBeGreaterThan(0.5);
});

test('mouse box selection, programmatic area selection and high-resolution capture', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { (window as W).boxResult = window.__twinDebug!.getViewer()!.picking.startBoxSelect({ mode: 'entity' }); });
  const box = await canvasBox(page);
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 5, box.y + box.height - 5, { steps: 8 });
  await page.mouse.up();
  const selected = await page.evaluate(async () => (await (window as W).boxResult!).refs.map(ref => ref.entityId).sort());
  expect(selected).toEqual(['device-0001', 'device-0002', 'device-0003', 'device-0004']);
  const narrow = await page.evaluate(() => {
    const viewer = window.__twinDebug!.getViewer()!;
    const center = viewer.coordinates.worldToScreen(viewer.scene.getByEids(['device-0003'])[0].getLocation());
    return viewer.picking.box({ x: center.x - 10, y: center.y - 30, width: 20, height: 20 });
  });
  expect(narrow).toEqual([{ entityId: 'device-0003' }]);
  const capture = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const canvas = document.querySelector('[data-testid="canvas-host"] canvas') as HTMLCanvasElement;
    const bitmap = await createImageBitmap(await viewer.viewport.capture({ scale: 2, type: 'image/jpeg' }));
    return { width: bitmap.width, expected: canvas.width * 2, pixelRatio: viewer.diagnostics.getMetrics().pixelRatio };
  });
  expect(capture.width).toBe(capture.expected);
  expect(capture.pixelRatio).toBe(1);
});

test('camera limits clamp distance and target bounds and can disable zoom', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    viewer.camera.setLimits({ maxDistance: 12, targetBounds: { min: [-2, 0, -2], max: [2, 2, 2] } });
    viewer.camera.setPose({ id: 'far', name: 'far', position: [60, 40, 60], target: [20, 0, 20] });
    await new Promise(resolve => setTimeout(resolve, 150));
    const pose = viewer.camera.getPose();
    return { target: pose.target, distance: Math.hypot(...pose.position.map((value, index) => value - pose.target[index])) };
  });
  expect(result.target).toEqual([2, 0, 2]);
  expect(result.distance).toBeLessThanOrEqual(12.01);
  await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.setLimits({ enableZoom: false }));
  const before = await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.getPose().position);
  const box = await canvasBox(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -800);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.getPose().position)).toEqual(before);
});

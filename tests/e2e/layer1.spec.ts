import { test, expect, type Page } from '@playwright/test';
import type {} from '../../apps/debug/src/env.d';

const debug = 'http://127.0.0.1:5288';
type W = Window & { picked?: unknown[]; motionEvents?: Array<{ kind: string; passedPointIndex?: number }>; boxPending?: Promise<unknown> };
async function open(page: Page) {
  await page.goto(`${debug}/?case=pump`);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinDebug?.isReady() ?? false)).toBe(true);
  await page.evaluate(async () => {
    window.__twinDebug!.getViewer()!.camera.setPose({ id: 'v', name: 'v', position: [0, 14, 10], target: [0, 0, 0] });
    await new Promise(resolve => setTimeout(resolve, 150));
  });
}
async function canvasBox(page: Page) { return (await page.getByTestId('canvas-host').boundingBox())!; }
async function snapshot(page: Page): Promise<number[]> {
  return page.evaluate(async () => {
    const bitmap = await createImageBitmap(await window.__twinDebug!.getViewer()!.viewport.capture());
    const canvas = new OffscreenCanvas(64, 64);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0, 64, 64);
    return Array.from(context.getImageData(0, 0, 64, 64).data);
  });
}
function difference(a: number[], b: number[]): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) changed++;
  return changed;
}

test('pick point / polyline tools use real clicks, block selection and clean up on end', async ({ page }) => {
  await open(page);
  const box = await canvasBox(page);
  await page.evaluate(() => {
    const viewer = window.__twinDebug!.getViewer()!;
    (window as W).picked = [];
    viewer.events.on('tools.pointPicked', event => (window as W).picked!.push(event));
    viewer.tools.startPickPoint({ coordZRef: 'ground' });
  });
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.8);
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height * 0.8);
  const points = await page.evaluate(() => {
    const viewer = window.__twinDebug!.getViewer()!;
    return { picked: viewer.tools.getPickedPoints(), labels: document.querySelectorAll('.twin-pick-label').length, selection: viewer.selection.get(), events: (window as W).picked!.length };
  });
  expect(points.picked).toHaveLength(2);
  points.picked.forEach(point => expect(point[1]).toBe(0));
  expect(points).toMatchObject({ labels: 2, selection: null, events: 2 });
  const ended = await page.evaluate(() => {
    const viewer = window.__twinDebug!.getViewer()!;
    const result = viewer.tools.endPickPoint();
    return { result: result.length, active: viewer.tools.getActive(), labels: document.querySelectorAll('.twin-pick-label').length };
  });
  expect(ended).toEqual({ result: 2, active: null, labels: 0 });

  await page.evaluate(() => window.__twinDebug!.getViewer()!.tools.startPickPolyline({ coordZRef: 'ground', coordinateShow: false }));
  for (const fx of [0.3, 0.5, 0.7]) await page.mouse.click(box.x + box.width * fx, box.y + box.height * 0.75);
  await page.mouse.dblclick(box.x + box.width * 0.7, box.y + box.height * 0.6);
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
  const lines = await page.evaluate(() => window.__twinDebug!.getViewer()!.tools.endPickPolyline().map(line => line.length));
  expect(lines).toEqual([4, 2]);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.tools.getActive())).toBeNull();
});

test('environment time, weather and post settings change the frame and reset restores it exactly', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  await page.evaluate(() => {
    const environment = window.__twinDebug!.getViewer()!.environment;
    environment.setSkylightTime('21:30');
    environment.setSceneWeather('HeavySnow');
  });
  await page.waitForTimeout(300);
  const night = await snapshot(page);
  expect(difference(before, night)).toBeGreaterThan(1000);
  const state = await page.evaluate(() => window.__twinDebug!.getViewer()!.environment.getEnvironment());
  expect(state).toMatchObject({ active: true, skylightTime: '21:30', sceneWeather: 'HeavySnow' });
  await page.evaluate(() => {
    const environment = window.__twinDebug!.getViewer()!.environment;
    environment.reset();
    environment.setScenePostSettings({ filter: 'grayscale' });
  });
  await page.waitForTimeout(200);
  const gray = await snapshot(page);
  let colourful = 0;
  for (let i = 0; i < gray.length; i += 4) if (Math.max(gray[i], gray[i + 1], gray[i + 2]) - Math.min(gray[i], gray[i + 1], gray[i + 2]) > 12) colourful++;
  expect(colourful).toBeLessThan(20);
  await page.evaluate(() => window.__twinDebug!.getViewer()!.environment.reset());
  await page.waitForTimeout(200);
  expect(difference(before, await snapshot(page))).toBeLessThan(20);
  await expect(page.evaluate(() => window.__twinDebug!.getViewer()!.environment.setSkylightTime('7:5'))).rejects.toThrow(/HH:mm/);
});

test('motion: keyframes, path progress with passColor, pause, stop keep vs restore', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    (window as W).motionEvents = [];
    viewer.events.on('motion.progress', event => (window as W).motionEvents!.push(event));
    viewer.events.on('motion.ended', event => (window as W).motionEvents!.push({ ...event, kind: `ended:${event.kind}` }));
    const [path] = await viewer.scene.add({ type: 'Path', polyline: { coordinates: [[-5, 0, 0], [0, 0, 0], [0, 0, 4]] }, pathStyle: { type: 'solid', width: 1, opacity: 1, color: 'ff0000ff', passColor: '0000ffff' } });
    const [poi] = await viewer.scene.add({ type: 'Poi', location: [-5, 0, 0] });
    viewer.motion.moveAlongPath({ entity: poi, path, time: 1.2 });
    await wait(1600);
    const pathEvents = (window as W).motionEvents!.filter(event => event.passedPointIndex !== undefined).map(event => event.passedPointIndex);
    const ended = (window as W).motionEvents!.some(event => event.kind === 'ended:path');
    const poiLocation = poi.getLocation();

    const [a, b] = viewer.scene.getByCustomId(['device-0001', 'device-0003']);
    const bStart = b.getLocation();
    viewer.motion.playLocation({ entity: a, locations: [[-3.5, 0, 0], [-3.5, 0, 6]], duration: 2 });
    viewer.motion.playLocation({ entity: b, locations: [[3.5, 0, 0], [3.5, 0, 6]], duration: 2 });
    await wait(600);
    viewer.motion.update('location', { entity: a, state: 'Paused' });
    const pausedAt = viewer.scene.getBoundingBox([a])[0].center[2];
    await wait(400);
    const stillPaused = Math.abs(viewer.scene.getBoundingBox([a])[0].center[2] - pausedAt) < 1e-6;
    await viewer.motion.stop(a);
    await viewer.motion.stop(b, undefined, { restore: true });
    await wait(100);
    return {
      pathEvents, ended, poiLocation, stillPaused, aKept: a.getLocation()[2], bRestored: b.getLocation(), bStart,
      bRendered: viewer.scene.getBoundingBox([b])[0].center[2], running: viewer.motion.list().length,
    };
  });
  expect(new Set(result.pathEvents)).toEqual(new Set([0, 1]));
  expect(result.ended).toBe(true);
  expect(result.poiLocation).toEqual([0, 0, 4]);
  expect(result.stillPaused).toBe(true);
  expect(result.aKept).toBeGreaterThan(0.5);
  expect(result.bRestored).toEqual(result.bStart);
  expect(Math.abs(result.bRendered - result.bStart[2])).toBeLessThan(0.6);
  expect(result.running).toBe(0);
});

test('Esc and explicit exit APIs leave gizmo, box select and measuring; self-rotation and follow stop', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.__twinDebug!.getViewer()!.authoring.attachGizmo('device-0002', 'rotate'));
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.authoring.getGizmo())).toEqual({ entityId: 'device-0002', mode: 'rotate' });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.authoring.getGizmo())).toBeNull();

  await page.evaluate(() => { (window as W).boxPending = window.__twinDebug!.getViewer()!.picking.startBoxSelect().catch(error => error.code); });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as W).boxPending)).toBe('E_OPERATION_CANCELLED');

  await page.evaluate(() => window.__twinDebug!.getViewer()!.measurements.start());
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__twinDebug!.getViewer()!.measurements.isActive())).toBe(false);

  const rotation = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    viewer.camera.toggleSelfRotate(true, { speed: 90 });
    const start = viewer.camera.getPose().position;
    await new Promise(resolve => setTimeout(resolve, 600));
    const moved = viewer.camera.getPose().position;
    viewer.camera.toggleSelfRotate(false);
    const stopped = viewer.camera.getPose().position;
    await new Promise(resolve => setTimeout(resolve, 400));
    return { moved: Math.hypot(...moved.map((v, i) => v - start[i])), drift: Math.hypot(...viewer.camera.getPose().position.map((v, i) => v - stopped[i])), on: viewer.camera.isSelfRotating() };
  });
  expect(rotation.moved).toBeGreaterThan(0.5);
  expect(rotation.drift).toBeLessThan(0.3);
  expect(rotation.on).toBe(false);

  const follow = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const [device] = viewer.scene.getByCustomId(['device-0003']);
    await viewer.camera.follow(device, { durationMs: 0 });
    const before = viewer.camera.getPose().target;
    await device.setLocation([3.5, 0, 4]);
    await new Promise(resolve => setTimeout(resolve, 150));
    const after = viewer.camera.getPose().target;
    viewer.camera.stopFollow();
    await device.setLocation([3.5, 0, 0]);
    await new Promise(resolve => setTimeout(resolve, 150));
    return { followedDz: after[2] - before[2], afterStop: viewer.camera.getPose().target[2] - after[2], state: viewer.camera.getFollow() };
  });
  expect(follow.followedDz).toBeCloseTo(4, 1);
  expect(Math.abs(follow.afterStop)).toBeLessThan(0.01);
  expect(follow.state).toBeNull();
});

test('API doc dialog explains the current example and every public method is documented', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(() => window.__twinDebug!.undocumented())).toEqual([]);
  expect(await page.evaluate(() => window.__twinDebug!.examplesWithoutDocs())).toEqual([]);
  await page.getByTestId('example-operate.gizmo').click();
  await page.getByTestId('api-doc').click();
  const dialog = page.getByTestId('api-doc-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('api-doc-detail')).toContainText('attachGizmo');
  await expect(page.getByTestId('api-doc-exit')).toContainText('detachGizmo');
  await expect(dialog).toContainText('translate / rotate / scale');
  await page.getByTestId('api-doc-all').click();
  await page.getByTestId('api-doc-search').fill('SetSkylightTime');
  await page.getByTestId('api-doc-environment.setSkylightTime').click();
  await expect(page.getByTestId('api-doc-detail')).toContainText('00:00–23:59');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

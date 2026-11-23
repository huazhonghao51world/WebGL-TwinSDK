import { test, expect, type Page } from '@playwright/test';
import type {} from '../../apps/debug/src/env.d';

const debug = 'http://127.0.0.1:5288';
type Vec = [number, number, number];
async function open(page: Page) {
  await page.goto(`${debug}/?case=pump`);
  const input = page.getByLabel('用户名');
  if (await input.isVisible()) {
    await input.fill('admin');
    await page.getByLabel('密码', { exact: true }).fill(process.env.TWIN_E2E_ADMIN!);
    await page.getByRole('button', { name: '登录', exact: true }).click();
  }
  await expect.poll(() => page.evaluate(() => window.__twinDebug?.isReady() ?? false)).toBe(true);
}
async function walk(page: Page, key: string, ms: number) {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
  await page.waitForTimeout(100);
}
const mode = (page: Page) => page.evaluate(() => window.__twinDebug!.getViewer()!.camera.getMode());

test('FPS: walk with WASD, look by dragging, collision blocks walking into models', async ({ page }) => {
  await open(page);
  const host = page.getByTestId('canvas-host');
  const box = (await host.boundingBox())!;
  const entered = await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.setMode({ mode: 'FPS', durationMs: 0, location: [0, 0, 12], rotation: { pitch: 0, yaw: 0 } }));
  expect(entered.mode).toBe('FPS');
  expect(entered.location[1]).toBeGreaterThan(1.5);
  await page.mouse.click(box.x + 5, box.y + 5);

  const start = (await mode(page)).location;
  await walk(page, 'KeyW', 600);
  const forward = (await mode(page)).location;
  expect(start[2] - forward[2]).toBeGreaterThan(0.8);
  expect(Math.abs(forward[0] - start[0])).toBeLessThan(0.2);

  const yaw = (await mode(page)).rotation.yaw;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  expect(Math.abs((await mode(page)).rotation.yaw - yaw)).toBeGreaterThan(10);

  // Same walk toward the scene centre without and with pawn collision.
  const run = async (collision: boolean) => {
    await page.evaluate(async on => {
      const viewer = window.__twinDebug!.getViewer()!;
      viewer.camera.setCollision(on ? { mode: 'profile', collisionProfile: 'pawn' } : { mode: 'none' });
      await viewer.camera.setMode({ mode: 'FPS', durationMs: 0, location: [0, 0, 8], rotation: { pitch: 0, yaw: 0 } });
    }, collision);
    await walk(page, 'KeyW', 4000);
    return (await mode(page)).location;
  };
  const free = await run(false);
  const blocked = await run(true);
  expect(free[2]).toBeLessThan(0);
  expect(blocked[2]).toBeGreaterThan(free[2] + 0.5);

  await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.setMode({ mode: 'RTS', durationMs: 0 }));
  expect((await mode(page)).mode).toBe('RTS');
});

test('TPS shows an avatar, moves it with keys and returns to RTS orbiting it', async ({ page }) => {
  await open(page);
  const box = (await page.getByTestId('canvas-host').boundingBox())!;
  const before = await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.setMode({ mode: 'TPS', durationMs: 0, location: [6, 0, 6], rotation: { yaw: 90 } }));
  expect(before.mode).toBe('TPS');
  await page.mouse.click(box.x + 5, box.y + 5);
  await walk(page, 'KeyW', 600);
  const after = await mode(page);
  expect(before.location[0] - after.location[0]).toBeGreaterThan(0.8);
  const pose = await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.getPose());
  const distance = Math.hypot(...(pose.position as Vec).map((value, index) => value - (after.location as Vec)[index]));
  expect(distance).toBeGreaterThan(1);
  expect(distance).toBeLessThan(8);
  await expect(page.evaluate(() => window.__twinDebug!.getViewer()!.camera.toggleSelfRotate(true))).rejects.toThrow(/RTS/);
  const rts = await page.evaluate(() => window.__twinDebug!.getViewer()!.camera.setMode('RTS'));
  expect(rts.mode).toBe('RTS');
});

test('collision bounds, height limit, ground adaption and validation', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const viewer = window.__twinDebug!.getViewer()!;
    const errors: string[] = [];
    try { viewer.camera.setCollision({ mode: 'bounds' }); } catch (error) { errors.push((error as { code: string }).code); }
    try { await viewer.camera.setMode({ mode: 'Drone_01' as 'RTS' }); } catch (error) { errors.push((error as { code: string }).code); }
    try { viewer.camera.setGroundAdaption({ mode: 'fly' as 'none' }); } catch (error) { errors.push((error as { code: string }).code); }
    const merged = viewer.camera.setCollision({ mode: 'bounds', customPoints: [[-5, 2, -5], [5, 2, -5], [5, 10, 5], [-5, 10, 5]], useHeightLimit: true });
    viewer.camera.showCollisionBounds(true);
    await viewer.camera.flyTo({ id: 'far', name: 'far', position: [40, 30, 40], target: [0, 0, 0] }, 0);
    await new Promise(resolve => setTimeout(resolve, 200));
    const clamped = viewer.camera.getPose().position;
    viewer.camera.resetCollision();
    viewer.camera.showCollisionBounds(false);
    viewer.camera.setGroundAdaption({ mode: 'avoid' });
    await viewer.camera.flyTo({ id: 'low', name: 'low', position: [20, -5, 20], target: [0, 0, 0] }, 0);
    await new Promise(resolve => setTimeout(resolve, 200));
    const avoided = viewer.camera.getPose().position;
    viewer.camera.setGroundAdaption({ mode: 'none' });
    await viewer.camera.flyTo({ id: 'low2', name: 'low2', position: [20, -5, 21], target: [0, 0, 0] }, 0);
    await new Promise(resolve => setTimeout(resolve, 200));
    const underground = viewer.camera.getPose().position;
    viewer.camera.setGroundAdaption({ mode: 'avoid' });
    return { errors, merged, clamped, avoided, underground, collision: viewer.camera.getCollision(), bounds: viewer.camera.isCollisionBoundsVisible() };
  });
  expect(result.errors).toEqual(['E_INVALID_ARGUMENT', 'E_INVALID_ARGUMENT', 'E_INVALID_ARGUMENT']);
  expect(result.merged.collisionProfile).toBe('noCollision');
  expect(result.clamped[0]).toBeLessThanOrEqual(5.001);
  expect(result.clamped[2]).toBeLessThanOrEqual(5.001);
  expect(result.clamped[1]).toBeLessThanOrEqual(10.001);
  expect(result.avoided[1]).toBeGreaterThanOrEqual(0.29);
  expect(result.underground[1]).toBeLessThan(0);
  expect(result.collision.mode).toBe('none');
  expect(result.bounds).toBe(false);
});

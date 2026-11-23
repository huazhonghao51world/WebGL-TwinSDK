import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AssetMetadata, CustomApiBinding, CustomFeatureMeta } from '@twin/contracts';
import type { TwinViewer } from '@twin/runtime';
import { createCustomApi, customApiCatalog, defineCustomApi, CUSTOM_APIS } from '../packages/custom-sdk/src/index.js';
import { PlatformStore } from '../services/platform/src/store.js';
import { createFixture } from '../services/platform/src/fixtures.js';
import { createPlatformApp } from '../services/platform/src/app.js';
import { platformAccounts } from '../services/platform/src/auth.js';
import { DeliveryService } from '../services/platform/src/delivery.js';
import { documentFor } from './support.js';

let fixture: { bytes: Uint8Array; metadata: AssetMetadata };
let directory: string;
let store: PlatformStore;
const meta = (version: number): CustomFeatureMeta => ({
  featureId: 'test.sum', version, name: 'sum', title: `求和 v${version}`, description: '', category: '通用', returns: '',
  params: [], originSceneIds: ['case-a'], source: 'test', changelog: '',
});
beforeAll(async () => { fixture = await createFixture('pump'); });
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'twin-custom-api-')); store = new PlatformStore(directory, () => [meta(1), meta(2)]); });
afterEach(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });

async function scene(sceneId: string) {
  if (!store.assets().length) {
    await store.importAsset(fixture.bytes, fixture.metadata, 'test');
    await store.processNextJob();
  }
  store.createScene({ ...documentFor(store.assets()[0]), sceneId }, 'test');
}

describe('customApi bindings per case version (implementations live in @twin/custom-sdk)', () => {
  it('lists the code catalog, freezes bindings into releases and tracks reuse across cases', async () => {
    await scene('case-a');
    await scene('case-b');
    store.setCustomApis('case-a', [{ name: 'sum', featureId: 'test.sum', version: 1 }], 'alice');
    const r1 = await store.publish('case-a', 1, 'alice');
    expect(r1.customApis).toEqual([{ name: 'sum', featureId: 'test.sum', version: 1 }]);
    store.setCustomApis('case-a', [{ name: 'sum', featureId: 'test.sum', version: 2 }], 'alice');
    expect((await store.customApisAt('case-a', 'published')).definitions[0]).toMatchObject({ version: 1, title: '求和 v1' });
    expect((await store.customApisAt('case-a', 'draft')).definitions[0].version).toBe(2);
    store.setCustomApis('case-b', [{ name: 'add', featureId: 'test.sum', version: 2 }], 'carol');
    const [entry] = store.featureLibrary();
    expect(entry.latest.version).toBe(2);
    expect(entry.versions.map(item => item.version)).toEqual([2, 1]);
    expect(entry.usedBy.map(item => `${item.sceneId}:${item.name}@${item.version}`).sort()).toEqual(['case-a:sum@2', 'case-b:add@2']);
    expect(store.summaries().find(item => item.sceneId === 'case-b')?.customApiCount).toBe(1);
    expect(() => store.setCustomApis('case-b', [{ name: 'x', featureId: 'test.sum', version: 9 }], 'c')).toThrow(expect.objectContaining({ code: 'E_NOT_FOUND' }));
    expect(() => store.setCustomApis('case-b', [{ name: 'x', featureId: 'test.sum', version: 1 }, { name: 'x', featureId: 'test.sum', version: 2 }], 'c')).toThrow(expect.objectContaining({ code: 'E_INVALID_ARGUMENT' }));
  });

  it('delivers the frozen bindings of the published version and exposes no authoring endpoint', async () => {
    await scene('case-a');
    const delivery = new DeliveryService([], 'test-secret');
    const app = createPlatformApp(store, platformAccounts(), { delivery });
    try {
      const login = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'admin123' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0];
      expect((await app.inject({ method: 'GET', url: '/api/custom-features', headers: { cookie } })).json()).toHaveLength(1);
      expect((await app.inject({ method: 'POST', url: '/api/custom-features', headers: { cookie }, payload: {} })).statusCode).toBe(404);
      const bound = await app.inject({ method: 'PUT', url: '/api/scenes/case-a/custom-apis', headers: { cookie }, payload: { bindings: [{ name: 'sum', featureId: 'test.sum', version: 1 }] } });
      expect(bound.json().definitions[0]).toMatchObject({ name: 'sum', featureName: 'sum', version: 1 });
      await app.inject({ method: 'POST', url: '/api/scenes/case-a/releases', headers: { cookie, 'if-match': '"1"' }, payload: {} });
      const token = (await app.inject({ method: 'POST', url: '/api/delivery/token', payload: { code: delivery.list()[0].code } })).json().token;
      const served = (await app.inject({ method: 'GET', url: '/api/delivery/custom-apis', headers: { authorization: `Bearer ${token}` } })).json();
      expect(served.bindings).toEqual([{ name: 'sum', featureId: 'test.sum', version: 1 }]);
    } finally { await app.close(); }
  });
});

describe('customApi packages (scene-side bundles)', () => {
  const code = 'const THREE = globalThis.__TWIN_THREE__;\nexport const functions = [{ name: "ping", version: 1, run: ({ params }) => ({ pong: params.value }) }];\n';
  const manifest = (body: string, patch: Record<string, unknown> = {}) => ({
    schema: 'twin-custom-api-package/1', packageId: 'demo-kit', version: '1.0.0', title: 'Demo', entry: 'index.js',
    sha256: createHash('sha256').update(body).digest('hex'),
    functions: [{ name: 'ping', version: 1, title: 'Ping', params: [{ name: 'value', type: 'number', required: true }] }], ...patch,
  });
  it('stores a verified package, exposes its functions in the library and serves it only for releases using it', async () => {
    await scene('case-a');
    const stored = await store.uploadCustomApiPackage({ sceneId: 'case-a', manifest: manifest(code), code }, 'alice');
    expect(stored).toMatchObject({ packageId: 'demo-kit', version: '1.0.0', sceneId: 'case-a', warnings: [] });
    expect(await store.uploadCustomApiPackage({ sceneId: 'case-a', manifest: manifest(code), code }, 'alice')).toEqual(stored);
    const entry = store.featureLibrary().find(item => item.latest.featureId === 'demo-kit.ping')!;
    expect(entry.latest).toMatchObject({ origin: 'package', originSceneIds: ['case-a'], package: { packageId: 'demo-kit', hash: stored.hash } });
    expect((await store.blobs.read(stored.hash)).toString('utf8')).toBe(code);
    // Same function version with different code from another package must not shadow it.
    const changed = code.replace('pong', 'pang');
    await expect(store.uploadCustomApiPackage({ sceneId: null, manifest: manifest(changed, { packageId: 'other-kit', functions: [{ featureId: 'demo-kit.ping', name: 'ping', version: 1, title: 'Ping' }] }), code: changed }, 'alice')).rejects.toMatchObject({ code: 'E_REVISION_CONFLICT' });
    await expect(store.uploadCustomApiPackage({ sceneId: null, manifest: manifest(code, { sha256: 'a'.repeat(64) }), code }, 'alice')).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
    const bare = `import * as THREE from "three";\n${code}`;
    await expect(store.uploadCustomApiPackage({ sceneId: null, manifest: manifest(bare, { packageId: 'bare-kit' }), code: bare }, 'alice')).rejects.toMatchObject({ code: 'E_UNSUPPORTED_ASSET' });
    const loop = `renderer.setAnimationLoop(() => {});\n${code}`;
    await expect(store.uploadCustomApiPackage({ sceneId: null, manifest: manifest(loop, { packageId: 'loop-kit' }), code: loop }, 'alice')).rejects.toMatchObject({ code: 'E_UNSUPPORTED_ASSET' });

    store.setCustomApis('case-a', [{ name: 'ping', featureId: 'demo-kit.ping', version: 1 }], 'alice');
    await store.publish('case-a', 1, 'alice');
    expect([...await store.releasePackageHashes('case-a')]).toEqual([stored.hash]);
    expect((await store.customApisAt('case-a', 'published')).definitions[0]).toMatchObject({ name: 'ping', origin: 'package', package: { hash: stored.hash } });
    expect(store.customApis('case-a')[0].packageHash).toBe(stored.hash);

    // A newer version of the same package may re-ship ping@1; the published case stays on the package it was bound to.
    const next = `${code}// 1.1.0\n`;
    const newer = await store.uploadCustomApiPackage({ sceneId: 'case-a', manifest: manifest(next, { version: '1.1.0' }), code: next }, 'alice');
    expect(store.featureLibrary().find(item => item.latest.featureId === 'demo-kit.ping')!.latest.package!.hash).toBe(newer.hash);
    expect([...await store.releasePackageHashes('case-a')]).toEqual([stored.hash]);
    store.setCustomApis('case-a', [{ name: 'ping', featureId: 'demo-kit.ping', version: 1 }], 'alice');
    expect(store.customApis('case-a')[0].packageHash).toBe(newer.hash);
  });
});

describe('@twin/custom-sdk runtime', () => {
  const viewer = { id: 'viewer' } as unknown as TwinViewer;
  const sum = defineCustomApi<{ a: number; b: number }>({ ...meta(1), params: [{ name: 'a', type: 'number', required: true, description: '' }, { name: 'b', type: 'number', required: false, description: '', default: 1 }] },
    ({ params }) => params.a + params.b);
  const twice = defineCustomApi<{ a: number }>({ ...meta(1), featureId: 'test.twice', name: 'twice', params: [{ name: 'a', type: 'number', required: true, description: '' }] },
    async ({ params, api, viewer: target }) => (await api.call<number>('plus', { a: params.a, b: params.a })) + ((target as unknown as { id: string }).id === 'viewer' ? 0 : 1));
  const impls = new Map<string, unknown>([['test.sum@1', sum], ['test.twice@1', twice]]);
  const bindings: CustomApiBinding[] = [{ name: 'plus', featureId: 'test.sum', version: 1 }, { name: 'twice', featureId: 'test.twice', version: 1 }, { name: 'gone', featureId: 'test.gone', version: 3 }];
  it('binds call names to code implementations, validates parameters and composes', async () => {
    const api = createCustomApi(viewer, bindings, { resolve: (id, version) => impls.get(`${id}@${version}`) as never });
    expect(api.list().map(item => `${item.name}->${item.featureName}`)).toEqual(['plus->sum', 'twice->twice']);
    expect(await api.call('plus', { a: 2 })).toBe(3);
    expect(await api.fn.twice({ a: 4 })).toBe(8);
    await expect(api.call('plus', {})).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
    await expect(api.call('plus', { a: '1' })).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
    await expect(api.call('plus', { a: 1, c: 2 })).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
    await expect(api.call('missing')).rejects.toMatchObject({ code: 'E_NOT_FOUND' });
    await expect(api.call('gone')).rejects.toMatchObject({ code: 'E_CAPABILITY_UNAVAILABLE' });
  });
  it('ships a valid registry with unique function versions', () => {
    const catalog = customApiCatalog();
    expect(catalog.length).toBe(CUSTOM_APIS.length);
    expect(new Set(catalog.map(item => `${item.featureId}@${item.version}`)).size).toBe(catalog.length);
    expect(catalog.map(item => item.featureId)).toContain('pump.focus-device');
  });
});

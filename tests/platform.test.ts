import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { type AssetMetadata, type AssetVersion, TwinError } from '@twin/contracts';
import { PlatformStore } from '../services/platform/src/store.js';
import { createFixture } from '../services/platform/src/fixtures.js';
import { createPlatformApp } from '../services/platform/src/app.js';
import { platformAccounts } from '../services/platform/src/auth.js';
import { DeliveryService } from '../services/platform/src/delivery.js';
import { LocalFileService } from '../services/platform/src/files.js';
import { decodeVolume } from '../packages/runtime/src/vtk/volume';
import { accountsOf, documentFor } from './support.js';

let fixture: { bytes: Uint8Array; metadata: AssetMetadata };
let directory: string;
let store: PlatformStore;
beforeAll(async () => { fixture = await createFixture('pump'); });
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'twin-p0-test-')); store = new PlatformStore(directory); });
afterEach(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });

async function readyAsset(): Promise<AssetVersion> {
  const job = await store.importAsset(fixture.bytes, fixture.metadata, 'test');
  await store.processNextJob();
  expect(store.job(job.id).status).toBe('ready');
  return store.assets()[0];
}

describe('persistent asset and scene lifecycle', () => {
  it('generates node and animation metadata, retains the source, and persists the published asset', async () => {
    const options = { mode: 'auto', assetId: 'real-model', name: 'Real model', sourceFormat: 'glb', licenseAcknowledged: true };
    const job = await store.importAsset(fixture.bytes, options, 'test', { bytes: fixture.bytes, filename: 'model.glb' });
    await store.processNextJob();
    expect(store.job(job.id).status).toBe('ready');
    const asset = store.assets()[0];
    expect(asset.metadata.nodes.length).toBeGreaterThan(0);
    expect(asset.metadata.nodes.every(node => Number.isInteger(node.nodeIndex))).toBe(true);
    expect(asset.metadata.clips).toEqual(fixture.metadata.clips);
    expect(asset.source).toMatchObject({ format: 'glb', filename: 'model.glb', originalHash: job.sourceHash });
    expect(asset.report.synthetic).toBe(false);
    store.createScene(documentFor(asset), 'test');
    const release = await store.publish('test-scene', 1, 'test');
    store.close();
    store = new PlatformStore(directory);
    expect(store.asset(asset.assetId, asset.assetRevision)).toEqual(asset);
    expect(await store.release('test-scene')).toEqual(release);
  });
  it('requires authorization acknowledgement and an FBX original for automatic imports', async () => {
    const options = { mode: 'auto', assetId: 'real-model', name: 'Real model', sourceFormat: 'fbx', licenseAcknowledged: true };
    await expect(store.importAsset(fixture.bytes, options, 'test')).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
    await expect(store.importAsset(fixture.bytes, { ...options, sourceFormat: 'glb', licenseAcknowledged: false }, 'test')).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
    expect(store.jobs()).toHaveLength(0);
  });
  it('keeps automatic malformed input failed across retries without producing an asset', async () => {
    const job = await store.importAsset(new Uint8Array([1, 2, 3]), {
      mode: 'auto', assetId: 'broken-auto', name: 'Broken', sourceFormat: 'glb', licenseAcknowledged: true,
    }, 'test');
    await store.processNextJob();
    expect(store.job(job.id).status).toBe('failed');
    store.retryJob(job.id, 'test');
    await store.processNextJob();
    expect(store.job(job.id)).toMatchObject({ status: 'failed', attempts: 2 });
    expect(store.assets()).toHaveLength(0);
  });
  it('imports through a durable job and normalizes stable node indices', async () => {
    const job = await store.importAsset(fixture.bytes, fixture.metadata, 'test');
    expect(job.status).toBe('queued');
    const duplicate = await store.importAsset(fixture.bytes, fixture.metadata, 'test');
    expect(duplicate.id).toBe(job.id);
    await store.processNextJob();
    const asset = store.assets()[0];
    expect(asset.report).toMatchObject({ synthetic: true, mappedNodes: fixture.metadata.nodes.length, animations: ['RotorCycle'] });
    expect(asset.metadata.nodes.every(node => Number.isInteger(node.nodeIndex))).toBe(true);
    expect(store.mayReadAsset(asset.assetId, asset.assetRevision)).toBe(false);
    expect(Buffer.from(await store.blobs.read(asset.contentHash))).toEqual(Buffer.from(fixture.bytes));
  });
  it('marks unsupported source files as failed, never as empty successful models', async () => {
    const job = await store.importAsset(new Uint8Array([1, 2, 3, 4]), fixture.metadata, 'test');
    await store.processNextJob();
    expect(store.job(job.id)).toMatchObject({ status: 'failed', error: { code: 'E_UNSUPPORTED_ASSET' } });
    expect(store.assets()).toHaveLength(0);
  });
  it('rejects source-to-metadata mismatches', async () => {
    const metadata = structuredClone(fixture.metadata);
    metadata.nodes[1].nodeName = 'missing-node';
    const job = await store.importAsset(fixture.bytes, metadata, 'test');
    await store.processNextJob();
    expect(store.job(job.id).status).toBe('failed');
  });
  it('uses Khronos validation to block invalid primitive material references', async () => {
    const original = Buffer.from(fixture.bytes);
    const oldJsonLength = original.readUInt32LE(12);
    const gltf = JSON.parse(original.subarray(20, 20 + oldJsonLength).toString('utf8'));
    gltf.meshes[0].primitives[0].material = 99999;
    const json = Buffer.from(JSON.stringify(gltf));
    const paddedLength = Math.ceil(json.length / 4) * 4;
    const binaryChunk = original.subarray(20 + oldJsonLength);
    const malformed = Buffer.alloc(20 + paddedLength + binaryChunk.length);
    original.copy(malformed, 0, 0, 12);
    malformed.writeUInt32LE(malformed.length, 8);
    malformed.writeUInt32LE(paddedLength, 12);
    malformed.writeUInt32LE(0x4e4f534a, 16);
    malformed.fill(0x20, 20, 20 + paddedLength);
    json.copy(malformed, 20);
    binaryChunk.copy(malformed, 20 + paddedLength);
    const job = await store.importAsset(malformed, fixture.metadata, 'test');
    await store.processNextJob();
    expect(store.job(job.id)).toMatchObject({ status: 'failed', error: { code: 'E_UNSUPPORTED_ASSET', message: expect.stringContaining('Khronos') } });
    expect(store.assets()).toHaveLength(0);
  });
  it('enforces optimistic locking and persists immutable releases across store restarts', async () => {
    const asset = await readyAsset();
    const draft = store.createScene(documentFor(asset), 'test');
    const changed = structuredClone(draft.document);
    changed.name = 'Version two';
    const saved = store.saveDraft(changed.sceneId, changed, 1, 'test');
    expect(() => store.saveDraft(changed.sceneId, draft.document, 1, 'test')).toThrow(TwinError);
    await expect(store.publish(changed.sceneId, 1, 'test')).rejects.toMatchObject({ code: 'E_REVISION_CONFLICT' });
    const published = await store.publish(changed.sceneId, saved.version, 'test');
    expect(store.mayReadAsset(asset.assetId, asset.assetRevision)).toBe(true);
    store.close();
    store = new PlatformStore(directory);
    const loaded = await store.release(changed.sceneId);
    expect(loaded).toEqual(published);
    expect(loaded.document.name).toBe('Version two');
    expect(loaded.document.sceneRevision).toBe(published.revision);
  });
  it('blocks references to missing asset versions and leaves the published pointer unchanged', async () => {
    const asset = await readyAsset();
    const first = store.createScene(documentFor(asset), 'test');
    const published = await store.publish(first.document.sceneId, 1, 'test');
    const invalid = structuredClone(first.document);
    invalid.assets.push({ assetId: 'ghost', assetRevision: 'ghost-1', contentHash: 'c'.repeat(64), metadataHash: 'd'.repeat(64) });
    invalid.entities.push({ ...invalid.entities[0], entityId: 'ghost-001', name: 'Ghost', businessId: 'ghost-001', assetRef: { assetId: 'ghost', assetRevision: 'ghost-1' } });
    const saved = store.saveDraft(invalid.sceneId, invalid, 1, 'test');
    await expect(store.publish(invalid.sceneId, saved.version, 'test')).rejects.toMatchObject({ code: expect.stringMatching(/^E_(INVALID_ARGUMENT|NOT_FOUND)$/) });
    expect((await store.release(invalid.sceneId)).revision).toBe(published.revision);
    expect(store.releases(invalid.sceneId)).toHaveLength(1);
  });
  it('rolls back atomically and rejects a stale published pointer', async () => {
    const asset = await readyAsset();
    const draft = store.createScene(documentFor(asset), 'test');
    const first = await store.publish(draft.document.sceneId, 1, 'test');
    const next = { ...draft.document, name: 'Second release' };
    const saved = store.saveDraft(next.sceneId, next, 1, 'test');
    const second = await store.publish(next.sceneId, saved.version, 'test');
    await expect(store.rollback(next.sceneId, first.revision, first.revision, 'test')).rejects.toMatchObject({ code: 'E_REVISION_CONFLICT' });
    await store.rollback(next.sceneId, first.revision, second.revision, 'test');
    expect(await store.release(next.sceneId)).toEqual(first);
  });
  it('detects missing/corrupted content instead of falling back to the database copy', async () => {
    const asset = await readyAsset();
    store.createScene(documentFor(asset), 'test');
    const release = await store.publish('test-scene', 1, 'test');
    await writeFile(path.join(directory, 'objects', release.manifestHash), 'corrupt');
    await expect(store.release('test-scene')).rejects.toMatchObject({ code: 'E_STORAGE' });
  });
});

describe('HTTP role and contract boundaries', () => {
  it('builds, caches and serves Vtk volume payloads', async () => {
    const root = path.join(directory, 'sim');
    await mkdir(root);
    await copyFile(path.resolve('tests/fixtures/vtk/bracket_stress.vtk'), path.join(root, 'a.vtk'));
    const app = createPlatformApp(store, platformAccounts());
    try {
      const login = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'admin123' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0];
      const url = `/api/vtk/volume?points=1000&url=${encodeURIComponent(`file:///${path.join(root, 'a.vtk').replace(/\\/g, '/')}`)}`;
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
      const first = await app.inject({ method: 'GET', url, headers: { cookie } });
      expect(first.statusCode).toBe(200);
      const volume = decodeVolume(first.rawPayload);
      expect(volume.samples).toBe(2113);
      expect(volume.count).toBeLessThanOrEqual(1000);
      expect((await readdir(path.join(directory, 'vtk-cache'))).filter(name => name.endsWith('.bin'))).toHaveLength(1);
      const cached = await app.inject({ method: 'GET', url, headers: { cookie } });
      expect(Buffer.compare(cached.rawPayload, first.rawPayload)).toBe(0);
      const relative = await app.inject({ method: 'GET', url: '/api/vtk/volume?url=a.vtk', headers: { cookie } });
      expect(relative.statusCode).toBe(400);
      const missing = await app.inject({ method: 'GET', url: `/api/vtk/volume?url=${encodeURIComponent(`file:///${root.replace(/\\/g, '/')}/none.vtk`)}`, headers: { cookie } });
      expect(missing.statusCode).toBe(404);
    } finally { await app.close(); }
  });
  it('serves local files for Vtk sources (all paths by default, whitelist when configured) with Range support and rejects escapes', async () => {
    const root = path.join(directory, 'sim');
    const outside = path.join(directory, 'secret');
    await mkdir(root); await mkdir(outside);
    await writeFile(path.join(root, 'a.vtk'), '0123456789');
    await writeFile(path.join(outside, 'b.txt'), 'secret');
    await symlink(outside, path.join(root, 'link'), 'junction');
    const disabled = createPlatformApp(store, platformAccounts());
    const app = createPlatformApp(store, platformAccounts(), { files: new LocalFileService([root]) });
    try {
      const login = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'admin123' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0];
      const get = (target: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api/files?path=${encodeURIComponent(target)}`, headers: { cookie, ...headers } });
      expect((await app.inject({ method: 'GET', url: `/api/files?path=${encodeURIComponent(path.join(root, 'a.vtk'))}` })).statusCode).toBe(401);
      const full = await get(path.join(root, 'a.vtk'));
      expect(full.statusCode).toBe(200);
      expect(full.body).toBe('0123456789');
      const part = await get(path.join(root, 'a.vtk'), { range: 'bytes=2-4' });
      expect(part.statusCode).toBe(206);
      expect(part.body).toBe('234');
      expect(part.headers['content-range']).toBe('bytes 2-4/10');
      expect((await get(path.join(root, '..', 'secret', 'b.txt'))).statusCode).toBe(403);
      expect((await get(path.join(root, 'link', 'b.txt'))).statusCode).toBe(403);
      expect((await get('a.vtk')).statusCode).toBe(400);
      expect((await get(path.join(root, 'missing.vtk'))).statusCode).toBe(404);
      const loginDisabled = await disabled.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'admin123' } });
      const off = await disabled.inject({ method: 'GET', url: `/api/files?path=${encodeURIComponent(path.join(root, 'a.vtk'))}`, headers: { cookie: String(loginDisabled.headers['set-cookie']).split(';')[0] } });
      expect(off.statusCode).toBe(200);
    } finally { await app.close(); await disabled.close(); }
  });
  it('logs in with the built-in admin account and rejects wrong passwords', async () => {
    const app = createPlatformApp(store, platformAccounts());
    try {
      const wrong = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'nope' } });
      expect(wrong.statusCode).toBe(401);
      const ok = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'admin123' } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ role: 'admin', username: 'admin' });
      const cookie = String(ok.headers['set-cookie']).split(';')[0];
      expect((await app.inject({ method: 'GET', url: '/api/session', headers: { cookie } })).json()).toMatchObject({ username: 'admin' });
    } finally { await app.close(); }
  });
  it('accepts automatic multipart upload with an original and rejects oversized metadata', async () => {
    const keys = { admin: randomBytes(24).toString('hex'), editor: randomBytes(24).toString('hex'), viewer: randomBytes(24).toString('hex') };
    const app = createPlatformApp(store, accountsOf(keys));
    try {
      const login = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'editor', password: keys.editor } });
      const cookie = String(login.headers['set-cookie']).split(';')[0];
      const form = new FormData();
      const blob = new Blob([Buffer.from(fixture.bytes)]);
      form.append('model', blob, 'model.glb');
      form.append('original', blob, 'source.glb');
      form.append('metadata', JSON.stringify({ mode: 'auto', assetId: 'http-auto', name: 'HTTP model', sourceFormat: 'glb', licenseAcknowledged: true }));
      const request = new Request('http://localhost', { method: 'POST', body: form });
      const response = await app.inject({ method: 'POST', url: '/api/assets/import', headers: { cookie, 'content-type': request.headers.get('content-type')! }, payload: Buffer.from(await request.arrayBuffer()) });
      expect(response.statusCode).toBe(202);
      await store.processNextJob();
      expect(store.job(response.json().id).status).toBe('ready');
      const invalid = new FormData();
      invalid.append('model', blob, 'model.glb');
      invalid.append('metadata', ' '.repeat(4 * 1024 * 1024 + 1));
      const bad = new Request('http://localhost', { method: 'POST', body: invalid });
      const rejected = await app.inject({ method: 'POST', url: '/api/assets/import', headers: { cookie, 'content-type': bad.headers.get('content-type')! }, payload: Buffer.from(await bad.arrayBuffer()) });
      expect(rejected.statusCode).toBe(400);
    } finally { await app.close(); }
  });
  it('requires login, forbids viewer writes and returns actionable conflicts', async () => {
    const keys = { admin: randomBytes(24).toString('hex'), editor: randomBytes(24).toString('hex'), viewer: randomBytes(24).toString('hex') };
    const app = createPlatformApp(store, accountsOf(keys));
    try {
      expect((await app.inject({ method: 'GET', url: '/api/scenes' })).statusCode).toBe(401);
      const viewer = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'viewer', password: keys.viewer } });
      const cookie = String(viewer.headers['set-cookie']).split(';')[0];
      expect((await app.inject({ method: 'POST', url: '/api/scenes', headers: { cookie }, payload: documentFor() })).statusCode).toBe(403);
      const admin = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: keys.admin } });
      const adminCookie = String(admin.headers['set-cookie']).split(';')[0];
      const created = await app.inject({ method: 'POST', url: '/api/scenes', headers: { cookie: adminCookie }, payload: documentFor() });
      expect(created.statusCode).toBe(200);
      const conflict = await app.inject({ method: 'PATCH', url: '/api/scenes/test-scene/draft', headers: { cookie: adminCookie, 'if-match': '"999"' }, payload: documentFor() });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toMatchObject({ code: 'E_REVISION_CONFLICT', requestId: expect.any(String) });
      const crossOrigin = await app.inject({ method: 'GET', url: '/api/scenes', headers: { cookie: adminCookie, origin: 'https://example.invalid' } });
      expect(crossOrigin.statusCode).toBe(403);
    } finally { await app.close(); }
  });
});

describe('delivery code access', () => {
  const origin = 'http://10.0.0.8:3666';
  async function setup() {
    const asset = await readyAsset();
    store.createScene(documentFor(asset), 'test');
    await store.publish('test-scene', 1, 'test');
    const keys = { admin: randomBytes(24).toString('hex'), editor: randomBytes(24).toString('hex'), viewer: randomBytes(24).toString('hex') };
    const delivery = new DeliveryService([
      { code: 'TWN-TEST-0001', sceneId: 'test-scene', name: '', allowedOrigins: [origin], expiresAt: null, enabled: true },
      { code: 'TWN-TEST-OLD1', sceneId: 'test-scene', name: '', allowedOrigins: ['*'], expiresAt: '2000-01-01T00:00:00.000Z', enabled: true },
    ], 'test-secret');
    return { asset, app: createPlatformApp(store, accountsOf(keys), { delivery }) };
  }
  it('issues a persistent delivery code on first publish, lists it and rotates it', async () => {
    const asset = await readyAsset();
    store.createScene(documentFor(asset), 'test');
    const saved: string[][] = [];
    const delivery = new DeliveryService([], 'test-secret', async codes => { saved.push(codes.map(code => code.code)); });
    const app = createPlatformApp(store, platformAccounts(), { delivery });
    try {
      const login = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'admin', password: 'admin123' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0];
      expect((await app.inject({ method: 'POST', url: '/api/scenes/test-scene/delivery-codes', headers: { cookie }, payload: {} })).statusCode).toBe(400);
      const published = await app.inject({ method: 'POST', url: '/api/scenes/test-scene/releases', headers: { cookie, 'if-match': '"1"' }, payload: {} });
      expect(published.statusCode).toBe(200);
      const list = (await app.inject({ method: 'GET', url: '/api/delivery-codes', headers: { cookie } })).json();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ sceneId: 'test-scene', enabled: true, code: expect.stringMatching(/^TWN-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/) });
      expect(saved).toEqual([[list[0].code]]);
      const again = (await app.inject({ method: 'POST', url: '/api/scenes/test-scene/delivery-codes', headers: { cookie }, payload: {} })).json();
      expect(again.code).toBe(list[0].code);
      const token = await app.inject({ method: 'POST', url: '/api/delivery/token', payload: { code: list[0].code } });
      expect(token.statusCode).toBe(200);
      const rotated = (await app.inject({ method: 'POST', url: '/api/scenes/test-scene/delivery-codes', headers: { cookie }, payload: { rotate: true } })).json();
      expect(rotated.code).not.toBe(list[0].code);
      expect((await app.inject({ method: 'POST', url: '/api/delivery/token', payload: { code: list[0].code } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: '/api/delivery/token', payload: { code: rotated.code } })).statusCode).toBe(200);
    } finally { await app.close(); }
  });
  it('exchanges a code for a token from a non-loopback host and follows the current published revision', async () => {
    const { asset, app } = await setup();
    try {
      const preflight = await app.inject({ method: 'OPTIONS', url: '/api/delivery/token', headers: { origin, host: '10.0.0.2:5184', 'access-control-request-method': 'POST' } });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe(origin);
      const issued = await app.inject({ method: 'POST', url: '/api/delivery/token', headers: { origin, host: '10.0.0.2:5184' }, payload: { code: 'TWN-TEST-0001' } });
      expect(issued.statusCode).toBe(200);
      const body = issued.json();
      expect(body).toMatchObject({ sceneId: 'test-scene', token: expect.any(String), expiresAt: expect.any(Number) });
      const authorization = `Bearer ${body.token}`;
      const first = (await app.inject({ method: 'GET', url: '/api/delivery/release', headers: { origin, host: '10.0.0.2:5184', authorization } })).json();
      expect(first.revision).toBe(body.revision);
      expect(first.document.sceneRevision).toBe(body.revision);
      const object = await app.inject({ method: 'GET', url: `/api/objects/${asset.contentHash}`, headers: { origin, host: '10.0.0.2:5184', authorization } });
      expect(object.statusCode).toBe(200);
      expect(object.headers['access-control-allow-origin']).toBe(origin);
      expect(object.headers['cache-control']).toContain('immutable');
      const foreign = await app.inject({ method: 'GET', url: `/api/objects/${'0'.repeat(64)}`, headers: { origin, authorization } });
      expect(foreign.statusCode).toBe(403);

      const draft = store.draft('test-scene');
      store.saveDraft('test-scene', { ...draft.document, name: 'Test scene v2' }, draft.version, 'test');
      const second = await store.publish('test-scene', draft.version + 1, 'test');
      const status = (await app.inject({ method: 'GET', url: '/api/delivery/status', headers: { origin, authorization } })).json();
      expect(status.revision).toBe(second.revision);
      expect(status.revision).not.toBe(first.revision);
      const audit = store.auditEvents().find(event => event.action === 'delivery.token');
      expect(audit?.subject).toBe('TWN-TEST-0001:test-scene');
    } finally { await app.close(); }
  });
  it('rejects unknown, expired and wrong-origin codes and tampered tokens', async () => {
    const { app } = await setup();
    try {
      const unknown = await app.inject({ method: 'POST', url: '/api/delivery/token', headers: { origin }, payload: { code: 'TWN-NOPE-0000' } });
      expect(unknown.statusCode).toBe(403);
      expect(unknown.json().code).toBe('E_DELIVERY_INVALID');
      const expired = await app.inject({ method: 'POST', url: '/api/delivery/token', headers: { origin }, payload: { code: 'TWN-TEST-OLD1' } });
      expect(expired.json().code).toBe('E_DELIVERY_EXPIRED');
      const wrongOrigin = await app.inject({ method: 'POST', url: '/api/delivery/token', headers: { origin: 'http://evil.invalid' }, payload: { code: 'TWN-TEST-0001' } });
      expect(wrongOrigin.statusCode).toBe(403);
      const { token } = (await app.inject({ method: 'POST', url: '/api/delivery/token', headers: { origin }, payload: { code: 'TWN-TEST-0001' } })).json();
      const tampered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
      expect((await app.inject({ method: 'GET', url: '/api/delivery/status', headers: { origin, authorization: `Bearer ${tampered}` } })).json().code).toBe('E_DELIVERY_INVALID');
      expect((await app.inject({ method: 'GET', url: '/api/delivery/status', headers: { origin: 'http://evil.invalid', authorization: `Bearer ${token}` } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url: '/api/delivery/status', headers: { origin } })).statusCode).toBe(401);
      // Bearer delivery tokens never unlock cookie-only editor routes.
      expect((await app.inject({ method: 'GET', url: '/api/scenes', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    } finally { await app.close(); }
  });
});

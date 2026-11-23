import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { quaternionToEuler, readDslBundle, dslAssetMetadata, dslSceneDocument, type DslBundleFile } from '../packages/sdk/src/dsl.js';
import { PlatformStore } from '../services/platform/src/store.js';

const DEMO = path.resolve(process.env.TWIN_DSL_DEMO || path.join(__dirname, '..', '..', 'threejs-twin-research', 'demo'));

async function filesOf(directory: string, prefix = 'demo'): Promise<DslBundleFile[]> {
  const result: DslBundleFile[] = [];
  for (const name of await readdir(directory)) {
    const full = path.join(directory, name);
    if ((await stat(full)).isDirectory()) result.push(...await filesOf(full, `${prefix}/${name}`));
    else result.push({ path: `${prefix}/${name}`, file: new Blob([await readFile(full)]) });
  }
  return result;
}

describe('DSL helpers', () => {
  it('converts quaternions to XYZ euler', () => {
    expect(quaternionToEuler([0, 0, 0, 1])).toEqual([0, 0, 0]);
    const [x, y, z] = quaternionToEuler([0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    expect(x).toBeCloseTo(0); expect(y).toBeCloseTo(Math.PI / 2); expect(z).toBeCloseTo(0);
  });
  it('reports a missing scene.json instead of throwing', async () => {
    const bundle = await readDslBundle([{ path: 'x/readme.md', file: new Blob(['hi']) }]);
    expect(bundle.valid).toBe(false);
    expect(bundle.diagnostics[0].code).toBe('SCENE_NOT_FOUND');
  });
});

describe.skipIf(!existsSync(path.join(DEMO, 'scene', 'scene.json')))('real factory DSL bundle', () => {
  let directory: string;
  let store: PlatformStore;
  beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'twin-dsl-test-')); store = new PlatformStore(directory); });
  afterEach(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });

  it('validates, imports through the asset worker, creates a draft and publishes', async () => {
    const bundle = await readDslBundle(await filesOf(DEMO));
    const errors = bundle.diagnostics.filter(item => item.level === 'error');
    expect(errors).toEqual([]);
    expect(bundle.stats).toMatchObject({ models: 1, entities: 6, views: 4, bindings: 4, interactions: 6 });
    const asset = bundle.assets[0];
    expect(asset.mapping.size).toBe(asset.manifest.nodes.length);
    const metadata = dslAssetMetadata(bundle, asset);
    expect(metadata.nodes.find(node => node.nodeKey === 'twin-group-ac-e01')).toMatchObject({ name: '东侧空调机组 01', parentKey: 'factory-node-0000' });
    expect(metadata.nodes.find(node => node.nodeKey === 'factory-node-0001')?.parentKey).toBe('twin-group-ac-e01');

    const job = await store.importAsset(new Uint8Array(await asset.blob!.arrayBuffer()), metadata, 'test');
    await store.processNextJob();
    const done = store.job(job.id);
    expect(done.error).toBeUndefined();
    expect(done.status).toBe('ready');
    const version = store.asset(done.assetId, done.assetRevision!);
    expect(version.report.warnings.some(warning => warning.startsWith('Tolerated optional-extension error KHR_LIGHTS_PUNCTUAL_'))).toBe(true);
    const document = dslSceneDocument(bundle, new Map([[asset.assetRef, version]]), { sceneId: 'factory-dsl', name: '原厂房 DSL' });
    expect(document.semantics?.entities.map(entity => entity.id)).toEqual(['AC-E01', 'AC-E02', 'AC-N03', 'CV-01', 'roof-south', 'roof-north']);
    expect(document.bookmarks[0].id).toBe('overview');
    store.createScene(document, 'test');
    const release = await store.publish('factory-dsl', 1, 'test');
    expect(release.document.semantics?.source).toMatchObject({ sceneId: 'factory-internal', revision: 'r1-internal' });
    expect(store.summaries().find(scene => scene.sceneId === 'factory-dsl')).toMatchObject({ semanticCount: 6, contract: '0.1.0-draft', entityCount: 1 });
  }, 180000);

  it('rejects a semantic entity that points at an unknown node at publish time', async () => {
    const bundle = await readDslBundle(await filesOf(DEMO));
    const asset = bundle.assets[0];
    const job = await store.importAsset(new Uint8Array(await asset.blob!.arrayBuffer()), dslAssetMetadata(bundle, asset), 'test');
    await store.processNextJob();
    const done = store.job(job.id);
    const document = dslSceneDocument(bundle, new Map([[asset.assetRef, store.asset(done.assetId, done.assetRevision!)]]), { sceneId: 'factory-bad', name: 'bad' });
    document.semantics!.entities[0].ref.nodeKey = 'missing-node';
    store.createScene(document, 'test');
    await expect(store.publish('factory-bad', 1, 'test')).rejects.toMatchObject({ code: 'E_INVALID_ARGUMENT' });
  }, 180000);
});

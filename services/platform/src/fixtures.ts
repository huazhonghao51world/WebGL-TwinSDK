import { Document, NodeIO, Accessor } from '@gltf-transform/core';
import { BoxGeometry, CylinderGeometry, TorusGeometry, Quaternion, Vector3, type BufferGeometry } from 'three';
import {
  parseMetadata, parseScene, type AssetMetadata, type AssetVersion, type SceneDocument, type SceneEntity, type Vec3,
} from '@twin/contracts';
import { PlatformStore } from './store.js';

interface Part { key: string; name: string; geometry: BufferGeometry; position: Vec3; offset: Vec3; color: string; rotation?: Quaternion }

export async function createFixture(kind: 'pump' | 'valve'): Promise<{ bytes: Uint8Array; metadata: AssetMetadata }> {
  const doc = new Document();
  doc.getRoot().getAsset().generator = 'Twin P0 synthetic fixture generator';
  const buffer = doc.createBuffer();
  const scene = doc.createScene('Industrial fixture');
  const assembly = doc.createNode(`${kind}-assembly`);
  scene.addChild(assembly);
  const horizontal = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 2);
  const parts: Part[] = kind === 'pump' ? [
    { key: 'base', name: 'Base frame', geometry: new BoxGeometry(2.8, 0.22, 1.4), position: [0, 0.11, 0], offset: [0, 0, 0], color: '#344a61' },
    { key: 'motor', name: 'Motor', geometry: new CylinderGeometry(0.43, 0.43, 0.95, 24), position: [-0.85, 0.75, 0], offset: [-0.65, 0.2, 0], color: '#279baf', rotation: horizontal },
    { key: 'body', name: 'Pump housing', geometry: new CylinderGeometry(0.56, 0.56, 0.72, 28), position: [0.25, 0.8, 0], offset: [0, 0.18, 0], color: '#43b9a1', rotation: horizontal },
    { key: 'rotor', name: 'Impeller', geometry: new TorusGeometry(0.27, 0.095, 8, 16), position: [0.64, 0.8, 0], offset: [0.75, 0.18, 0], color: '#e8b86b', rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2) },
    { key: 'cover', name: 'Service cover', geometry: new CylinderGeometry(0.57, 0.57, 0.09, 28), position: [0.71, 0.8, 0], offset: [1.4, 0.18, 0], color: '#7893a8', rotation: horizontal },
    { key: 'outlet', name: 'Outlet', geometry: new CylinderGeometry(0.18, 0.18, 0.6, 16), position: [0.25, 1.5, 0], offset: [0, 0.9, 0], color: '#43b9a1' },
    { key: 'foot-a', name: 'Motor mount', geometry: new BoxGeometry(0.75, 0.24, 0.9), position: [-0.85, 0.32, 0], offset: [-0.65, 0, 0], color: '#597488' },
    { key: 'foot-b', name: 'Pump mount', geometry: new BoxGeometry(0.62, 0.25, 1.0), position: [0.25, 0.33, 0], offset: [0, 0, 0], color: '#597488' },
  ] : [
    { key: 'base', name: 'Valve stand', geometry: new BoxGeometry(1.6, 0.18, 1.15), position: [0, 0.09, 0], offset: [0, 0, 0], color: '#344a61' },
    { key: 'body', name: 'Valve housing', geometry: new CylinderGeometry(0.35, 0.35, 1.35, 16), position: [0, 0.65, 0], offset: [0, 0, 0], color: '#479ca6', rotation: horizontal },
    { key: 'stem', name: 'Valve stem', geometry: new CylinderGeometry(0.09, 0.09, 0.65, 8), position: [0, 1.12, 0], offset: [0, 0.6, 0], color: '#a9bdc6' },
    { key: 'handle', name: 'Hand wheel', geometry: new TorusGeometry(0.36, 0.07, 6, 16), position: [0, 1.45, 0], offset: [0, 1, 0], color: '#e69c55', rotation: new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2) },
    { key: 'flange-a', name: 'Inlet flange', geometry: new CylinderGeometry(0.44, 0.44, 0.11, 16), position: [-0.7, 0.65, 0], offset: [-0.6, 0, 0], color: '#76909d', rotation: horizontal },
    { key: 'flange-b', name: 'Outlet flange', geometry: new CylinderGeometry(0.44, 0.44, 0.11, 16), position: [0.7, 0.65, 0], offset: [0.6, 0, 0], color: '#76909d', rotation: horizontal },
    { key: 'support', name: 'Support bracket', geometry: new BoxGeometry(0.6, 0.32, 0.6), position: [0, 0.32, 0], offset: [0, 0, 0], color: '#597488' },
    { key: 'bolt-a', name: 'Mounting bolt A', geometry: new CylinderGeometry(0.07, 0.07, 0.12, 8), position: [-0.5, 0.24, 0.4], offset: [0, 0.35, 0], color: '#a9bdc6' },
    { key: 'bolt-b', name: 'Mounting bolt B', geometry: new CylinderGeometry(0.07, 0.07, 0.12, 8), position: [0.5, 0.24, -0.4], offset: [0, 0.35, 0], color: '#a9bdc6' },
  ];
  let rotor: ReturnType<Document['createNode']> | undefined;
  let rotorRotation = new Quaternion();
  for (const part of parts) {
    const geometry = part.geometry;
    const position = doc.createAccessor().setType(Accessor.Type.VEC3).setArray(new Float32Array(geometry.getAttribute('position').array)).setBuffer(buffer);
    const normal = doc.createAccessor().setType(Accessor.Type.VEC3).setArray(new Float32Array(geometry.getAttribute('normal').array)).setBuffer(buffer);
    const indices = doc.createAccessor().setType(Accessor.Type.SCALAR).setArray(new Uint16Array(geometry.getIndex()!.array)).setBuffer(buffer);
    const rgb = part.color.slice(1).match(/.{2}/g)!.map(value => parseInt(value, 16) / 255);
    const material = doc.createMaterial(part.name).setBaseColorFactor([rgb[0], rgb[1], rgb[2], 1]).setMetallicFactor(0.45).setRoughnessFactor(0.4);
    const primitive = doc.createPrimitive().setAttribute('POSITION', position).setAttribute('NORMAL', normal).setIndices(indices).setMaterial(material);
    const mesh = doc.createMesh(part.name).addPrimitive(primitive);
    const node = doc.createNode(`${kind}-${part.key}`).setMesh(mesh).setTranslation(part.position).setExtras({ nodeKey: part.key });
    if (part.rotation) node.setRotation(part.rotation.toArray());
    assembly.addChild(node);
    if (part.key === 'rotor') { rotor = node; rotorRotation = part.rotation?.clone() || new Quaternion(); }
    geometry.dispose();
  }
  if (rotor) {
    const input = doc.createAccessor().setType(Accessor.Type.SCALAR).setArray(new Float32Array([0, 0.5, 1, 1.5, 2])).setBuffer(buffer);
    const quaternions: number[] = [];
    for (let step = 0; step < 5; step++) {
      quaternions.push(...new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), step * Math.PI / 2).multiply(rotorRotation).toArray());
    }
    const output = doc.createAccessor().setType(Accessor.Type.VEC4).setArray(new Float32Array(quaternions)).setBuffer(buffer);
    const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
    const channel = doc.createAnimationChannel().setTargetNode(rotor).setTargetPath('rotation').setSampler(sampler);
    doc.createAnimation('RotorCycle').addSampler(sampler).addChannel(channel);
  }
  const metadata = parseMetadata({
    schemaVersion: '1.0.0', assetId: `p0-${kind}`, name: kind === 'pump' ? 'Synthetic pump assembly' : 'Synthetic valve assembly',
    coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
    source: { format: 'generated-glb', synthetic: true, licenseAcknowledged: true, description: 'Procedural development fixture, not production geometry.' },
    nodes: [
      { nodeKey: 'assembly', nodeName: `${kind}-assembly`, name: 'Assembly', parentKey: null },
      ...parts.map(part => ({
        nodeKey: part.key, nodeName: `${kind}-${part.key}`, name: part.name, parentKey: 'assembly',
        explodeOffset: part.offset, pivot: [0, 0, 0], motionAxis: part.key === 'rotor' ? [1, 0, 0] : [0, 1, 0],
      })),
    ],
    clips: rotor ? [{ name: 'RotorCycle', durationMs: 2000 }] : [],
  });
  return { bytes: await new NodeIO().writeBinary(doc), metadata };
}

export function makeDemoDocument(assets: AssetVersion[], stress = false): SceneDocument {
  const pump = assets.find(asset => asset.assetId === 'p0-pump')!;
  const valve = assets.find(asset => asset.assetId === 'p0-valve')!;
  const entities: SceneEntity[] = [];
  const count = stress ? 1000 : 4;
  for (let index = 0; index < count; index++) {
    const asset = stress || index === 3 ? valve : pump;
    const id = `device-${String(index + 1).padStart(4, '0')}`;
    entities.push({
      entityId: id, name: `${stress || index === 3 ? 'Valve' : 'Pump'} ${index + 1}`,
      kind: 'model', businessId: id, parentId: null,
      assetRef: { assetId: asset.assetId, assetRevision: asset.assetRevision },
      transform: {
        position: stress ? [(index % 32 - 16) * 2.2, 0, (Math.floor(index / 32) - 16) * 2.2] : index === 3 ? [0, 0, -3.4] : [(index - 1) * 3.5, 0, 0],
        rotation: [0, 0, 0], scale: [1, 1, 1],
      },
      visible: true, renderMode: stress ? 'instanced' : 'standard', material: {},
    });
  }
  return parseScene({
    schemaVersion: '1.0.0', projectId: 'industrial-demo', sceneId: stress ? 'stress-lab' : 'line-a',
    sceneRevision: 'draft', name: stress ? 'Synthetic instance stress lab' : 'Industrial pump station',
    coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
    assets: (stress ? [valve] : [pump, valve]).map(({ assetId, assetRevision, contentHash, metadataHash }) => ({ assetId, assetRevision, contentHash, metadataHash })),
    entities,
    bookmarks: [{ id: 'overview', name: 'Overview', position: stress ? [58, 48, 62] : [9, 7, 12], target: [0, 0.7, 0] }],
    environment: { background: '#101c2c', ground: true },
  });
}

export async function seedDemo(store: PlatformStore): Promise<void> {
  if (store.sceneHead('line-a')) return;
  for (const kind of ['pump', 'valve'] as const) {
    const fixture = await createFixture(kind);
    const job = await store.importAsset(fixture.bytes, fixture.metadata, 'bootstrap');
    while (store.job(job.id).status === 'queued') await store.processNextJob();
    if (store.job(job.id).status !== 'ready') throw new Error(`Fixture import failed: ${JSON.stringify(store.job(job.id).error)}`);
  }
  for (const stress of [false, true]) {
    const document = makeDemoDocument(store.assets(), stress);
    const draft = store.createScene(document, 'bootstrap');
    await store.publish(document.sceneId, draft.version, 'bootstrap');
  }
}

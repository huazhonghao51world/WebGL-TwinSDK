/**
 * Renders one deterministic scene with two SDK bundles (?a=<url>&b=<url>) and diffs the captured pixels.
 * Query: pois=1 adds 2D/3D POIs, outline=1 selects (outlines) a node.
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

type Sdk = { createTwinViewer: (options: Record<string, unknown>) => any };
const query = new URLSearchParams(location.search);
const HASH = 'a'.repeat(64);

async function buildAsset() {
  let seed = 11;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const materials = Array.from({ length: 12 }, (_, i) => new THREE.MeshStandardMaterial({
    name: `m${i}`, color: new THREE.Color().setHSL(i / 12, 0.5, 0.55), roughness: 0.3 + (i % 4) * 0.2, metalness: (i % 3) * 0.3,
    transparent: i === 10 || i === 11, opacity: i >= 10 ? 0.55 : 1, side: i === 9 ? THREE.DoubleSide : THREE.FrontSide,
  }));
  const root = new THREE.Group(); root.name = 'site';
  const groups = Array.from({ length: 20 }, (_, i) => { const g = new THREE.Group(); g.name = `b${i}`; g.position.set((i % 5) * 7 - 14, 0, Math.floor(i / 5) * 7 - 10); root.add(g); return g; });
  const shapes = [new THREE.SphereGeometry(1, 24, 16), new THREE.BoxGeometry(1.6, 1.6, 1.6, 2, 2, 2), new THREE.CylinderGeometry(0.8, 0.8, 2, 20), new THREE.TorusKnotGeometry(0.7, 0.22, 64, 10)];
  for (let i = 0; i < 400; i++) {
    const mesh = new THREE.Mesh(shapes[i % shapes.length], materials[i % materials.length]);
    mesh.name = `m${i}`;
    mesh.position.set(random() * 6 - 3, 0.8 + random() * 5, random() * 6 - 3);
    mesh.rotation.set(random() * 3, random() * 3, random() * 3);
    mesh.scale.setScalar(0.4 + random() * 0.6);
    groups[i % groups.length].add(mesh);
  }
  const scene = new THREE.Scene(); scene.add(root);
  const bytes = await new GLTFExporter().parseAsync(scene, { binary: true }) as ArrayBuffer;
  const jsonLength = new DataView(bytes).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength))) as { nodes: Array<{ name?: string }> };
  const indexOf = new Map(json.nodes.map((node, index) => [node.name, index]));
  const metadata = {
    schemaVersion: '1.0.0', assetId: 'cmp', name: 'cmp', coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
    source: { format: 'glb', synthetic: true, licenseAcknowledged: true, description: '' },
    nodes: groups.map(g => ({ nodeKey: g.name, nodeName: g.name, nodeIndex: indexOf.get(g.name), name: g.name, parentKey: null, pivot: [0, 0, 0], motionAxis: [0, 1, 0], explodeOffset: [0, 0, 0] })),
    clips: [],
  };
  return { bytes, metadata };
}

async function render(sdk: Sdk, host: HTMLElement, asset: { bytes: ArrayBuffer; metadata: unknown }): Promise<ImageData> {
  const viewer = sdk.createTwinViewer({ container: host, pixelRatio: 1, assets: { metadata: async () => asset.metadata, binary: async () => asset.bytes.slice(0) } });
  const entity = (id: string, x: number, color?: string) => ({
    entityId: id, name: id, kind: 'model', parentId: null, assetRef: { assetId: 'cmp', assetRevision: 'r1' },
    transform: { position: [x, 0, 0], rotation: [0, 0.3, 0], scale: [1, 1, 1] }, visible: true, renderMode: 'standard', material: color ? { color } : {},
  });
  await viewer.scene.load({
    schemaVersion: '1.0.0', projectId: 'industrial-demo', sceneId: 'cmp', sceneRevision: 'r1', name: 'cmp',
    coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
    assets: [{ assetId: 'cmp', assetRevision: 'r1', contentHash: HASH, metadataHash: HASH }],
    entities: [entity('e1', -18), entity('e2', 18, '#ff8844')], bookmarks: [], environment: { background: '#101c2c', ground: true },
  });
  if (query.get('pois') === '1') {
    const items = [];
    for (let i = 0; i < 40; i++) {
      items.push({
        location: [(i % 10) * 8 - 36, 7 + (i % 3), Math.floor(i / 10) * 8 - 12],
        poiStyle: { labelContent: [`设备-${i}`, 'ffffff', '14'] },
        visible2D: { camera: { scaleMode: i % 4 === 0 ? '3D' : '2D', hideType: 'none' } },
      });
    }
    await viewer.scene.create({ type: 'Poi' }, items);
  }
  if (query.get('outline') === '1') viewer.selection.set({ entityId: 'e1', nodeKey: 'b7' }, 'compare');
  viewer.camera.setPose({ id: 'cmp', name: 'cmp', position: [10, 34, 52], target: [0, 2, 0] });
  for (let i = 0; i < 5; i++) await viewer.whenFrameRendered();
  const blob: Blob = await viewer.viewport.capture({ type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const metrics = viewer.diagnostics.getMetrics();
  (window as any).__metrics = [...((window as any).__metrics || []), { drawCalls: metrics.drawCalls, textures: metrics.textures }];
  return context.getImageData(0, 0, bitmap.width, bitmap.height);
}

async function main() {
  const asset = await buildAsset();
  const a = await import(/* @vite-ignore */ query.get('a')!) as Sdk;
  const b = await import(/* @vite-ignore */ query.get('b')!) as Sdk;
  const imageA = await render(a, document.getElementById('a')!, asset);
  const imageB = await render(b, document.getElementById('b')!, asset);
  const n = imageA.width * imageA.height;
  let sum = 0; let over2 = 0; let over8 = 0; let over32 = 0; let max = 0;
  const diff = new ImageData(imageA.width, imageA.height);
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(imageA.data[i * 4 + c] - imageB.data[i * 4 + c]));
    sum += d; if (d > 2) over2++; if (d > 8) over8++; if (d > 32) over32++; if (d > max) max = d;
    const v = Math.min(255, d * 8);
    diff.data[i * 4] = v; diff.data[i * 4 + 1] = v; diff.data[i * 4 + 2] = v; diff.data[i * 4 + 3] = 255;
  }
  const toUrl = async (image: ImageData) => {
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d')!.putImageData(image, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as string); reader.readAsDataURL(blob); });
  };
  (window as any).__compare = {
    meanAbs: sum / n, pctOver2: over2 / n * 100, pctOver8: over8 / n * 100, pctOver32: over32 / n * 100, maxDiff: max,
    metrics: (window as any).__metrics, a: await toUrl(imageA), b: await toUrl(imageB), diff: await toUrl(diff),
  };
}
main().catch(error => { (window as any).__compare = { error: String(error?.stack || error) }; });

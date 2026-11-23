/**
 * Standalone stress harness for @twin/runtime (no platform, no login).
 * Query: ?meshes=8000&tris=5000000&groups=200&pois=10000&materials=16
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { createTwinViewer, type TwinViewer } from '@twin/runtime';
import type { AssetMetadata, AssetProvider, AssetRef, SceneDocument } from '@twin/contracts';

const query = new URLSearchParams(location.search);
const num = (key: string, fallback: number) => Number(query.get(key) ?? fallback);
const MESHES = num('meshes', 8000);
const TRIS = num('tris', 5_000_000);
const GROUPS = Math.max(1, Math.min(MESHES, num('groups', 200)));
const POIS = num('pois', 10000);
const MATERIALS = num('materials', 16);
/** Dashboard-style overlay panels with `backdrop-filter: blur(...)` over the canvas (0 = none). */
const GLASS = num('glass', 0);
/** Entities instantiating the same asset side by side (scene triangles = tris * copies). */
const COPIES = Math.max(1, num('copies', 1));
/** 1 = every mesh owns a material instance (typical CAD/FBX export), identical settings except colour. */
const UNIQUE = num('unique', 0) === 1;
const EXTENT = 400;
const hud = document.getElementById('hud')!;
const HASH = 'a'.repeat(64);

function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }

async function buildAsset(): Promise<{ bytes: ArrayBuffer; metadata: AssetMetadata }> {
  const random = rng(42);
  const materials = Array.from({ length: MATERIALS }, (_, i) => new THREE.MeshStandardMaterial({
    name: `m${i}`, color: new THREE.Color().setHSL(i / MATERIALS, 0.45, 0.55), roughness: 0.6, metalness: 0.2,
  }));
  // Sphere(w,h) triangles ~= 2*w*(h-1); pick segments so the total hits TRIS.
  const perMesh = Math.max(12, TRIS / MESHES);
  const h = Math.max(3, Math.round(Math.sqrt(perMesh / 4)));
  const w = Math.max(3, Math.round(perMesh / (2 * (h - 1))));
  const root = new THREE.Group();
  root.name = 'city';
  const groups = Array.from({ length: GROUPS }, (_, i) => { const g = new THREE.Group(); g.name = `b${i}`; root.add(g); return g; });
  const side = Math.ceil(Math.sqrt(MESHES));
  for (let i = 0; i < MESHES; i++) {
    const geometry = new THREE.SphereGeometry(1, w, h);
    const x = (i % side) / side * EXTENT - EXTENT / 2 + random() * 2;
    const z = Math.floor(i / side) / side * EXTENT - EXTENT / 2 + random() * 2;
    const sy = 2 + random() * 18;
    const mesh = new THREE.Mesh(geometry, UNIQUE ? materials[i % MATERIALS].clone() : materials[i % MATERIALS]);
    if (UNIQUE) (mesh.material as THREE.MeshStandardMaterial).color.setHSL((i % 97) / 97, 0.45, 0.55);
    mesh.name = `mesh${i}`;
    mesh.position.set(x, sy, z);
    mesh.scale.set(1.5 + random() * 2, sy, 1.5 + random() * 2);
    groups[i % GROUPS].add(mesh);
  }
  const scene = new THREE.Scene();
  scene.add(root);
  const bytes = await new GLTFExporter().parseAsync(scene, { binary: true }) as ArrayBuffer;
  const view = new DataView(bytes);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength))) as { nodes: Array<{ name?: string }> };
  const indexOf = new Map(json.nodes.map((node, index) => [node.name, index]));
  const metadata: AssetMetadata = {
    schemaVersion: '1.0.0', assetId: 'perf-city', name: 'Perf city',
    coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
    source: { format: 'glb', synthetic: true, licenseAcknowledged: true, description: '' },
    nodes: groups.map(group => ({
      nodeKey: group.name, nodeName: group.name, nodeIndex: indexOf.get(group.name)!, name: group.name, parentKey: null,
      pivot: [0, 0, 0], motionAxis: [0, 1, 0], explodeOffset: [0, 0, 0],
    })),
    clips: [],
  };
  return { bytes, metadata };
}

interface Sample { fps: number; p95: number; p99: number; worst: number; frames: number; drawCalls: number; triangles: number; textures: number; longTasks: number; gpuMs: number; renderCpuMs: number }
declare global { interface Window { __perf?: { ready: boolean; error?: string; viewer?: TwinViewer; setup?: Record<string, number>; run: (seconds: number, hover: boolean) => Promise<Sample> } } }

async function main() {
  const t0 = performance.now();
  const { bytes, metadata } = await buildAsset();
  const ref: AssetRef = { assetId: 'perf-city', assetRevision: 'r1', contentHash: HASH, metadataHash: HASH };
  const provider: AssetProvider = { metadata: async () => metadata, binary: async () => bytes.slice(0) };
  const viewer = createTwinViewer({ container: document.getElementById('host')!, assets: provider, pixelRatio: 1 });
  const doc: SceneDocument = {
    schemaVersion: '1.0.0', projectId: 'industrial-demo', sceneId: 'perf', sceneRevision: 'r1', name: 'Perf',
    coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
    assets: [ref],
    entities: Array.from({ length: COPIES }, (_, i) => ({ entityId: `city${i}`, name: `City ${i}`, kind: 'model' as const, parentId: null, assetRef: { assetId: 'perf-city', assetRevision: 'r1' },
      transform: { position: [i * (EXTENT + 20) - (COPIES - 1) * (EXTENT + 20) / 2, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] },
      visible: true, renderMode: 'standard' as const, material: {} })),
    bookmarks: [], environment: { background: '#101c2c', ground: true },
  };
  const t1 = performance.now();
  await viewer.scene.load(doc);
  const t2 = performance.now();
  if (POIS > 0) {
    const random = rng(7);
    const batch = Array.from({ length: POIS }, (_, i) => ({
      location: [random() * EXTENT - EXTENT / 2, 25 + random() * 10, random() * EXTENT - EXTENT / 2],
      poiStyle: { labelContent: [`璁惧-${i}`, 'ffffff', '14'] },
    }));
    await viewer.scene.create({ type: 'Poi' }, batch);
  }
  const t3 = performance.now();
  await viewer.camera.flyTo({ id: 'start', name: 'start', position: [260, 220, 260], target: [0, 0, 0] }, 0);
  await viewer.whenFrameRendered();
  const setup = { buildMs: t1 - t0, loadMs: t2 - t1, poiMs: t3 - t2, triangles: viewer.diagnostics.getMetrics().triangles };
  for (let i = 0; i < GLASS; i++) {
    const panel = document.createElement('div');
    const left = i % 2 === 0;
    panel.style.cssText = `position:fixed;top:${90 + Math.floor(i / 2) * 330}px;${left ? 'left' : 'right'}:24px;width:440px;height:300px;z-index:5;`
      + 'background:rgba(8,24,40,0.35);border:1px solid rgba(80,160,255,0.4);border-radius:8px;backdrop-filter:blur(10px);pointer-events:none';
    document.body.appendChild(panel);
  }

  const run = async (seconds: number, hover: boolean): Promise<Sample> => {
    const canvas = document.querySelector('canvas')!;
    const gl = canvas.getContext('webgl2')!;
    const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    const internal = viewer as unknown as { renderFrame: (delta: number) => void };
    const original = internal.renderFrame;
    const pending: WebGLQuery[] = [];
    const gpu: number[] = [];
    const cpu: number[] = [];
    internal.renderFrame = function (delta: number) {
      const query = timer ? gl.createQuery()! : null;
      if (query) gl.beginQuery(timer!.TIME_ELAPSED_EXT, query);
      const start = performance.now();
      original.call(this, delta);
      cpu.push(performance.now() - start);
      if (query) { gl.endQuery(timer!.TIME_ELAPSED_EXT); pending.push(query); }
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const done = pending.shift()!;
        if (!gl.getParameter(timer!.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(done, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(done);
      }
    };
    const deltas: number[] = [];
    let longTasks = 0;
    const observer = new PerformanceObserver(list => { longTasks += list.getEntries().length; });
    try { observer.observe({ type: 'longtask', buffered: false }); } catch { /* unsupported */ }
    let last = performance.now();
    const end = last + seconds * 1000;
    let drawCalls = 0; let triangles = 0; let textures = 0;
    let angle = 0;
    await new Promise<void>(resolve => {
      const tick = (now: number) => {
        deltas.push(now - last); last = now;
        angle += 0.006;
        const radius = 230 + 80 * Math.sin(angle * 0.7);
        viewer.camera.setPose({ id: 'p', name: 'p', position: [Math.cos(angle) * radius, 120 + 60 * Math.sin(angle * 1.3), Math.sin(angle) * radius], target: [0, 0, 0] });
        if (hover) {
          const rect = canvas.getBoundingClientRect();
          const x = rect.left + rect.width * (0.5 + 0.4 * Math.sin(now / 370));
          const y = rect.top + rect.height * (0.5 + 0.4 * Math.cos(now / 290));
          canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
        }
        const m = viewer.diagnostics.getMetrics();
        drawCalls = Math.max(drawCalls, m.drawCalls); triangles = Math.max(triangles, m.triangles); textures = m.textures;
        if (now < end) requestAnimationFrame(tick); else resolve();
      };
      requestAnimationFrame(tick);
    });
    observer.disconnect();
    internal.renderFrame = original;
    const avg = (values: number[]) => values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
    const sorted = deltas.slice(5).sort((a, b) => a - b);
    const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    const mean = sorted.reduce((s, v) => s + v, 0) / sorted.length;
    return { fps: 1000 / mean, p95: pct(0.95), p99: pct(0.99), worst: sorted[sorted.length - 1], frames: sorted.length, drawCalls, triangles, textures, longTasks, gpuMs: avg(gpu), renderCpuMs: avg(cpu) };
  };
  window.__perf = { ready: true, viewer, setup, run };
  hud.textContent = JSON.stringify(setup, null, 1);
}

window.__perf = { ready: false, run: async () => { throw new Error('not ready'); } };
main().catch(error => { window.__perf = { ready: false, error: String(error?.stack || error), run: async () => { throw error; } }; hud.textContent = String(error); });


import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { parseMetadata } from '@twin/contracts';
import { SceneGraph } from '../packages/runtime/src/graph';
import { PROXY_LAYER } from '../packages/runtime/src/picking';
import type { LoadedAsset } from '../packages/runtime/src/assets';
import { documentFor } from './support';

const hash = 'a'.repeat(64);
/** A static asset with five copies of one machine part (same geometry + material) and one unique part. */
function racks(): LoadedAsset {
  const scene = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.clearGroups();
  const material = new THREE.MeshStandardMaterial({ color: '#888888' });
  const nodes = [];
  for (let i = 0; i < 5; i++) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `rack-${i}`;
    mesh.position.set(i * 2, 0, 0);
    mesh.userData.twinNodeIndex = i;
    scene.add(mesh);
    nodes.push({ nodeKey: `rack-${i}`, nodeName: mesh.name, nodeIndex: i, name: mesh.name });
  }
  const unique = new THREE.Mesh(new THREE.SphereGeometry(1), material);
  unique.userData.twinNodeIndex = 5;
  scene.add(unique);
  nodes.push({ nodeKey: 'unique', nodeName: 'unique', nodeIndex: 5, name: 'unique' });
  const metadata = parseMetadata({
    schemaVersion: '1.0.0', assetId: 'racks', name: 'Racks', coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
    source: { format: 'glb', synthetic: true, licenseAcknowledged: true }, nodes,
  });
  return { gltf: { scene, scenes: [scene], animations: [], cameras: [], asset: {}, parser: {} as never, userData: {} } as never, metadata };
}
function graphOf(autoInstancing = true) {
  const document = documentFor({ assetId: 'racks', assetRevision: 'r1', contentHash: hash, metadataHash: hash } as never);
  return new SceneGraph(document, new Map([['racks@r1', racks()]]), { autoInstancing });
}
const instances = (graph: SceneGraph) => {
  const found: THREE.InstancedMesh[] = [];
  graph.root.traverse(object => { if (object.name === 'twin-auto-instance') found.push(object as THREE.InstancedMesh); });
  return found;
};
const shownScale = (mesh: THREE.InstancedMesh, index: number) => {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return new THREE.Vector3().setFromMatrixScale(matrix).x;
};

describe('SceneGraph auto-instancing and static shadows', () => {
  it('draws repeated static meshes as one InstancedMesh and keeps the originals for picking', () => {
    const graph = graphOf();
    const [instanced] = instances(graph);
    expect(instances(graph)).toHaveLength(1);
    expect(instanced.count).toBe(5);
    const rack = graph.part({ entityId: 'pump-001', nodeKey: 'rack-2' }).node;
    expect(rack.layers.mask >>> 0).toBe((1 << PROXY_LAYER) >>> 0);
    const ray = new THREE.Raycaster(new THREE.Vector3(4, 10, 0), new THREE.Vector3(0, -1, 0));
    ray.layers.enable(PROXY_LAYER);
    const hit = graph.intersect(ray)[0];
    expect(graph.hit(hit)).toEqual({ entityId: 'pump-001', nodeKey: 'rack-2' });
    expect(instances(graphOf(false))).toHaveLength(0);
  });
  it('hides members with their node and draws tinted members by themselves', () => {
    const graph = graphOf();
    const [instanced] = instances(graph);
    graph.consumeShadowDirty();
    graph.setPartVisible({ entityId: 'pump-001', nodeKey: 'rack-1' }, false);
    graph.prepareRender();
    expect(shownScale(instanced, 1)).toBe(0);
    expect(graph.consumeShadowDirty()).toBe(true);
    graph.setState({ entityId: 'pump-001', nodeKey: 'rack-3' }, { id: 'alarm', color: '#ff0000', priority: 1 });
    graph.prepareRender();
    const rack = graph.part({ entityId: 'pump-001', nodeKey: 'rack-3' }).node as THREE.Mesh;
    expect(rack.layers.mask).toBe(1);
    expect(shownScale(instanced, 3)).toBe(0);
    graph.clearState({ entityId: 'pump-001', nodeKey: 'rack-3' }, 'alarm');
    graph.prepareRender();
    expect(rack.layers.mask >>> 0).toBe((1 << PROXY_LAYER) >>> 0);
    expect(shownScale(instanced, 3)).toBe(1);
  });
  it('reports shadow changes only when something moved', () => {
    const graph = graphOf();
    graph.prepareRender();
    graph.consumeShadowDirty();
    graph.prepareRender();
    expect(graph.consumeShadowDirty()).toBe(false);
    graph.part({ entityId: 'pump-001', nodeKey: 'unique' }).node.position.x += 1;
    graph.root.updateMatrixWorld(true);
    graph.prepareRender();
    expect(graph.consumeShadowDirty()).toBe(true);
  });
});

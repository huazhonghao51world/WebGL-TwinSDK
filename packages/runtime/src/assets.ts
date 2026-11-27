import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { TwinError, parseMetadata, type AssetMetadata, type AssetProvider, type AssetRef } from '@twin/contracts';
import { textureBudgetPlugin } from './gpu-budget.js';

export interface LoadedAsset { gltf: GLTF; metadata: AssetMetadata }
export function disposeAsset(gltf: GLTF): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();
  gltf.scene.traverse(object => {
    if (object instanceof THREE.Mesh) {
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      }
      if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  const bitmaps = new Set<ImageBitmap>();
  for (const texture of textures) {
    const data: unknown = texture.source.data;
    if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) bitmaps.add(data);
    texture.dispose();
  }
  for (const bitmap of bitmaps) bitmap.close();
  for (const skeleton of skeletons) skeleton.dispose();
}

export async function loadAsset(ref: AssetRef, provider: AssetProvider, signal: AbortSignal, textureMaxSize = Infinity): Promise<LoadedAsset> {
  const metadata = parseMetadata(await provider.metadata(ref, signal));
  if (metadata.assetId !== ref.assetId) throw new TwinError('E_ASSET_LOAD_FAILED', 'Asset metadata identity mismatch');
  const bytes = await provider.binary(ref, signal);
  if (signal.aborted) throw new TwinError('E_OPERATION_CANCELLED', 'Asset load cancelled');
  // EXT_meshopt_compression：场景组导出的压缩 GLB 直接加载，无需导入前解压。
  await MeshoptDecoder.ready;
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(textureBudgetPlugin(textureMaxSize, signal)).parseAsync(bytes, '');
  if (signal.aborted) {
    disposeAsset(gltf);
    throw new TwinError('E_OPERATION_CANCELLED', 'Asset decode finished after cancellation');
  }
  const indices = new Map<number, THREE.Object3D>();
  gltf.scene.traverse(object => {
    const reference = gltf.parser.associations.get(object);
    if (reference?.nodes !== undefined) {
      object.userData.twinNodeIndex = reference.nodes;
      indices.set(reference.nodes, object);
    }
  });
  for (const node of metadata.nodes) {
    if (node.nodeIndex === undefined || !indices.has(node.nodeIndex)) {
      disposeAsset(gltf);
      throw new TwinError('E_ASSET_LOAD_FAILED', `Asset was not normalized by the importer: ${node.nodeKey}`);
    }
  }
  return { gltf, metadata };
}

export function instantiate(asset: LoadedAsset): THREE.Object3D {
  return cloneSharingSkeletons(asset.gltf.scene);
}
/**
 * SkeletonUtils.clone, except skinned meshes that share a skeleton in the source keep sharing one cloned skeleton
 * (SkeletonUtils gives every mesh its own copy, multiplying the per-frame bone matrix work).
 */
function cloneSharingSkeletons(source: THREE.Object3D): THREE.Object3D {
  const sourceLookup = new Map<THREE.Object3D, THREE.Object3D>();
  const cloneLookup = new Map<THREE.Object3D, THREE.Object3D>();
  const clone = source.clone();
  const walk = (a: THREE.Object3D, b: THREE.Object3D) => {
    sourceLookup.set(b, a);
    cloneLookup.set(a, b);
    for (let i = 0; i < a.children.length; i++) walk(a.children[i], b.children[i]);
  };
  walk(source, clone);
  const skeletons = new Map<THREE.Skeleton, THREE.Skeleton>();
  clone.traverse(node => {
    if (!(node instanceof THREE.SkinnedMesh)) return;
    const sourceMesh = sourceLookup.get(node) as THREE.SkinnedMesh;
    let skeleton = skeletons.get(sourceMesh.skeleton);
    if (!skeleton) {
      skeleton = sourceMesh.skeleton.clone();
      skeleton.bones = sourceMesh.skeleton.bones.map(bone => cloneLookup.get(bone) as THREE.Bone);
      skeletons.set(sourceMesh.skeleton, skeleton);
    }
    node.bind(skeleton, sourceMesh.bindMatrix);
  });
  return clone;
}
export function colorMaterial(material: THREE.Material): material is THREE.MeshStandardMaterial | THREE.MeshBasicMaterial {
  return material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial;
}
export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
}

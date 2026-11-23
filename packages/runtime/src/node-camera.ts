import * as THREE from 'three';
import { TwinError } from '@twin/contracts';

/** A perspective camera authored inside a model asset (glTF `node.camera`, e.g. a UE CineCameraActor). */
export interface NodeCameraInfo {
  /** Stable within the asset revision: the importer's nodeKey of the camera node. */
  nodeKey: string;
  /** Authored glTF node names from the model root down to the camera node. */
  path: string[];
  /** Vertical field of view in degrees. */
  fov: number;
  aspect: number;
}
export interface CameraShot {
  /** nodeKey of the camera, or any authored node name on its path (e.g. 'CineCameraActor_SQ3_1'). */
  camera: string;
  /** Clip time (ms) from which this shot is used. */
  fromMs: number;
}
export interface CameraCutsOptions {
  entityId: string;
  shots: CameraShot[];
  /** Copy the authored vertical field of view (default true). */
  matchFov?: boolean;
}
export interface CameraCutsState {
  entityId: string;
  shots: Array<CameraShot & { nodeKey: string }>;
  /** Index into shots of the camera currently driving the view. */
  activeShot: number;
  timeMs: number;
}

export interface ResolvedNodeCamera { info: NodeCameraInfo; object: THREE.PerspectiveCamera }

/** Cameras of a model instance. nodeName/nodeKey look up the authored glTF names and importer keys by node index. */
export function listNodeCameras(model: THREE.Object3D, nodeName: (index: number) => string, nodeKey: (index: number) => string): ResolvedNodeCamera[] {
  const result: ResolvedNodeCamera[] = [];
  model.traverse(object => {
    if (!(object instanceof THREE.PerspectiveCamera)) return;
    const index: unknown = object.userData.twinNodeIndex;
    if (typeof index !== 'number') return;
    const path: string[] = [];
    for (let node: THREE.Object3D | null = object; node && node !== model; node = node.parent) {
      const own: unknown = node.userData.twinNodeIndex;
      if (typeof own === 'number') path.unshift(nodeName(own));
    }
    result.push({ object, info: { nodeKey: nodeKey(index), path, fov: object.fov, aspect: object.aspect } });
  });
  return result;
}

export function resolveShotCamera(cameras: ResolvedNodeCamera[], camera: string): ResolvedNodeCamera {
  const exact = cameras.filter(item => item.info.nodeKey === camera);
  const matches = exact.length ? exact : cameras.filter(item => item.info.path.includes(camera));
  if (matches.length !== 1) {
    throw new TwinError(matches.length ? 'E_INVALID_ARGUMENT' : 'E_NOT_FOUND',
      matches.length ? `Camera ${camera} is ambiguous; use its nodeKey` : `Model has no camera ${camera}`);
  }
  return matches[0];
}

/** Last shot starting at or before timeMs; before the first cut the first shot is used. Shots must be sorted. */
export function shotIndexAt(shots: ReadonlyArray<{ fromMs: number }>, timeMs: number): number {
  let index = 0;
  for (let i = 1; i < shots.length; i++) if (shots[i].fromMs <= timeMs) index = i;
  return index;
}

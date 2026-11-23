import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { listNodeCameras, resolveShotCamera, shotIndexAt } from '../packages/runtime/src/node-camera';

function rig(actor: string, index: number) {
  const root = new THREE.Group();
  root.name = actor;
  root.userData.twinNodeIndex = index;
  const component = new THREE.Group();
  component.userData.twinNodeIndex = index + 1;
  const camera = new THREE.PerspectiveCamera(54.41, 16 / 9);
  camera.userData.twinNodeIndex = index + 2;
  root.add(component);
  component.add(camera);
  return root;
}

describe('model camera cuts', () => {
  const model = new THREE.Group();
  model.add(rig('CineCameraActor_SQ3_1', 10), rig('CineCameraActor_SQ3_2', 20));
  const names = new Map([[10, 'CineCameraActor_SQ3_1'], [11, 'CameraComponent'], [12, 'CameraComponent'], [20, 'CineCameraActor_SQ3_2'], [21, 'CameraComponent'], [22, 'CameraComponent']]);
  const cameras = listNodeCameras(model, index => names.get(index)!, index => `node-${index}`);

  it('lists authored cameras with their node path', () => {
    expect(cameras.map(item => item.info)).toEqual([
      { nodeKey: 'node-12', path: ['CineCameraActor_SQ3_1', 'CameraComponent', 'CameraComponent'], fov: 54.41, aspect: 16 / 9 },
      { nodeKey: 'node-22', path: ['CineCameraActor_SQ3_2', 'CameraComponent', 'CameraComponent'], fov: 54.41, aspect: 16 / 9 },
    ]);
  });

  it('resolves shots by actor name or nodeKey and rejects ambiguous names', () => {
    expect(resolveShotCamera(cameras, 'CineCameraActor_SQ3_2').info.nodeKey).toBe('node-22');
    expect(resolveShotCamera(cameras, 'node-12').info.nodeKey).toBe('node-12');
    expect(() => resolveShotCamera(cameras, 'CameraComponent')).toThrow(/ambiguous/);
    expect(() => resolveShotCamera(cameras, 'Missing')).toThrow(/no camera/);
  });

  it('switches exactly at the cut and falls back to the first shot before it', () => {
    const shots = [{ fromMs: 0 }, { fromMs: 30100 }];
    expect(shotIndexAt(shots, 0)).toBe(0);
    expect(shotIndexAt(shots, 30099.9)).toBe(0);
    expect(shotIndexAt(shots, 30100)).toBe(1);
    expect(shotIndexAt([{ fromMs: 500 }, { fromMs: 900 }], 100)).toBe(0);
  });
});

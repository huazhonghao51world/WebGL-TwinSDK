import { describe, expect, it } from 'vitest';
import { CameraLimitFeature, DEFAULT_CAMERA_LIMITS } from '../packages/runtime/src/features';
import { EntitySchemas, parseHexa } from '../packages/runtime/src/entity/schema';
import { Poi, Window, createEntity } from '../packages/runtime/src/entity/entity';

describe('entity schemas follow wdpapi atoms', () => {
  it('applies covering defaults and keeps BasicInfo fields', () => {
    const poi = EntitySchemas.Poi.parse({ location: [0, 1, 0], entityName: 'A', customId: 'c-1', customData: { k: 1 } });
    expect(poi).toMatchObject({ bVisible: true, bLocked: false, parentEid: null, customData: { k: 1 } });
    expect(poi.poiStyle).toMatchObject({ markerSize: [32, 46], labelContent: ['', 'ffffff', '14'], labelContentJustification: 'Left' });
    expect(poi.visible2D.camera).toMatchObject({ hideType: 'default', scaleMode: '2D' });
    expect(EntitySchemas.Range.parse({ circlePolygon2D: { center: [0, 0], radius: 2 } }).rangeStyle).toMatchObject({ type: 'wave', fillAreaType: 'none' });
  });
  it('accepts HEXA colours with or without alpha and enforces wdpapi enums', () => {
    expect(parseHexa('ff000080')).toEqual({ rgb: '#ff0000', alpha: 128 / 255 });
    expect(parseHexa('#00FF00')).toEqual({ rgb: '#00ff00', alpha: 1 });
    expect(EntitySchemas.Path.safeParse({ polyline: { coordinates: [[0, 0, 0], [1, 0, 0]] }, pathStyle: { type: 'rainbow' } }).success).toBe(false);
    expect(EntitySchemas.Path.safeParse({ polyline: { coordinates: [[0, 0, 0], [1, 0, 0]] }, pathStyle: { type: 'railway', color: 'red' } }).success).toBe(false);
    expect(EntitySchemas.Text3D.safeParse({ text3DStyle: { text: 'x', type: 'neon' } }).success).toBe(false);
    expect(EntitySchemas.HeatMap.safeParse({ points: { features: [] }, heatMapStyle: { mappingValueRange: [10, 1] } }).success).toBe(false);
    expect(EntitySchemas.HeatMap.safeParse({ points: { features: [] }, heatMapStyle: { colorMapping: { valueArray: [5, 3], colorArray: ['ff0000', '00ff00'] } } }).success).toBe(false);
  });
  it('rejects unsafe window urls and unknown fields', () => {
    expect(EntitySchemas.Window.safeParse({ location: [0, 0, 0], windowStyle: { url: 'javascript:alert(1)' } }).success).toBe(false);
    expect(EntitySchemas.Window.safeParse({ location: [0, 0, 0], windowStyle: { url: 'data:text/html,x' } }).success).toBe(false);
    expect(EntitySchemas.Window.safeParse({ location: [0, 0, 0], windowStyle: { url: '/windows/a.html' } }).success).toBe(true);
    expect(EntitySchemas.Poi.safeParse({ location: [0, 0, 0], html: '<b>x</b>' }).success).toBe(false);
  });
});

describe('entity objects', () => {
  it('are plain until added and refuse scene operations before that', async () => {
    const poi = new Poi({ location: [1, 2, 3], entityName: 'P', customId: 'c' });
    expect([poi.eid, poi.inScene, poi.entityName, poi.customId, poi.type]).toEqual([null, false, 'P', 'c', 'Poi']);
    await expect(poi.update({ entityName: 'Q' })).rejects.toMatchObject({ code: 'E_SCENE_NOT_READY' });
    expect(() => poi.setEntityOutline()).toThrow(expect.objectContaining({ code: 'E_SCENE_NOT_READY' }));
  });
  it('creates entities from wdpapi-style JSON and rejects unknown types', () => {
    expect(createEntity({ type: 'Window', location: [0, 0, 0], windowStyle: { url: '/a.html' } })).toBeInstanceOf(Window);
    expect(() => createEntity({ type: 'Particle' })).toThrow(expect.objectContaining({ code: 'E_INVALID_ARGUMENT' }));
  });
  it('only exposes transform setters on types that have them', async () => {
    const poi = new Poi({ location: [0, 0, 0] });
    await expect(poi.setRotator({ yaw: 10 })).rejects.toMatchObject({ code: 'E_CAPABILITY_UNAVAILABLE' });
  });
});

describe('camera limits', () => {
  it('merges partial limits, rejects inconsistent ranges and resets OrbitControls', () => {
    const controls = { target: { clone: () => null } } as unknown as ConstructorParameters<typeof CameraLimitFeature>[0];
    const feature = new CameraLimitFeature(controls);
    feature.set({ minDistance: 4 });
    feature.set({ maxDistance: 20, enablePan: false });
    expect(controls).toMatchObject({ minDistance: 4, maxDistance: 20, enablePan: false, minAzimuthAngle: -Infinity });
    expect(() => feature.set({ maxDistance: 2 })).toThrow(expect.objectContaining({ code: 'E_INVALID_ARGUMENT' }));
    expect(() => feature.set({ minPolarAngle: 2, maxPolarAngle: 1 })).toThrow(expect.objectContaining({ code: 'E_INVALID_ARGUMENT' }));
    feature.reset();
    expect(feature.get()).toEqual(DEFAULT_CAMERA_LIMITS);
  });
});

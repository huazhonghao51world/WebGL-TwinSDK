import { describe, expect, it } from 'vitest';
import { parseMetadata, parseScene, removeSceneEntities, TwinError } from '@twin/contracts';
import { SceneEditor } from '@twin/editor-kernel';
import { documentFor } from './support.js';

describe('scene contracts and authoring history', () => {
  it('rejects unknown fields and unsupported units', () => {
    expect(() => parseScene({ ...documentFor(), rawThreeScene: {} })).toThrow(TwinError);
    expect(() => parseScene({ ...documentFor(), coordinateSystem: { kind: 'local', unit: 'cm', upAxis: 'Y', handedness: 'right' } })).toThrow(TwinError);
  });
  it('rejects duplicate entity identities and hierarchy cycles', () => {
    const doc = documentFor();
    const group = { entityId: 'group-a', name: 'A', kind: 'group', transform: {}, parentId: 'group-b' };
    expect(() => parseScene({ ...doc, entities: [group, { ...group, entityId: 'group-b', parentId: 'group-a' }] })).toThrow(/Contract validation/);
    expect(() => parseScene({ ...doc, entities: [{ ...group, parentId: null }, { ...group, parentId: null }] })).toThrow(TwinError);
  });
  it('rejects animation channels without stable targets and invalid metadata trees', () => {
    expect(() => parseMetadata({
      schemaVersion: '1.0.0', assetId: 'model-a', name: 'Model',
      coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
      source: { format: 'glb', synthetic: false, licenseAcknowledged: true },
      nodes: [{ nodeKey: 'a', nodeName: 'A', name: 'A', parentKey: 'a' }],
    })).toThrow(TwinError);
  });
  it('keeps invalid edits atomic, and supports undo/redo with independent snapshots', () => {
    const editor = new SceneEditor(documentFor());
    expect(() => editor.execute('bad edit', doc => { doc.name = ''; })).toThrow(TwinError);
    expect(editor.canUndo).toBe(false);
    editor.execute('rename', doc => { doc.name = 'Changed'; });
    expect(editor.dirty).toBe(true);
    const snapshot = editor.snapshot;
    snapshot.name = 'External mutation';
    expect(editor.snapshot.name).toBe('Changed');
    editor.undo();
    expect(editor.dirty).toBe(false);
    editor.redo();
    expect(editor.snapshot.name).toBe('Changed');
    editor.markSaved();
    expect(editor.dirty).toBe(false);
  });
  it('rejects non-finite scales before a render transform can be applied', () => {
    expect(() => parseScene({ ...documentFor(), entities: [{
      entityId: 'group-a', name: 'Invalid transform', kind: 'group',
      transform: { scale: [Infinity, 1, 1] },
    }] })).toThrow(TwinError);
  });
  it('does not mark edits made during an in-flight save as already persisted', () => {
    const editor = new SceneEditor(documentFor());
    editor.execute('first edit', doc => { doc.name = 'Saving'; });
    const submitted = editor.snapshot;
    editor.execute('second edit', doc => { doc.name = 'Still local'; });
    editor.markSaved(submitted);
    expect(editor.dirty).toBe(true);
    expect(editor.snapshot.name).toBe('Still local');
    editor.undo();
    expect(editor.dirty).toBe(false);
  });
  it('removes descendants and unused asset references, and drops legacy industrial sections from old documents', () => {
    const source = parseScene({
      ...documentFor(),
      assets: [{ assetId: 'asset-a', assetRevision: 'a-1', contentHash: 'a'.repeat(64), metadataHash: 'b'.repeat(64) }],
      entities: [
        { entityId: 'group-a', name: 'Group', kind: 'group', transform: {} },
        { entityId: 'child-a', name: 'Child', kind: 'model', businessId: 'device-a', parentId: 'group-a', transform: {}, assetRef: { assetId: 'asset-a', assetRevision: 'a-1' }, customData: { owner: 'ops' } },
      ],
      bindings: [{ bindingId: 'binding-a' }], explodeProfiles: [{ id: 'profile-a' }], procedures: [{ id: 'procedure-a' }],
    });
    expect(Object.keys(source)).not.toContain('bindings');
    expect(source.entities[1].customData).toEqual({ owner: 'ops' });
    const result = removeSceneEntities(source, ['group-a']);
    expect([result.entities.length, result.assets.length]).toEqual([0, 0]);
    expect(source.entities).toHaveLength(2);
  });
});

import { parseScene, type AssetVersion, type SceneDocument } from '@twin/contracts';

export function documentFor(asset?: AssetVersion): SceneDocument {
  return parseScene({
    schemaVersion: '1.0.0', projectId: 'industrial-demo', sceneId: 'test-scene', sceneRevision: 'draft', name: 'Test scene',
    coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
    assets: asset ? [{ assetId: asset.assetId, assetRevision: asset.assetRevision, contentHash: asset.contentHash, metadataHash: asset.metadataHash }] : [],
    entities: asset ? [{
      entityId: 'pump-001', name: 'Pump', kind: 'model', businessId: 'equipment-001', parentId: null,
      assetRef: { assetId: asset.assetId, assetRevision: asset.assetRevision }, transform: {},
    }] : [],
    bookmarks: [],
    environment: { background: '#101c2c', ground: true },
  });
}

/** Test accounts: one per role, username = role name, password = the generated secret. */
export function accountsOf(keys: { admin: string; editor: string; viewer: string }) {
  return (['admin', 'editor', 'viewer'] as const).map(role => ({ username: role, password: keys[role], role }));
}

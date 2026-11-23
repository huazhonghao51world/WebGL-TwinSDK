import { parseScene, type AssetVersion, type SceneDocument } from '@twin/contracts';

/** A version-pinned local scene usable by the editor and independent SDK consumers. */
export function createAssetScene(asset: AssetVersion, sceneId: string, name = asset.name): SceneDocument {
  return parseScene({
    schemaVersion: '1.0.0', projectId: 'industrial-demo', sceneId, sceneRevision: 'draft', name,
    coordinateSystem: { kind: 'local', unit: 'm', upAxis: 'Y', handedness: 'right' },
    assets: [{ assetId: asset.assetId, assetRevision: asset.assetRevision, contentHash: asset.contentHash, metadataHash: asset.metadataHash }],
    entities: [{
      entityId: 'model-root', name: asset.name, kind: 'model',
      assetRef: { assetId: asset.assetId, assetRevision: asset.assetRevision },
      transform: {}, customData: { assetUsage: 'background' },
    }],
    bookmarks: [], environment: { background: '#101c2c', ground: false },
  });
}

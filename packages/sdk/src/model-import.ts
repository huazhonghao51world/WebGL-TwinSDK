import { MAX_ASSET_BYTES, MAX_ASSET_MIB, TwinError } from '@twin/contracts';
import { sanitizeMaterialRanges } from './material-sanitize.js';

export interface ModelPreparationOptions {
  textures?: File[];
  fbxUnit?: 'm' | 'cm' | 'mm';
  fbxUpAxis?: 'Y' | 'Z';
  onProgress?: (stage: string) => void;
}

export interface PreparedModel {
  model: Blob;
  original: File;
  sourceFormat: 'glb' | 'fbx';
  warnings: string[];
}

/** Local browser conversion; the platform independently validates the resulting GLB. */
export async function prepareModel(file: File, options: ModelPreparationOptions = {}): Promise<PreparedModel> {
  const limit = MAX_ASSET_BYTES;
  const files = [file, ...(options.textures || [])];
  if (files.some(item => !item.size || item.size > limit) || files.reduce((sum, item) => sum + item.size, 0) > limit) {
    throw new TwinError('E_INVALID_ARGUMENT', `Model and textures must total 1 byte to ${MAX_ASSET_MIB} MiB`);
  }
  const format = file.name.split('.').pop()?.toLowerCase();
  if (format !== 'glb' && format !== 'fbx') throw new TwinError('E_UNSUPPORTED_ASSET', 'Only GLB and FBX are supported');
  if (format === 'glb') {
    if (options.textures?.length) throw new TwinError('E_INVALID_ARGUMENT', 'GLB must embed textures; do not supply separate images');
    return { model: file, original: file, sourceFormat: format, warnings: [] };
  }
  if (!options.fbxUnit || !options.fbxUpAxis) throw new TwinError('E_INVALID_ARGUMENT', 'Confirm FBX source unit and up axis before conversion');
  options.onProgress?.('读取 FBX 与贴图（本机转换，尚未上传）');
  const THREE = await import('three');
  const [{ FBXLoader }, { GLTFExporter }] = await Promise.all([
    import('three/addons/loaders/FBXLoader.js'), import('three/addons/exporters/GLTFExporter.js'),
  ]);
  const urls: string[] = [];
  const textures = new Map<string, string>();
  const basename = (name: string) => name.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
  const failures: string[] = [];
  const loaderWarnings: string[] = [];
  let root: import('three').Group | undefined;
  const ownedMaterials = new Set<import('three').Material>();
  const ownedTextures = new Set<import('three').Texture>();
  try {
    for (const texture of options.textures || []) {
      const key = basename(texture.name);
      if (textures.has(key)) throw new TwinError('E_INVALID_ARGUMENT', `Ambiguous texture filename: ${texture.name}`);
      if (!/\.(png|jpe?g|webp)$/i.test(texture.name)) throw new TwinError('E_UNSUPPORTED_ASSET', `Texture must be PNG, JPEG or WebP: ${texture.name}`);
      const url = URL.createObjectURL(texture);
      urls.push(url); textures.set(key, url);
    }
    const manager = new THREE.LoadingManager();
    let finishLoading: () => void = () => {};
    const loaded = new Promise<void>(resolve => { finishLoading = resolve; });
    manager.onLoad = finishLoading;
    manager.onError = url => { failures.push(`Texture decode failed: ${url.startsWith('blob:') ? 'embedded/local image' : basename(url)}`); };
    manager.setURLModifier(url => {
      if (url.startsWith('blob:')) { urls.push(url); return url; }
      if (url.startsWith('data:')) return url;
      const match = textures.get(basename(url));
      if (!match) throw new TwinError('E_UNSUPPORTED_ASSET', `Missing texture: ${basename(url)}. Select its PNG/JPEG/WebP file; external URLs are not fetched.`);
      return match;
    });
    // Keep the manager open during synchronous parsing, including texture-free assets.
    const sourceBytes = await file.arrayBuffer();
    manager.itemStart('twin-parse');
    const warn = console.warn;
    // FBXLoader exposes lossy-conversion diagnostics only through synchronous console warnings.
    console.warn = (...args: unknown[]) => {
      loaderWarnings.push(args.map(String).join(' ').slice(0, 2000));
      warn.apply(console, args);
    };
    try { root = new FBXLoader(manager).parse(sourceBytes, ''); }
    catch (error) {
      if (error instanceof TwinError) throw error;
      throw new TwinError('E_UNSUPPORTED_ASSET', `FBX parsing failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { console.warn = warn; manager.itemEnd('twin-parse'); }
    await loaded;
    if (loaderWarnings.some(message => /image type|texture/i.test(message))) {
      failures.push(...loaderWarnings.filter(message => /image type|texture/i.test(message)));
    }
    if (failures.length) throw new TwinError('E_UNSUPPORTED_ASSET', failures.join('; '));
    const warnings = [
      `FBX normalized locally with Three.js r180; declared source unit=${options.fbxUnit}, up=${options.fbxUpAxis}. Verify dimensions against a reference.`,
      'FBX materials are approximated as glTF PBR. Procedural shaders, constraints and non-baked animation are not fidelity-guaranteed.',
      ...loaderWarnings,
    ];
    let meshCount = 0;
    const sanitized = new Set<import('three').Material>();
    const fixCounts = { emissiveRemoved: 0, colorClamped: 0, opacityClamped: 0 };
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      meshCount++;
      const normalize = (material: import('three').Material): import('three').Material => {
        const converted = convert(material);
        if (!sanitized.has(converted)) {
          sanitized.add(converted);
          const fixes = sanitizeMaterialRanges(converted as never);
          for (const key of Object.keys(fixCounts) as Array<keyof typeof fixCounts>) if (fixes[key]) fixCounts[key]++;
        }
        return converted;
      };
      const convert = (material: import('three').Material): import('three').Material => {
        ownedMaterials.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) ownedTextures.add(value);
        if (!(material instanceof THREE.MeshPhongMaterial)) return material;
        const result = new THREE.MeshStandardMaterial({
          name: material.name, color: material.color, map: material.map, normalMap: material.normalMap,
          normalScale: material.normalScale, emissive: material.emissive, emissiveMap: material.emissiveMap,
          emissiveIntensity: material.emissiveIntensity, transparent: material.transparent, opacity: material.opacity,
          alphaTest: material.alphaTest, side: material.side, metalness: 0, roughness: 1,
        });
        if (material.alphaMap || material.bumpMap || material.specularMap) warnings.push(`Material ${material.name || '(unnamed)'} has alpha/bump/specular maps not preserved by this PBR conversion.`);
        ownedMaterials.add(result);
        return result;
      };
      object.material = Array.isArray(object.material) ? object.material.map(normalize) : normalize(object.material);
    });
    if (!meshCount) throw new TwinError('E_UNSUPPORTED_ASSET', 'FBX contains no mesh geometry');
    if (fixCounts.emissiveRemoved) warnings.push(`${fixCounts.emissiveRemoved} material(s) had emissive values outside glTF range [0,1]; treated as invalid exporter data and removed (surfaces keep base color).`);
    if (fixCounts.colorClamped) warnings.push(`${fixCounts.colorClamped} material(s) had base color outside [0,1]; clamped.`);
    if (fixCounts.opacityClamped) warnings.push(`${fixCounts.opacityClamped} material(s) had opacity outside [0,1]; clamped.`);
    const normalized = new THREE.Group();
    normalized.name = 'SourceCoordinateTransform';
    normalized.scale.setScalar({ m: 1, cm: 0.01, mm: 0.001 }[options.fbxUnit]);
    if (options.fbxUpAxis === 'Z') normalized.rotation.x = -Math.PI / 2;
    normalized.add(root);
    options.onProgress?.('转换为自包含 GLB');
    const result = await new GLTFExporter().parseAsync(normalized, {
      binary: true, animations: root.animations, onlyVisible: false, trs: true,
    });
    if (!(result instanceof ArrayBuffer)) throw new TwinError('E_UNSUPPORTED_ASSET', 'Converter did not produce binary GLB');
    if (result.byteLength > limit) throw new TwinError('E_INVALID_ARGUMENT', `Converted GLB exceeds ${MAX_ASSET_MIB} MiB`);
    return { model: new Blob([result], { type: 'model/gltf-binary' }), original: file, sourceFormat: format, warnings: [...new Set(warnings)].slice(0, 100) };
  } finally {
    root?.traverse(object => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          ownedMaterials.add(material);
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) ownedTextures.add(value);
        }
        if (object instanceof THREE.SkinnedMesh) object.skeleton.dispose();
      }
    });
    for (const material of ownedMaterials) material.dispose();
    for (const texture of ownedTextures) {
      const image: unknown = texture.image;
      if (image instanceof HTMLImageElement && image.src.startsWith('blob:')) URL.revokeObjectURL(image.src);
      texture.dispose();
    }
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

import { type AssetMetadata, type AssetImportOptions, type AssetReport, MAX_ASSET_BYTES, MAX_ASSET_MIB, parseMetadata, TwinError, z } from '@twin/contracts';
import validator from 'gltf-validator';
import { MeshoptDecoder } from 'meshoptimizer';

const MESHOPT = 'EXT_meshopt_compression';

export const PIPELINE_VERSION = 'p1-model-import-1';
export { MAX_ASSET_BYTES };
const Index = z.number().int().nonnegative();
const GltfSchema = z.object({
  asset: z.object({ version: z.literal('2.0') }).passthrough(),
  scene: Index.default(0),
  scenes: z.array(z.object({ nodes: z.array(Index).default([]) }).passthrough()).min(1),
  nodes: z.array(z.object({
    name: z.string().optional(), children: z.array(Index).default([]), mesh: Index.optional(), skin: Index.optional(),
  }).passthrough()).max(20000).default([]),
  meshes: z.array(z.object({
    primitives: z.array(z.object({
      attributes: z.record(Index), indices: Index.optional(), mode: Index.default(4),
    }).passthrough()).max(1000),
  }).passthrough()).max(20000).default([]),
  materials: z.array(z.unknown()).max(10000).default([]),
  // EXT_meshopt_compression 的回退 buffer 不含数据（extensions.EXT_meshopt_compression.fallback），因此允许 2 个。
  buffers: z.array(z.object({ byteLength: Index, uri: z.string().optional() }).passthrough()).max(2).default([]),
  bufferViews: z.array(z.object({
    buffer: Index, byteOffset: Index.default(0), byteLength: Index, byteStride: Index.optional(),
  }).passthrough()).default([]),
  accessors: z.array(z.object({
    bufferView: Index.optional(), byteOffset: Index.default(0), componentType: Index,
    count: Index.max(4_000_000), type: z.enum(['SCALAR', 'VEC2', 'VEC3', 'VEC4', 'MAT2', 'MAT3', 'MAT4']),
    sparse: z.unknown().optional(),
  }).passthrough()).default([]),
  images: z.array(z.object({ uri: z.string().optional(), bufferView: Index.optional() }).passthrough()).default([]),
  animations: z.array(z.object({
    name: z.string().optional(),
    samplers: z.array(z.object({ input: Index, output: Index }).passthrough()),
    channels: z.array(z.object({ sampler: Index, target: z.object({ node: Index.optional(), path: z.string() }).passthrough() }).passthrough()),
  }).passthrough()).default([]),
  extensionsRequired: z.array(z.string()).default([]),
}).passthrough();

const supported = new Set([
  'KHR_materials_unlit', 'KHR_materials_clearcoat', 'KHR_materials_transmission', 'KHR_materials_ior',
  'KHR_materials_specular', 'KHR_materials_sheen', 'KHR_materials_volume', 'KHR_materials_emissive_strength',
  'KHR_materials_iridescence', 'KHR_materials_anisotropy', 'KHR_texture_transform', 'KHR_mesh_quantization', MESHOPT,
  'EXT_texture_webp', 'EXT_texture_avif',
]);
function invalid(message: string): never { throw new TwinError('E_UNSUPPORTED_ASSET', message); }
function at<T>(list: T[], index: number, label: string): T {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) invalid(`Invalid ${label} index ${index}`);
  return list[index];
}

export async function inspectGlb(bytes: Uint8Array, input: AssetMetadata | AssetImportOptions): Promise<{ report: AssetReport; metadata: AssetMetadata }> {
  const automatic = 'mode' in input ? input : null;
  let metadata: AssetMetadata = 'mode' in input ? {
    schemaVersion: '1.0.0', assetId: input.assetId, name: input.name,
    coordinateSystem: { unit: 'm', upAxis: 'Y', handedness: 'right' },
    source: { format: input.sourceFormat, synthetic: false, licenseAcknowledged: true,
      description: 'Automatically mapped render nodes; business IDs, engineering dimensions and motion semantics require human acceptance.' },
    nodes: [], clips: [],
  } : input;
  if (bytes.byteLength < 20 || bytes.byteLength > MAX_ASSET_BYTES) invalid(`GLB must be between 20 bytes and ${MAX_ASSET_MIB} MiB`);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.getUint32(0, true) !== 0x46546c67 || data.getUint32(4, true) !== 2 ||
      data.getUint32(8, true) !== bytes.byteLength) invalid('Invalid GLB 2.0 header or length');
  let offset = 12;
  let json: unknown;
  let binary = new Uint8Array();
  let jsonSeen = false;
  let binarySeen = false;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) invalid('Truncated GLB chunk');
    const length = data.getUint32(offset, true);
    const type = data.getUint32(offset + 4, true);
    offset += 8;
    if (length % 4 !== 0 || offset + length > bytes.byteLength) invalid('Invalid GLB chunk length');
    const chunk = bytes.subarray(offset, offset + length);
    if (type === 0x4e4f534a) {
      if (jsonSeen || offset !== 20 || length > 64 * 1024 * 1024) invalid('Invalid or excessive GLB JSON chunk');
      jsonSeen = true;
      try { json = JSON.parse(new TextDecoder().decode(chunk)); }
      catch (error) {
        if (error instanceof SyntaxError) invalid('GLB JSON is malformed');
        throw error;
      }
    } else if (type === 0x004e4942) {
      if (binarySeen || !jsonSeen) invalid('Invalid GLB binary chunk order');
      binarySeen = true;
      binary = new Uint8Array(chunk);
    } else invalid('P0 only accepts standard JSON/BIN GLB chunks');
    offset += length;
  }
  const parsed = GltfSchema.safeParse(json);
  if (!parsed.success) invalid(`Invalid glTF structure: ${parsed.error.issues[0]?.message}`);
  const gltf = parsed.data;
  for (const extension of gltf.extensionsRequired) if (!supported.has(extension)) {
    invalid(`Required extension ${extension} is not enabled in P0; provide an uncompressed, self-contained GLB`);
  }
  if (gltf.buffers.some(buffer => buffer.uri) || gltf.images.some(image => image.uri)) {
    invalid('External and data-URI resources are not accepted; embed buffers and images in GLB bufferViews');
  }
  // GLB 的 BIN 块只对应 buffer 0；其余 buffer 只能是 meshopt 回退 buffer（无数据，仅被压缩 bufferView 引用）。
  const fallbacks = new Set<number>();
  gltf.buffers.forEach((buffer, index) => {
    const ext = (buffer as { extensions?: Record<string, { fallback?: boolean }> }).extensions?.[MESHOPT];
    if (index > 0 && !ext?.fallback) invalid('Only one GLB binary buffer is accepted (plus EXT_meshopt_compression fallback buffers)');
    if (ext?.fallback) fallbacks.add(index);
  });
  if (gltf.buffers.length && !fallbacks.has(0) && gltf.buffers[0].byteLength > binary.byteLength) invalid('Missing binary data');
  type Compressed = { buffer: number; byteOffset?: number; byteLength: number; byteStride: number; count: number; mode: string; filter?: string };
  const compressedOf = (view: (typeof gltf.bufferViews)[number]) => (view as { extensions?: Record<string, Compressed> }).extensions?.[MESHOPT];
  for (const view of gltf.bufferViews) {
    const compressed = compressedOf(view);
    if (fallbacks.has(view.buffer) && !compressed) invalid('BufferView reads a meshopt fallback buffer without decompression');
    if (compressed) {
      if (fallbacks.has(compressed.buffer)) invalid('Compressed data must reside in the GLB binary buffer');
      if ((compressed.byteOffset ?? 0) + compressed.byteLength > binary.byteLength) invalid('Compressed bufferView exceeds buffer bounds');
      if (view.byteLength !== compressed.count * compressed.byteStride) invalid('Compressed bufferView size mismatch');
      continue;
    }
    const buffer = at(gltf.buffers, view.buffer, 'buffer');
    if (view.byteOffset + view.byteLength > buffer.byteLength) invalid('BufferView exceeds buffer bounds');
  }
  if (gltf.bufferViews.some(view => compressedOf(view))) await MeshoptDecoder.ready;
  /** bufferView 的字节（meshopt 压缩视图在此解码，仅用于检查；存储与下发仍为原件）。 */
  const decoded = new Map<number, Uint8Array>();
  const viewBytes = (index: number): Uint8Array => {
    const view = at(gltf.bufferViews, index, 'bufferView');
    const compressed = compressedOf(view);
    if (!compressed) return binary.subarray(view.byteOffset, view.byteOffset + view.byteLength);
    let bytes = decoded.get(index);
    if (!bytes) {
      bytes = new Uint8Array(compressed.count * compressed.byteStride);
      const offset = compressed.byteOffset ?? 0;
      try { MeshoptDecoder.decodeGltfBuffer(bytes, compressed.count, compressed.byteStride, binary.subarray(offset, offset + compressed.byteLength), compressed.mode, compressed.filter); }
      catch { invalid('EXT_meshopt_compression data cannot be decoded'); }
      decoded.set(index, bytes);
    }
    return bytes;
  };
  const componentBytes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const sizes = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
  for (const accessor of gltf.accessors) {
    const width = componentBytes[accessor.componentType];
    if (!width) invalid('Unsupported accessor component type');
    if (accessor.bufferView === undefined || accessor.sparse) invalid('P0 importer requires dense accessors with bufferViews');
    const view = at(gltf.bufferViews, accessor.bufferView, 'bufferView');
    const matrixDimension = accessor.type.startsWith('MAT') ? Number(accessor.type.slice(3)) : 0;
    const elementBytes = matrixDimension ? Math.ceil(matrixDimension * width / 4) * 4 * matrixDimension : sizes[accessor.type] * width;
    const stride = view.byteStride ?? elementBytes;
    if (stride < elementBytes || accessor.byteOffset + Math.max(0, accessor.count - 1) * stride + (accessor.count ? elementBytes : 0) > view.byteLength) {
      invalid('Accessor exceeds bufferView bounds');
    }
  }
  for (const image of gltf.images) {
    if (image.bufferView === undefined) invalid('Image has no embedded bufferView');
    at(gltf.bufferViews, image.bufferView, 'image bufferView');
  }
  const parentIndices = new Map<number, number>();
  const nameIndices = new Map<string, number[]>();
  gltf.nodes.forEach((node, index) => {
    if (node.name) nameIndices.set(node.name, [...(nameIndices.get(node.name) || []), index]);
    if (node.mesh !== undefined) at(gltf.meshes, node.mesh, 'mesh');
    for (const child of node.children) {
      at(gltf.nodes, child, 'child');
      if (parentIndices.has(child)) invalid('Node has multiple parents');
      parentIndices.set(child, index);
    }
  });
  const active = at(gltf.scenes, gltf.scene, 'scene');
  const reachable = new Set<number>();
  const pending = active.nodes.map(index => ({ index, depth: 0 }));
  while (pending.length) {
    const item = pending.pop()!;
    at(gltf.nodes, item.index, 'scene node');
    if (item.depth > 256 || reachable.has(item.index)) invalid('Scene node cycle, repeated root or excessive depth');
    reachable.add(item.index);
    pending.push(...gltf.nodes[item.index].children.map(index => ({ index, depth: item.depth + 1 })));
  }
  if (automatic) {
    metadata.nodes = [...reachable].sort((a, b) => a - b).map(index => {
      const parent = parentIndices.get(index);
      const name = gltf.nodes[index].name || `node_${index}`;
      return {
        nodeKey: `node-${index}`, nodeIndex: index, nodeName: name, name,
        parentKey: parent !== undefined && reachable.has(parent) ? `node-${parent}` : null,
        pivot: [0, 0, 0], motionAxis: [0, 1, 0], explodeOffset: [0, 0, 0],
      };
    });
  }
  const metadataIndices = new Map<string, number>();
  const mappedIndices = new Set<number>();
  for (const node of metadata.nodes) {
    const matches = nameIndices.get(node.nodeName) || [];
    const index = node.nodeIndex ?? (matches.length === 1 ? matches[0] : -1);
    if (index < 0 || !reachable.has(index) || (gltf.nodes[index].name || `node_${index}`) !== node.nodeName) {
      invalid(`Node ${node.nodeKey} has no unique active glTF mapping; provide nodeIndex for duplicate names`);
    }
    if (mappedIndices.has(index)) invalid('Multiple semantic nodes map to the same glTF node');
    mappedIndices.add(index);
    metadataIndices.set(node.nodeKey, index);
  }
  for (const node of metadata.nodes) {
    if (!node.parentKey) continue;
    const expected = metadataIndices.get(node.parentKey);
    let parent = parentIndices.get(metadataIndices.get(node.nodeKey)!);
    while (parent !== undefined && parent !== expected) parent = parentIndices.get(parent);
    if (parent !== expected) invalid(`Semantic parent mismatch for ${node.nodeKey}`);
  }
  let triangles = 0;
  for (const mesh of gltf.meshes) for (const primitive of mesh.primitives) {
    for (const index of Object.values(primitive.attributes)) at(gltf.accessors, index, 'attribute');
    const countIndex = primitive.indices ?? primitive.attributes.POSITION;
    if (countIndex === undefined) invalid('Mesh primitive has no positions');
    const accessor = at(gltf.accessors, countIndex, 'primitive accessor');
    if (primitive.mode === 4) triangles += Math.floor(accessor.count / 3);
    else if (primitive.mode === 5 || primitive.mode === 6) triangles += Math.max(0, accessor.count - 2);
  }
  const clipNames: string[] = [];
  gltf.animations.forEach((animation, index) => {
    const name = animation.name || `animation_${index}`;
    clipNames.push(name);
    let duration = 0;
    for (const sampler of animation.samplers) {
      const accessor = at(gltf.accessors, sampler.input, 'animation input');
      at(gltf.accessors, sampler.output, 'animation output');
      if (accessor.type !== 'SCALAR' || accessor.componentType !== 5126 || accessor.bufferView === undefined) invalid('Invalid animation time accessor');
      const view = at(gltf.bufferViews, accessor.bufferView, 'animation bufferView');
      const source = viewBytes(accessor.bufferView);
      const times = new DataView(source.buffer, source.byteOffset, source.byteLength);
      let previous = -Infinity;
      for (let sample = 0; sample < accessor.count; sample++) {
        const time = times.getFloat32(accessor.byteOffset + sample * (view.byteStride ?? 4), true);
        if (!Number.isFinite(time) || time < 0 || time <= previous) invalid('Animation times must be finite, nonnegative and strictly increasing');
        previous = time;
        duration = Math.max(duration, time * 1000);
      }
    }
    for (const channel of animation.channels) {
      at(animation.samplers, channel.sampler, 'animation sampler');
      if (channel.target.node !== undefined && !reachable.has(channel.target.node)) invalid('Animation targets an inactive node');
    }
    if (automatic) metadata.clips.push({ name, durationMs: duration });
    const declared = metadata.clips.find(clip => clip.name === name);
    if (!declared || Math.abs(declared.durationMs - duration) > 1) invalid(`Animation metadata missing or duration mismatch: ${name}`);
  });
  if (metadata.clips.some(clip => !clipNames.includes(clip.name))) invalid('Metadata references an absent animation');
  if (!gltf.meshes.length || ![...reachable].some(index => gltf.nodes[index].mesh !== undefined)) invalid('Active scene has no mesh geometry');
  metadata = parseMetadata(metadata);
  const validation = z.object({
    issues: z.object({
      numErrors: z.number().int().nonnegative(), numWarnings: z.number().int().nonnegative(),
      messages: z.array(z.object({ code: z.string(), message: z.string(), severity: z.number() }).passthrough()),
    }).passthrough(),
  }).passthrough().parse(await validator.validateBytes(bytes, {
    maxIssues: 30,
    externalResourceFunction: async () => { throw new TwinError('E_UNSUPPORTED_ASSET', 'External resources are not allowed'); },
  }));
  // Errors confined to an optional (not extensionsRequired) punctual-lights extension do not affect geometry; the
  // runtime tolerates them, so they become report warnings instead of rejecting a hash-locked delivery.
  const errors = validation.issues.messages.filter(item => item.severity === 0);
  const tolerated = !gltf.extensionsRequired.includes('KHR_lights_punctual') && errors.length === validation.issues.numErrors &&
    errors.length > 0 && errors.every(item => item.code.startsWith('KHR_LIGHTS_PUNCTUAL_'));
  if (validation.issues.numErrors && !tolerated) {
    const issue = errors.find(item => !item.code.startsWith('KHR_LIGHTS_PUNCTUAL_')) || errors[0];
    invalid(`Khronos glTF validation failed: ${issue?.code || 'INVALID_GLTF'}: ${issue?.message || 'Asset has format errors'}`);
  }
  const report: AssetReport = {
    pipelineVersion: PIPELINE_VERSION, bytes: bytes.byteLength, triangles, meshes: gltf.meshes.length,
    materials: gltf.materials.length, nodes: gltf.nodes.length, mappedNodes: metadata.nodes.length,
    hasSkins: gltf.nodes.some(node => node.skin !== undefined),
    animations: clipNames, requiredExtensions: gltf.extensionsRequired, synthetic: metadata.source.synthetic,
    validation: { validatorVersion: validator.version(), errors: validation.issues.numErrors, warnings: validation.issues.numWarnings },
    warnings: [
      'Server validates normalized GLB. Geometry optimization and engineering fidelity acceptance are not performed.',
      ...(automatic ? ['Generated node keys are stable within this asset revision, not cross-export BOM identifiers.', ...automatic.warnings] : []),
      ...(metadata.source.synthetic ? ['Synthetic development fixture; not real-asset fidelity acceptance.'] : []),
      ...(metadata.nodes.length < reachable.size ? ['Some render nodes inherit their nearest mapped semantic ancestor.'] : []),
      ...(tolerated ? errors.map(issue => `Tolerated optional-extension error ${issue.code}: ${issue.message}`) : []),
      ...validation.issues.messages.filter(issue => issue.severity === 1).slice(0, 10).map(issue => `${issue.code}: ${issue.message}`),
    ],
  };
  return { report, metadata: { ...metadata, nodes: metadata.nodes.map(node => ({ ...node, nodeIndex: metadataIndices.get(node.nodeKey)! })) } };
}

import * as THREE from 'three';
import {
  TwinError, parseWith, removeSceneEntities, uuid, z,
  type SceneDocument, type SceneEntity, type Vec3,
} from '@twin/contracts';
import type { SceneGraph } from '../graph.js';
import { lazyMatrix, pickingRaycaster } from '../picking.js';
import { createEntity, Entity, Static, type EntityEvent, type EntityEventKind, type EntityHost } from './entity.js';
import { createRenderer, PathRenderer, PoiRenderer, type CoveringRenderer, type FrameContext } from './coverings.js';
import { PoiLayer } from './poi-layer.js';
import { MotionController } from './motion.js';
import {
  COVERING_TYPES, ENTITY_TYPES, EntitySchemas, HighlightOptionsSchema, LOCATED_TYPES, OutlineOptionsSchema, TRANSFORM_TYPES, parseHexa,
  type CoveringType, type EntityData, type EntityType, type HighlightOptions, type OutlineOptions, type Rotator,
} from './schema.js';

export interface EntityManagerContext {
  world: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  layer: HTMLElement;
  graph(): SceneGraph;
  peekGraph(): SceneGraph | null;
  document(): SceneDocument;
  /** Applies model patches in place (transform, visibility, naming). */
  patchModels(patches: Array<{ entityId: string; patch: Partial<SceneEntity> }>): void;
  /** Reloads the scene document while keeping runtime coverings. */
  reload(document: SceneDocument): Promise<void>;
  setOutlines(groups: Array<{ id: string; entityIds: string[]; color: string; occluded: boolean }>): void;
  setHighlight(entityId: string, color: string | null): void;
  emit(name: string, event: unknown): void;
}
type Target = Entity | string;
type Covering = { entity: Entity; data: EntityData; renderer: CoveringRenderer };
const MAX_COVERINGS = 20000;
const ADD_SLICE_MS = 8;
/** A macrotask boundary (lets the browser render and handle input) without setTimeout's nesting clamp. */
function yieldToBrowser(): Promise<void> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(null);
  });
}
const STYLE_KEYS = new Set(['poiStyle', 'windowStyle', 'rangeStyle', 'pathStyle', 'parabolaStyle', 'text3DStyle', 'heatMapStyle', 'highlightAreaStyle', 'rotator', 'polygon2D', 'circlePolygon2D', 'polyline', 'placement', 'vtkStyle', 'vtkPlayer', 'vtkVolume']);

function deg(value: number): number { return THREE.MathUtils.radToDeg(value); }
function rad(value: number): number { return THREE.MathUtils.degToRad(value); }
function mergePatch(current: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === 'visible2D' && value && typeof value === 'object') {
      const base = (current.visible2D || {}) as Record<string, Record<string, unknown>>;
      const merged: Record<string, unknown> = { ...base };
      for (const [part, partValue] of Object.entries(value as Record<string, unknown>)) merged[part] = { ...(base[part] || {}), ...(partValue as object) };
      next.visible2D = merged;
    } else if (STYLE_KEYS.has(key) && value && typeof value === 'object' && !Array.isArray(value) && current[key] && typeof current[key] === 'object') {
      const preset = (value as { preset?: unknown }).preset;
      // Switching to another preset restarts from that preset's defaults instead of keeping the old style's fields.
      const switched = (key === 'pathStyle' || key === 'rangeStyle') && preset !== undefined && preset !== (current[key] as { preset?: unknown }).preset;
      next[key] = switched ? { ...(value as object) } : { ...(current[key] as object), ...(value as object) };
    } else next[key] = value;
  }
  return next;
}

/** Owns every entity in the Viewer: published models (type Static) and runtime coverings. */
export class EntityManager implements EntityHost {
  private readonly coverings = new Map<string, Covering>();
  private readonly statics = new Map<string, Static>();
  private readonly lockedStatics = new Set<string>();
  private readonly listeners = new Map<string, Map<EntityEventKind, Set<(event: EntityEvent) => void>>>();
  private readonly outlined = new Map<string, { color: string; occluded: boolean }>();
  private readonly highlighted = new Map<string, string>();
  private readonly group = new THREE.Group();
  private hovered: Entity | null = null;
  private readonly downRay = pickingRaycaster();
  /** Draws every POI in two instanced calls. */
  private readonly pois: PoiLayer;
  /** Entity motion (wdpapi Animation + Bound MoveAlongPath). */
  readonly motion: MotionController;

  constructor(private readonly ctx: EntityManagerContext) {
    this.group.name = 'twin-coverings';
    // [native-three 0.5.6] 惰性矩阵更新已注释。
    // lazyMatrix(this.group);
    ctx.world.add(this.group);
    this.pois = new PoiLayer(ctx.renderer, this.group);
    this.motion = new MotionController({
      resolve: target => this.resolve(target)[0],
      target: entity => {
        if (entity.type === 'Static') {
          const graph = this.ctx.graph();
          const render = graph.entity(entity.eid!);
          return { object: render.root, sync: () => graph.syncEntity(render) };
        }
        const renderer = this.coverings.get(entity.eid!)!.renderer;
        return { object: renderer.object, sync: () => renderer.sync?.() };
      },
      restore: entity => {
        if (entity.type === 'Static') {
          const definition = this.ctx.document().entities.find(item => item.entityId === entity.eid)!;
          this.ctx.patchModels([{ entityId: entity.eid!, patch: { transform: structuredClone(definition.transform) } }]);
        } else {
          const covering = this.coverings.get(entity.eid!);
          if (covering) void this.render(covering);
        }
      },
      commit: async (entity, pose) => { await this.updates([{ entity, data: pose as Record<string, unknown> }]); },
      pathPoints: path => {
        const renderer = this.coverings.get(path.eid!)?.renderer;
        if (!(renderer instanceof PathRenderer)) throw new TwinError('E_INVALID_ARGUMENT', 'path must be a Path entity in the scene');
        return renderer.points;
      },
      setPathProgress: (path, fraction) => {
        const renderer = this.coverings.get(path.eid || '')?.renderer;
        if (renderer instanceof PathRenderer) renderer.setProgress(fraction);
      },
      emit: (name, payload) => this.ctx.emit(name, payload),
    });
  }

  /* ----------------------------------------------------------------- model sync */

  private staticData(definition: SceneEntity): EntityData {
    const t = definition.transform;
    return {
      type: 'Static', eid: definition.entityId, entityName: definition.name, customId: definition.businessId || '',
      customData: structuredClone(definition.customData ?? {}), parentEid: definition.parentId, bVisible: definition.visible,
      bLocked: this.lockedStatics.has(definition.entityId),
      location: [...t.position] as Vec3, rotator: { pitch: deg(t.rotation[0]), yaw: deg(t.rotation[1]), roll: deg(t.rotation[2]) },
      scale3d: [...t.scale] as Vec3, asset: { ...definition.assetRef! },
    };
  }
  /** Re-binds Static wrappers to the current document; existing wrappers keep their identity. */
  syncModels(document: SceneDocument | null): void {
    const seen = new Set<string>();
    for (const definition of document?.entities || []) {
      if (definition.kind !== 'model' || !definition.assetRef) continue;
      seen.add(definition.entityId);
      let entity = this.statics.get(definition.entityId);
      const data = this.staticData(definition) as Extract<EntityData, { type: 'Static' }>;
      if (!entity) { entity = new Static({ ...data, eid: undefined } as never); this.statics.set(definition.entityId, entity); }
      entity.attach(this, data);
    }
    for (const [eid, entity] of this.statics) {
      if (seen.has(eid)) continue;
      entity.attach(null, null);
      this.statics.delete(eid);
      this.lockedStatics.delete(eid);
      this.outlined.delete(eid);
      this.highlighted.delete(eid);
    }
    if (document) this.reapplyModelStyles();
  }
  private reapplyModelStyles(): void {
    for (const [eid, color] of this.highlighted) if (this.statics.has(eid)) this.ctx.setHighlight(eid, color);
    this.applyOutlines();
  }
  private applyOutlines(): void {
    const groups = new Map<string, { color: string; occluded: boolean; entityIds: string[] }>();
    for (const [eid, style] of this.outlined) {
      if (!this.statics.has(eid)) continue;
      const key = `${style.color}-${style.occluded}`;
      const group = groups.get(key) || { ...style, entityIds: [] };
      group.entityIds.push(eid);
      groups.set(key, group);
    }
    this.ctx.setOutlines([...groups.values()].map((group, index) => ({ id: `entity-outline-${index}`, ...group })));
  }

  /* ------------------------------------------------------------------- lookup */

  all(): Entity[] { return [...this.statics.values(), ...[...this.coverings.values()].map(item => item.entity)]; }
  private find(eid: string): Entity | null { return this.statics.get(eid) || this.coverings.get(eid)?.entity || null; }
  private resolve(targets: Target | Target[]): Entity[] {
    const list = Array.isArray(targets) ? targets : [targets];
    return list.map(target => {
      const eid = typeof target === 'string' ? target : target?.eid;
      const entity = eid ? this.find(eid) : null;
      if (!entity) throw new TwinError('E_ENTITY_NOT_FOUND', `Entity ${typeof target === 'string' ? target : target?.type || '?'} is not in the scene`);
      return entity;
    });
  }
  getByEids(eids: string[]): Entity[] { return parseWith(z.array(z.string()).max(100000), eids).map(eid => this.find(eid)).filter((entity): entity is Entity => entity !== null); }
  getByCustomId(customIds: string[]): Entity[] { const set = new Set(parseWith(z.array(z.string()), customIds)); return this.all().filter(entity => set.has(entity.customId)); }
  getByEntityName(names: string[]): Entity[] { const set = new Set(parseWith(z.array(z.string()), names)); return this.all().filter(entity => set.has(entity.entityName)); }
  getByTypes(types: string[]): Entity[] {
    const set = new Set(parseWith(z.array(z.enum(ENTITY_TYPES)), types));
    return this.all().filter(entity => set.has(entity.type));
  }
  getTypesByEids(eids: string[]): Record<string, EntityType> {
    return Object.fromEntries(this.getByEids(eids).map(entity => [entity.eid!, entity.type]));
  }
  staticEntity(entityId: string): Static | null { return this.statics.get(entityId) || null; }
  get coveringCount(): number { return this.coverings.size; }

  /* ---------------------------------------------------------------- creation */

  private validate(type: EntityType, value: Record<string, unknown>): EntityData {
    const parsed = parseWith(EntitySchemas[type] as z.ZodTypeAny, value) as EntityData;
    if (type === 'Range') {
      const range = parsed as Extract<EntityData, { type: 'Range' }>;
      if (Boolean(range.polygon2D) === Boolean(range.circlePolygon2D)) throw new TwinError('E_INVALID_ARGUMENT', 'Range requires exactly one of polygon2D or circlePolygon2D');
    }
    return { ...parsed, type } as EntityData;
  }
  private newEid(type: EntityType, requested: string | undefined, reserved: Set<string>): string {
    if (requested) {
      if (this.find(requested) || reserved.has(requested)) throw new TwinError('E_INVALID_ARGUMENT', `eid ${requested} already exists`);
      return requested;
    }
    let eid: string;
    do eid = `${type.toLowerCase()}-${uuid().slice(0, 8)}`; while (this.find(eid) || reserved.has(eid));
    return eid;
  }
  /** wdpapi Scene.Add: accepts entity instances or `{ type, ...options }` JSON. */
  async add(items: Array<Entity | ({ type: string } & Record<string, unknown>)>): Promise<Entity[]> {
    this.ctx.graph();
    const entities = items.map(item => item instanceof Entity ? item : createEntity(item));
    const reserved = new Set<string>();
    const prepared = entities.map(entity => {
      if (entity.inScene) throw new TwinError('E_INVALID_ARGUMENT', `${entity.type} ${entity.eid} is already in the scene`);
      const input = structuredClone(entity.input) as Record<string, unknown>;
      const eid = this.newEid(entity.type, input.eid as string | undefined, reserved);
      reserved.add(eid);
      return { entity, data: { ...this.validate(entity.type, { ...input, eid }), eid } as EntityData };
    });
    if (this.coverings.size + prepared.filter(item => item.entity.type !== 'Static').length > MAX_COVERINGS) {
      throw new TwinError('E_QUEUE_LIMIT', `At most ${MAX_COVERINGS} coverings are supported`);
    }
    const models = prepared.filter(item => item.entity.type === 'Static');
    if (models.length) await this.addModels(models.map(item => item.data as Extract<EntityData, { type: 'Static' }>));
    let slice = performance.now();
    for (const item of prepared) {
      // Bulk creation yields to the browser every few milliseconds so rendering and input keep running.
      if (performance.now() - slice > ADD_SLICE_MS) { await yieldToBrowser(); slice = performance.now(); }
      if (item.entity.type === 'Static') {
        const wrapper = this.statics.get(item.data.eid)!;
        this.statics.set(item.data.eid, item.entity as Static);
        item.entity.attach(this, wrapper.getData());
        wrapper.attach(null, null);
        continue;
      }
      const renderer = createRenderer(item.entity.type as CoveringType, this.ctx.layer, this.pois);
      renderer.object.userData.eid = item.data.eid;
      this.group.add(renderer.object);
      const covering: Covering = { entity: item.entity, data: item.data, renderer };
      this.coverings.set(item.data.eid, covering);
      item.entity.attach(this, item.data as never);
      try { await this.render(covering); }
      catch (error) { this.dropCovering(item.data.eid); throw error; }
    }
    return prepared.map(item => item.entity);
  }
  /** wdpapi Scene.Create(defaultParam, batchParams). */
  async create(defaults: { type: string } & Record<string, unknown>, batch: Array<Record<string, unknown>>): Promise<Entity[]> {
    if (!defaults?.type) throw new TwinError('E_INVALID_ARGUMENT', 'Create requires defaults.type');
    const list = parseWith(z.array(z.record(z.unknown())).min(1).max(MAX_COVERINGS), batch);
    return this.add(list.map(item => mergePatch(defaults, item) as { type: string } & Record<string, unknown>));
  }
  private async addModels(models: Array<Extract<EntityData, { type: 'Static' }>>): Promise<void> {
    const document = structuredClone(this.ctx.document());
    for (const model of models) {
      const ref = document.assets.find(asset => asset.assetId === model.asset.assetId && asset.assetRevision === model.asset.assetRevision);
      if (!ref) throw new TwinError('E_INVALID_ARGUMENT', `Asset ${model.asset.assetId}@${model.asset.assetRevision} is not referenced by the scene`);
      document.entities.push({
        entityId: model.eid, name: model.entityName || model.eid, kind: 'model', parentId: model.parentEid,
        ...(model.customId ? { businessId: model.customId } : {}), customData: model.customData,
        assetRef: { ...model.asset }, transform: { position: model.location, rotation: [rad(model.rotator.pitch), rad(model.rotator.yaw), rad(model.rotator.roll)], scale: model.scale3d },
        visible: model.bVisible, renderMode: 'standard', material: {},
      } as SceneEntity);
      if (model.bLocked) this.lockedStatics.add(model.eid);
    }
    await this.ctx.reload(document);
  }
  private async render(covering: Covering): Promise<void> {
    await covering.renderer.update(covering.data as never);
    covering.renderer.object.visible = covering.data.bVisible;
    covering.renderer.object.userData.entityVisible = covering.data.bVisible;
    covering.renderer.sync?.();
  }

  /* ------------------------------------------------------------------ updates */

  async updateEntities(targets: Entity[], patch: Record<string, unknown>): Promise<void> {
    await this.updates(targets.map(entity => ({ entity, data: patch })));
  }
  async updates(items: Array<{ entity: Target; data: Record<string, unknown> }>): Promise<Entity[]> {
    this.ctx.graph();
    const resolved = items.map(item => {
      if (!item?.data || typeof item.data !== 'object') throw new TwinError('E_INVALID_ARGUMENT', 'Update data must be an object');
      if ('eid' in item.data || 'type' in item.data) throw new TwinError('E_INVALID_ARGUMENT', 'eid and type cannot be updated');
      const entity = this.resolve(item.entity)[0];
      const current = entity.getData() as Record<string, unknown>;
      const { type: _type, ...rest } = current;
      const data = { ...this.validate(entity.type, mergePatch(rest, item.data)), eid: entity.eid! } as EntityData;
      return { entity, data };
    });
    const modelPatches: Array<{ entityId: string; patch: Partial<SceneEntity> }> = [];
    let reloadDocument: SceneDocument | null = null;
    for (const { entity, data } of resolved) {
      if (entity.type !== 'Static') continue;
      const model = data as Extract<EntityData, { type: 'Static' }>;
      if (model.bLocked) this.lockedStatics.add(model.eid); else this.lockedStatics.delete(model.eid);
      const definition = this.ctx.document().entities.find(item => item.entityId === model.eid)!;
      const patch: Partial<SceneEntity> = {
        transform: { position: model.location, rotation: [rad(model.rotator.pitch), rad(model.rotator.yaw), rad(model.rotator.roll)], scale: model.scale3d },
        visible: model.bVisible,
      };
      const structural = model.entityName !== definition.name || model.customId !== (definition.businessId || '') ||
        model.parentEid !== definition.parentId || model.asset.assetId !== definition.assetRef?.assetId ||
        model.asset.assetRevision !== definition.assetRef?.assetRevision || JSON.stringify(model.customData) !== JSON.stringify(definition.customData ?? {});
      if (structural) {
        reloadDocument ??= structuredClone(this.ctx.document());
        const index = reloadDocument.entities.findIndex(item => item.entityId === model.eid);
        const { businessId: _businessId, ...base } = reloadDocument.entities[index];
        reloadDocument.entities[index] = {
          ...base, ...patch, name: model.entityName || model.eid, parentId: model.parentEid, assetRef: { ...model.asset }, customData: model.customData,
          ...(model.customId ? { businessId: model.customId } : {}),
        } as SceneEntity;
      } else modelPatches.push({ entityId: model.eid, patch });
    }
    if (reloadDocument) {
      for (const { entityId, patch } of modelPatches) {
        const index = reloadDocument.entities.findIndex(item => item.entityId === entityId);
        reloadDocument.entities[index] = { ...reloadDocument.entities[index], ...patch };
      }
      await this.ctx.reload(reloadDocument);
    } else if (modelPatches.length) {
      this.ctx.patchModels(modelPatches);
      this.syncModels(this.ctx.document());
    }
    for (const { entity, data } of resolved) {
      if (entity.type === 'Static') continue;
      const covering = this.coverings.get(entity.eid!)!;
      covering.data = data;
      entity.setState(data as never);
      await this.render(covering);
    }
    return resolved.map(item => item.entity);
  }
  update(targets: Target | Target[], patch: Record<string, unknown>): Promise<Entity[]> { return this.updates(this.resolve(targets).map(entity => ({ entity, data: patch }))); }
  updateByCustomId(customIds: string[], patch: Record<string, unknown>): Promise<Entity[]> { return this.update(this.getByCustomId(customIds), patch); }
  updateByEntityName(names: string[], patch: Record<string, unknown>): Promise<Entity[]> { return this.update(this.getByEntityName(names), patch); }
  /** wdpapi UpdateByCustomIds: each item carries its own customId plus the fields to change. */
  updateByCustomIds(items: Array<{ customId: string } & Record<string, unknown>>): Promise<Entity[]> {
    return this.updates(items.flatMap(({ customId, ...data }) => this.getByCustomId([customId]).map(entity => ({ entity, data }))));
  }
  updateByEntityNames(items: Array<{ entityName: string } & Record<string, unknown>>): Promise<Entity[]> {
    return this.updates(items.flatMap(({ entityName, ...data }) => this.getByEntityName([entityName]).map(entity => ({ entity, data }))));
  }
  private requireTypes(entities: Entity[], types: ReadonlySet<EntityType>, field: string): void {
    const bad = entities.find(entity => !types.has(entity.type));
    if (bad) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `${bad.type} has no ${field}`);
  }
  setLocation(targets: Target[], location: Vec3): Promise<Entity[]> { const list = this.resolve(targets); this.requireTypes(list, LOCATED_TYPES, 'location'); return this.update(list, { location }); }
  setLocations(items: Array<{ entity: Target; location: Vec3 }>): Promise<Entity[]> {
    const list = items.map(item => ({ entity: this.resolve(item.entity)[0], data: { location: item.location } }));
    this.requireTypes(list.map(item => item.entity), LOCATED_TYPES, 'location');
    return this.updates(list);
  }
  setRotator(targets: Target[], rotator: Partial<Rotator>): Promise<Entity[]> { const list = this.resolve(targets); this.requireTypes(list, TRANSFORM_TYPES, 'rotator'); return this.update(list, { rotator }); }
  setScale3d(targets: Target[], scale3d: Vec3): Promise<Entity[]> { const list = this.resolve(targets); this.requireTypes(list, TRANSFORM_TYPES, 'scale3d'); return this.update(list, { scale3d }); }
  setVisible(targets: Target[], bVisible = true): Promise<Entity[]> { return this.update(this.resolve(targets), { bVisible }); }
  setLocked(targets: Target[], bLocked = true): Promise<Entity[]> { return this.update(this.resolve(targets), { bLocked }); }

  /* ---------------------------------------------------------------- deletion */

  private dropCovering(eid: string): void {
    const covering = this.coverings.get(eid);
    if (!covering) return;
    covering.renderer.dispose();
    covering.entity.attach(null, null);
    this.coverings.delete(eid);
    this.listeners.delete(eid);
    if (this.hovered === covering.entity) this.hovered = null;
  }
  async deleteEntities(targets: Entity[]): Promise<void> {
    const list = this.resolve(targets);
    const models = list.filter(entity => entity.type === 'Static').map(entity => entity.eid!);
    for (const entity of list) if (entity.type !== 'Static') this.dropCovering(entity.eid!);
    if (models.length) {
      for (const eid of models) { this.listeners.delete(eid); this.outlined.delete(eid); this.highlighted.delete(eid); }
      await this.ctx.reload(removeSceneEntities(structuredClone(this.ctx.document()), models));
    }
  }
  async delete(targets: Target | Target[]): Promise<number> { const list = this.resolve(targets); await this.deleteEntities(list); return list.length; }
  async clearByEids(eids: string[]): Promise<number> { const list = this.getByEids(eids); await this.deleteEntities(list); return list.length; }
  async clearByCustomId(customIds: string[]): Promise<number> { const list = this.getByCustomId(customIds); await this.deleteEntities(list); return list.length; }
  async clearByEntityName(names: string[]): Promise<number> { const list = this.getByEntityName(names); await this.deleteEntities(list); return list.length; }
  async clearByTypes(types: string[]): Promise<number> { const list = this.getByTypes(types); await this.deleteEntities(list); return list.length; }
  /** wdpapi Scene.Clear(entityTypesToIgnore). */
  async clear(typesToIgnore: string[] = []): Promise<number> {
    const ignore = new Set(parseWith(z.array(z.enum(ENTITY_TYPES)), typesToIgnore));
    return this.clearByTypes(ENTITY_TYPES.filter(type => !ignore.has(type)));
  }
  coveringsOf(type?: CoveringType): Entity[] {
    if (type !== undefined) parseWith(z.enum(COVERING_TYPES), type);
    return [...this.coverings.values()].filter(item => !type || item.entity.type === type).map(item => item.entity);
  }
  /** Drops every covering without touching the scene document (scene switch / dispose). */
  disposeCoverings(): void { for (const eid of [...this.coverings.keys()]) this.dropCovering(eid); }

  /* ------------------------------------------------------------ outline/highlight */

  outline(targets: Target[], options: OutlineOptions): void {
    const list = this.resolve(targets);
    const parsed = parseWith(OutlineOptionsSchema, options);
    const unsupported = list.find(entity => entity.type !== 'Static');
    if (unsupported) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `SetEntityOutline supports model entities; ${unsupported.type} is a screen or effect covering`);
    for (const entity of list) {
      if (parsed.bOutline) this.outlined.set(entity.eid!, { color: parseHexa(parsed.color).rgb, occluded: parsed.bCanbeOccluded });
      else this.outlined.delete(entity.eid!);
    }
    this.applyOutlines();
  }
  highlight(targets: Target[], options: HighlightOptions): void {
    const list = this.resolve(targets);
    const parsed = parseWith(HighlightOptionsSchema, options);
    const unsupported = list.find(entity => entity.type !== 'Static');
    if (unsupported) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `SetEntityHighlight supports model entities; ${unsupported.type} has its own style colours`);
    for (const entity of list) {
      const color = parsed.bHighlight ? parseHexa(parsed.color).rgb : null;
      if (color) this.highlighted.set(entity.eid!, color); else this.highlighted.delete(entity.eid!);
      this.ctx.setHighlight(entity.eid!, color);
    }
  }
  outlinedEids(): string[] { return [...this.outlined.keys()]; }
  highlightedEids(): string[] { return [...this.highlighted.keys()]; }
  clearStyles(): void {
    const highlighted = [...this.highlighted.keys()];
    this.highlighted.clear();
    for (const eid of highlighted) if (this.statics.has(eid)) this.ctx.setHighlight(eid, null);
    this.outlined.clear();
    this.applyOutlines();
  }

  /* ----------------------------------------------------------------- geometry */

  box(target: Target): THREE.Box3 {
    const entity = this.resolve(target)[0];
    if (entity.type === 'Static') return this.ctx.graph().box({ entityId: entity.eid! });
    return this.coverings.get(entity.eid!)!.renderer.bounds();
  }
  getBoundingBox(targets: Target[]): Array<{ eid: string; min: Vec3; max: Vec3; center: Vec3; size: Vec3 }> {
    return this.resolve(targets).map(entity => {
      const box = this.box(entity);
      const center = box.getCenter(new THREE.Vector3()); const size = box.getSize(new THREE.Vector3());
      return { eid: entity.eid!, min: box.min.toArray() as Vec3, max: box.max.toArray() as Vec3, center: center.toArray() as Vec3, size: size.toArray() as Vec3 };
    });
  }
  /** wdpapi SnapTo: casts a ray straight down from 1000 m above the entity onto models and the ground plane. */
  async snapTo(targets: Entity[]): Promise<void> {
    const list = this.resolve(targets);
    this.requireTypes(list, LOCATED_TYPES, 'location');
    const graph = this.ctx.graph();
    await this.updates(list.map(entity => {
      const location = entity.getLocation();
      this.downRay.set(new THREE.Vector3(location[0], location[1] + 1000, location[2]), new THREE.Vector3(0, -1, 0));
      const hit = graph.intersect(this.downRay).find(item => {
        const ref = graph.hit(item);
        return ref !== null && ref.entityId !== entity.eid;
      });
      return { entity, data: { location: [location[0], hit ? hit.point.y : 0, location[2]] } };
    }));
  }

  /* ------------------------------------------------------------------- events */

  listen(entity: Entity, kind: EntityEventKind, listener: (event: EntityEvent) => void): () => void {
    const eid = this.resolve(entity)[0].eid!;
    const byKind = this.listeners.get(eid) || new Map<EntityEventKind, Set<(event: EntityEvent) => void>>();
    this.listeners.set(eid, byKind);
    const set = byKind.get(kind) || new Set();
    byKind.set(kind, set);
    set.add(listener);
    return () => { set.delete(listener); };
  }
  listenerCount(): number { let count = 0; for (const byKind of this.listeners.values()) for (const set of byKind.values()) count += set.size; return count; }
  /** True when some per-entity listener wants mouseenter/mouseout (decides whether hover must raycast models). */
  hasHoverListeners(): boolean {
    for (const byKind of this.listeners.values()) if (byKind.get('mouseenter')?.size || byKind.get('mouseout')?.size) return true;
    return false;
  }
  dispatch(kind: EntityEventKind, event: EntityEvent): void {
    this.ctx.emit(`entity.${kind}` as 'entity.click', event);
    for (const listener of [...(this.listeners.get(event.eid)?.get(kind) || [])]) {
      try { listener(event); } catch (error) { console.error(`Twin entity ${kind} handler failed`, error); }
    }
  }
  /** Picks the nearest unlocked, visible covering under the ray. */
  pick(ray: THREE.Raycaster): { entity: Entity; position: Vec3; distance: number } | null {
    const candidates: THREE.Object3D[] = [];
    for (const covering of this.coverings.values()) {
      if (covering.data.bLocked || !covering.data.bVisible || covering.renderer instanceof PoiRenderer) continue;
      candidates.push(...covering.renderer.pickables());
    }
    // POIs: screen-rect pre-filter from the last drawn frame, then the exact Sprite raycast below.
    for (const sprite of this.pois.candidates(ray)) {
      const covering = this.coverings.get(sprite.userData.eid as string);
      if (covering && !covering.data.bLocked && covering.data.bVisible) candidates.push(...covering.renderer.pickables());
    }
    if (!candidates.length) return null;
    for (const hit of ray.intersectObjects(candidates, false)) {
      let object: THREE.Object3D | null = hit.object;
      while (object && object.userData.eid === undefined) object = object.parent;
      const covering = object ? this.coverings.get(object.userData.eid as string) : undefined;
      if (covering) return { entity: covering.entity, position: hit.point.toArray() as Vec3, distance: hit.distance };
    }
    return null;
  }
  isLocked(entity: Entity): boolean { return entity.bLocked; }
  rendererOf(entity: Entity): CoveringRenderer | null { return entity.eid ? this.coverings.get(entity.eid)?.renderer ?? null : null; }
  hover(entity: Entity | null, position?: Vec3): void {
    if (entity === this.hovered) return;
    const previous = this.hovered;
    this.hovered = entity;
    if (previous?.eid) {
      this.coverings.get(previous.eid)?.renderer.setActive?.(false);
      if (previous.inScene) this.dispatch('mouseout', { eid: previous.eid, type: previous.type, entity: previous });
    }
    if (entity?.eid) {
      this.coverings.get(entity.eid)?.renderer.setActive?.(true);
      this.dispatch('mouseenter', { eid: entity.eid, type: entity.type, entity, ...(position ? { position } : {}) });
    }
    if (!entity) this.ctx.emit('entity.mouseout', null);
  }

  frame(context: FrameContext): void { for (const covering of this.coverings.values()) covering.renderer.frame?.(context); }
  /** Call after world matrices are current, right before rendering. */
  prepareRender(camera: THREE.PerspectiveCamera): void { this.pois.prepare(camera, this.group.visible); }
  /** WebGL context restored: GPU-only resources (POI atlas) are rebuilt. */
  restoreGpu(): void { this.pois.restore(); }
  dispose(): void {
    this.disposeCoverings();
    this.pois.dispose();
    for (const entity of this.statics.values()) entity.attach(null, null);
    this.statics.clear();
    this.listeners.clear();
    this.group.removeFromParent();
  }
}

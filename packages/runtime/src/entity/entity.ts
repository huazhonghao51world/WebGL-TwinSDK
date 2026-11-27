import { TwinError, type Vec3 } from '@twin/contracts';
import {
  LOCATED_TYPES, TRANSFORM_TYPES,
  type EntityData, type EntityDataMap, type EntityInputMap, type EntityType, type HighlightOptions, type OutlineOptions, type Rotator,
} from './schema.js';
import type { VtkInfo, VtkRenderer, VtkSample } from '../vtk/renderer.js';

export type EntityEventKind = 'click' | 'dblclick' | 'mouseenter' | 'mouseout';
export interface EntityEvent { eid: string; type: EntityType; entity: Entity; nodeKey?: string; position?: Vec3 }

/** Runtime services an entity needs once it is in a scene. Implemented by the Viewer's entity manager. */
export interface EntityHost {
  updateEntities(entities: Entity[], patch: Record<string, unknown>): Promise<void>;
  deleteEntities(entities: Entity[]): Promise<void>;
  outline(entities: Entity[], options: OutlineOptions): void;
  highlight(entities: Entity[], options: HighlightOptions): void;
  snapTo(entities: Entity[]): Promise<void>;
  listen(entity: Entity, kind: EntityEventKind, listener: (event: EntityEvent) => void): () => void;
  /** Renderer backing a covering (used by entity types with renderer-side queries such as Vtk). */
  rendererOf(entity: Entity): unknown;
}

/**
 * Base class of every scene entity (models and coverings). Construct with `new Poi({...})` etc., then add with
 * `viewer.scene.add(entity)`. Instance methods mirror wdpapi object behaviours and require the entity to be in a scene.
 */
export abstract class Entity<T extends EntityType = EntityType> {
  readonly type: T;
  private host: EntityHost | null = null;
  private state: EntityDataMap[T] | null = null;
  /** Input captured before the entity is added to a scene. */
  readonly input: EntityInputMap[T];

  protected constructor(type: T, input: EntityInputMap[T]) {
    if (!input || typeof input !== 'object') throw new TwinError('E_INVALID_ARGUMENT', `${type} options must be an object`);
    this.type = type;
    this.input = structuredClone(input);
  }
  /** @internal Called by the entity manager when the entity enters or leaves a scene. */
  attach(host: EntityHost | null, data: EntityDataMap[T] | null): void { this.host = host; this.state = data; }
  /** @internal */
  setState(data: EntityDataMap[T]): void { this.state = data; }

  get eid(): string | null { return this.state?.eid ?? null; }
  get entityName(): string { return this.state?.entityName ?? String((this.input as { entityName?: string }).entityName ?? ''); }
  get customId(): string { return this.state?.customId ?? String((this.input as { customId?: string }).customId ?? ''); }
  get customData(): unknown { return structuredClone(this.state?.customData ?? (this.input as { customData?: unknown }).customData); }
  get parentEid(): string | null { return this.state?.parentEid ?? null; }
  get bVisible(): boolean { return this.state?.bVisible ?? true; }
  get bLocked(): boolean { return this.state?.bLocked ?? false; }
  get inScene(): boolean { return this.host !== null; }

  protected scene(): EntityHost {
    if (!this.host) throw new TwinError('E_SCENE_NOT_READY', `${this.type} has not been added to a scene (use viewer.scene.add)`);
    return this.host;
  }
  /** Current data (wdpapi GetData). */
  getData(): EntityDataMap[T] {
    if (!this.state) throw new TwinError('E_SCENE_NOT_READY', `${this.type} has not been added to a scene`);
    return structuredClone(this.state);
  }
  /** wdpapi Get: resolves with the current data. */
  async get(): Promise<EntityDataMap[T]> { this.scene(); return this.getData(); }
  /** wdpapi Update: partial update of any fields; nested style objects merge. */
  async update(patch: Partial<EntityInputMap[T]>): Promise<this> { await this.scene().updateEntities([this], patch as Record<string, unknown>); return this; }
  async delete(): Promise<void> { await this.scene().deleteEntities([this]); }
  async setVisible(bVisible = true): Promise<this> { return this.update({ bVisible } as unknown as Partial<EntityInputMap[T]>); }
  async setLocked(bLocked = true): Promise<this> { return this.update({ bLocked } as unknown as Partial<EntityInputMap[T]>); }
  async setEntityName(entityName: string): Promise<this> { return this.update({ entityName } as unknown as Partial<EntityInputMap[T]>); }
  async setCustomId(customId: string): Promise<this> { return this.update({ customId } as unknown as Partial<EntityInputMap[T]>); }
  async setCustomData(customData: unknown): Promise<this> { return this.update({ customData } as unknown as Partial<EntityInputMap[T]>); }
  getLocation(): Vec3 {
    this.requireType(LOCATED_TYPES, 'location');
    return [...(this.getData() as Extract<EntityData, { location: Vec3 }>).location] as Vec3;
  }
  async setLocation(location: Vec3): Promise<this> { this.requireType(LOCATED_TYPES, 'location'); return this.update({ location } as unknown as Partial<EntityInputMap[T]>); }
  async setRotator(rotator: Partial<Rotator>): Promise<this> {
    this.requireType(TRANSFORM_TYPES, 'rotator');
    const current = (this.getData() as Extract<EntityData, { rotator: Rotator }>).rotator;
    return this.update({ rotator: { ...current, ...rotator } } as unknown as Partial<EntityInputMap[T]>);
  }
  async setScale3d(scale3d: Vec3): Promise<this> { this.requireType(TRANSFORM_TYPES, 'scale3d'); return this.update({ scale3d } as unknown as Partial<EntityInputMap[T]>); }
  /** wdpapi SnapTo: drops the entity onto the first surface below it. */
  async snapTo(): Promise<this> { this.requireType(LOCATED_TYPES, 'location'); await this.scene().snapTo([this]); return this; }
  setEntityOutline(options: OutlineOptions = {}): this { this.scene().outline([this], options); return this; }
  setEntityHighlight(options: HighlightOptions = {}): this { this.scene().highlight([this], options); return this; }
  onClick(listener: (event: EntityEvent) => void): () => void { return this.scene().listen(this, 'click', listener); }
  onDbClick(listener: (event: EntityEvent) => void): () => void { return this.scene().listen(this, 'dblclick', listener); }
  onMouseEnter(listener: (event: EntityEvent) => void): () => void { return this.scene().listen(this, 'mouseenter', listener); }
  onMouseOut(listener: (event: EntityEvent) => void): () => void { return this.scene().listen(this, 'mouseout', listener); }
  private requireType(types: ReadonlySet<EntityType>, field: string): void {
    if (!types.has(this.type)) throw new TwinError('E_CAPABILITY_UNAVAILABLE', `${this.type} has no ${field}`);
  }
  toJSON(): unknown { return this.state ? { ...this.state } : { type: this.type, ...this.input }; }
}

export class Static extends Entity<'Static'> { constructor(options: EntityInputMap['Static']) { super('Static', options); } }
export class Poi extends Entity<'Poi'> { constructor(options: EntityInputMap['Poi']) { super('Poi', options); } }
export class Window extends Entity<'Window'> { constructor(options: EntityInputMap['Window']) { super('Window', options); } }
export class Range extends Entity<'Range'> { constructor(options: EntityInputMap['Range']) { super('Range', options); } }
export class Path extends Entity<'Path'> { constructor(options: EntityInputMap['Path']) { super('Path', options); } }
export class Parabola extends Entity<'Parabola'> { constructor(options: EntityInputMap['Parabola']) { super('Parabola', options); } }
export class Text3D extends Entity<'Text3D'> { constructor(options: EntityInputMap['Text3D']) { super('Text3D', options); } }
export class HeatMap extends Entity<'HeatMap'> { constructor(options: EntityInputMap['HeatMap']) { super('HeatMap', options); } }
export class HighlightArea extends Entity<'HighlightArea'> { constructor(options: EntityInputMap['HighlightArea']) { super('HighlightArea', options); } }
/** Particle fire (flame, embers, smoke column, ground glow, flickering light) at `location`. */
export class Fire extends Entity<'Fire'> { constructor(options: EntityInputMap['Fire']) { super('Fire', options); } }

/**
 * Simulation result (VTK legacy / EnSight Gold / dataset.json). Besides the common entity API it exposes data
 * queries (fields, info, value sampling) and case / field / time-step helpers.
 */
export class Vtk extends Entity<'Vtk'> {
  constructor(options: EntityInputMap['Vtk']) { super('Vtk', options); }
  private view(): VtkRenderer { return this.scene().rendererOf(this) as VtkRenderer; }
  /** Load state, cases, frames, current field / range, parts and data bounds. */
  getInfo(): VtkInfo { return this.view().info(); }
  /** Fields with association, components, value range and dataset.json label / unit. */
  getFields(): ReturnType<VtkRenderer['fields']> { return this.view().fields(); }
  /** Field values at the surface vertex nearest to `position` (world), e.g. `vtk.sample(event.position)` in onClick. */
  sample(position: Vec3): VtkSample | null { return this.view().sample(position); }
  setField(field: string, component: 'magnitude' | number = 'magnitude'): Promise<this> { return this.update({ vtkStyle: { field, component } }); }
  /** Switches the dataset.json case, keeping the other source options. */
  setCase(caseId: string): Promise<this> { return this.update({ source: { ...this.getData().source, caseId } }); }
  play(options: { fps?: number; loop?: boolean } = {}): Promise<this> {
    return this.update({ vtkPlayer: { playing: true, frame: this.view().info().currentFrame, ...options } });
  }
  pause(): Promise<this> { return this.update({ vtkPlayer: { playing: false, frame: this.view().info().currentFrame } }); }
  seek(frame: number): Promise<this> { return this.update({ vtkPlayer: { frame } }); }
}

const CLASSES = { Static, Poi, Window, Range, Path, Parabola, Text3D, HeatMap, HighlightArea, Vtk, Fire } as const;
/** Creates an entity from wdpapi-style JSON `{ type: 'Poi', ...options }`. */
export function createEntity(json: { type: string } & Record<string, unknown>): Entity {
  if (!json || typeof json !== 'object') throw new TwinError('E_INVALID_ARGUMENT', 'Entity JSON must be an object');
  const { type, ...options } = json;
  const Class = (CLASSES as Record<string, new (options: never) => Entity>)[type];
  if (!Class) throw new TwinError('E_INVALID_ARGUMENT', `Unknown entity type ${String(type)}`, { allowed: Object.keys(CLASSES) });
  return new Class(options as never);
}

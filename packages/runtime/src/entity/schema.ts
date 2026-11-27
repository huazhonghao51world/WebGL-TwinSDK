import { IdSchema, Vec3Schema, z } from '@twin/contracts';
import { POI_ICON_PRESETS } from './poi-icons.js';
export { POI_ICON_PRESETS };

/*
 * Entity schemas aligned with wdpapi 2.6 atoms (BasicInfo / Visible / EntityFlag / Transform / Visible2D and the
 * per-covering *Style atoms). Coordinates use this SDK's local frame: metres, Y-up, right-handed. 2D polygon
 * coordinates are [x, z] pairs on the ground plane with `coordZ` as the height (Y). Colours accept wdpapi HEXA
 * strings ("RRGGBB" or "RRGGBBAA", optional leading "#"). Rotators are degrees: pitch→X, yaw→Y, roll→Z.
 */

export const HexaSchema = z.string().regex(/^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'Expected HEXA colour RRGGBB or RRGGBBAA');
export function parseHexa(value: string): { rgb: string; alpha: number } {
  const hex = value.replace('#', '');
  return { rgb: `#${hex.slice(0, 6).toLowerCase()}`, alpha: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1 };
}
const Pair = z.tuple([z.number().finite(), z.number().finite()]);
const PositivePair = z.tuple([z.number().finite().positive(), z.number().finite().positive()]);
export const RotatorSchema = z.object({ pitch: z.number().finite().default(0), yaw: z.number().finite().default(0), roll: z.number().finite().default(0) }).strict();
export type Rotator = z.infer<typeof RotatorSchema>;

export const COVERING_TYPES = ['Poi', 'Window', 'Range', 'Path', 'Parabola', 'Text3D', 'HeatMap', 'HighlightArea', 'Vtk', 'Fire'] as const;
export const ENTITY_TYPES = ['Static', ...COVERING_TYPES] as const;
export type CoveringType = typeof COVERING_TYPES[number];
export type EntityType = typeof ENTITY_TYPES[number];

const BasicShape = {
  eid: IdSchema.optional(),
  entityName: z.string().max(256).default(''),
  customId: z.string().max(256).default(''),
  customData: z.unknown().default({}),
  parentEid: IdSchema.nullable().default(null),
  bVisible: z.boolean().default(true),
  bLocked: z.boolean().default(false),
};

export const Visible2DSchema = z.object({
  camera: z.object({
    hideDistance: z.number().finite().positive().optional(),
    hideType: z.enum(['default', 'none']).default('default'),
    scaleMode: z.enum(['2D', '3D']).default('2D'),
  }).strict().default({}),
  interaction: z.object({ clickTop: z.boolean().default(false), hoverTop: z.boolean().default(false) }).strict().default({}),
  entity: z.object({ overlapOrder: z.number().int().min(0).max(1000).default(0) }).strict().default({}),
}).strict();

/**
 * Applies a named preset's field values underneath the caller's own fields (explicit fields always win).
 * Unknown preset names fall through to the enum check of the schema.
 */
function withPreset<S extends z.ZodTypeAny>(presets: Record<string, Record<string, unknown>>, schema: S) {
  return z.preprocess(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const name = (value as { preset?: unknown }).preset;
    const preset = typeof name === 'string' ? presets[name] : undefined;
    return preset ? { ...preset, ...value } : value;
  }, schema);
}

export const PoiStyleSchema = z.object({
  /** Built-in industrial icon + label theme; used when markerNormalUrl / labelBgImageUrl are empty. */
  preset: z.enum(POI_ICON_PRESETS).optional(),
  markerVisible: z.boolean().default(true),
  markerNormalUrl: z.string().max(2048).default(''),
  markerActivateUrl: z.string().max(2048).default(''),
  markerSize: PositivePair.default([32, 46]),
  labelVisible: z.boolean().default(true),
  labelBgImageUrl: z.string().max(2048).default(''),
  labelBgSize: z.tuple([z.number().finite().nonnegative(), z.number().finite().nonnegative()]).default([0, 0]),
  labelBgOffset: Pair.default([18, 44]),
  /** [text, colour HEXA, font size px] */
  labelContent: z.tuple([z.string().max(256), HexaSchema, z.union([z.string().regex(/^\d{1,3}$/), z.number().int()])]).default(['', 'ffffff', '14']),
  labelContentOffset: Pair.default([10, 6]),
  labelTop: z.boolean().default(false),
  scrollSpeed: z.number().finite().nonnegative().default(0),
  textBoxWidth: z.number().finite().positive().default(160),
  labelContentJustification: z.enum(['Left', 'Center', 'Right']).default('Left'),
  labelContentAutoWrap: z.boolean().default(true),
  scrollPolicy: z.enum(['default', 'always']).default('default'),
}).strict();

export const WindowStyleSchema = z.object({
  url: z.string().max(4096).refine(value => value === '' || /^(https?:\/\/|\/|\.\/|\.\.\/)/i.test(value), 'Window url must be http(s) or a relative path'),
  size: PositivePair.default([400, 300]),
  offset: Pair.default([0, 0]),
}).strict();

export const RANGE_TYPES = ['none', 'wave', 'loop_line', 'grid', 'stripe', 'bias', 'box_wave_line', 'box_wave', 'box_solid_line', 'box_solid',
  'technology_01', 'technology_02', 'classic_01', 'classic_02', 'minimalist_01', 'minimalist_02', 'industrial_01'] as const;
export const RANGE_FILL_TYPES = ['none', 'solid', 'block', 'block2', 'dot', 'dot2', 'dot3', 'dash_line', 'radar'] as const;
/** Industrial range presets: field defaults (see RANGE_PRESETS) plus dedicated wall/fill shaders. */
export const RANGE_PRESETS = {
  hazard_zone: { type: 'industrial_01', color: 'ffb020ff', height: 1.2, strokeWeight: 0.25, fillAreaType: 'solid', fillAreaColor: 'ffb02038' },
  restricted_area: { type: 'wave', color: 'ff3b4fff', height: 3, strokeWeight: 0.3, fillAreaType: 'solid', fillAreaColor: 'ff3b4f30' },
  work_area: { type: 'box_solid_line', color: '19c3ffff', height: 2.5, strokeWeight: 0.2, fillAreaType: 'solid', fillAreaColor: '19c3ff1c' },
  equipment_fence: { type: 'grid', color: '9fb2c4ff', height: 2, strokeWeight: 0.15, fillAreaType: 'none', fillAreaColor: '9fb2c41a' },
  cleanroom: { type: 'box_solid_line', color: '2de0c2ff', height: 3, strokeWeight: 0.15, fillAreaType: 'dot2', fillAreaColor: '2de0c240' },
  scan_zone: { type: 'wave', color: '4fa8ffff', height: 4, strokeWeight: 0.2, fillAreaType: 'radar', fillAreaColor: '4fa8ff60' },
  storage_zone: { type: 'box_solid_line', color: 'ff8a2aff', height: 0.35, strokeWeight: 0.2, fillAreaType: 'solid', fillAreaColor: 'ff8a2a22' },
  safe_zone: { type: 'technology_01', color: '33d17aff', height: 2, strokeWeight: 0.2, fillAreaType: 'solid', fillAreaColor: '33d17a22' },
} as const;
export const RANGE_PRESET_NAMES = Object.keys(RANGE_PRESETS) as Array<keyof typeof RANGE_PRESETS>;
export const RangeStyleSchema = withPreset(RANGE_PRESETS, z.object({
  preset: z.enum(RANGE_PRESET_NAMES as [keyof typeof RANGE_PRESETS, ...Array<keyof typeof RANGE_PRESETS>]).optional(),
  type: z.enum(RANGE_TYPES).default('wave'),
  fillAreaType: z.enum(RANGE_FILL_TYPES).default('none'),
  height: z.number().finite().nonnegative().default(5),
  strokeWeight: z.number().finite().nonnegative().default(0.3),
  color: HexaSchema.default('2f8cffff'),
  fillAreaColor: HexaSchema.default('2f8cff55'),
  bBlocked: z.boolean().default(false),
}).strict());
const Ring2D = z.array(Pair).min(3).max(10000);
export const Polygon2DSchema = z.object({ coordinates: z.array(Ring2D).min(1).max(100), coordZ: z.number().finite().default(0) }).strict();
export const CirclePolygon2DSchema = z.object({ center: Pair, radius: z.number().finite().positive(), coordZ: z.number().finite().default(0) }).strict();

export const PATH_TYPES = ['fit_solid', 'adaptive_solid', 'none', 'solid', 'arrow', 'arrow_dot', 'dashed_dot', 'arrow_dashed', 'flash', 'scan_line',
  'brimless_arrow', 'railway', 'round_pipe', 'square_pipe', 'dashed_line', 'pipe1', 'pipe2'] as const;
/** Industrial path presets: field defaults plus dedicated line shaders. */
export const PATH_PRESETS = {
  logistics_flow: { type: 'arrow', width: 1, opacity: 0.9, color: '19c3ffff', passColor: 'ffffffff', speedupFactor: 1 },
  conveyor: { type: 'railway', width: 1.4, opacity: 1, color: '9fb2c4ff', passColor: 'ffb020ff', speedupFactor: 0.6 },
  energy_beam: { type: 'flash', width: 0.8, opacity: 1, color: 'c6ff3dff', passColor: 'ffffffff', speedupFactor: 1.2 },
  hazard_route: { type: 'arrow_dashed', width: 1.2, opacity: 1, color: 'ffb020ff', passColor: 'ff3b4fff', speedupFactor: 0.8 },
  agv_lane: { type: 'dashed_line', width: 2, opacity: 1, color: 'ffd23fff', passColor: '19c3ffff', speedupFactor: 0.5 },
  inspection_route: { type: 'dashed_dot', width: 0.6, opacity: 1, color: '33d17aff', passColor: 'ffffffff', speedupFactor: 0.8 },
  emergency_exit: { type: 'arrow', width: 1.2, opacity: 1, color: '33d17aff', passColor: 'ffffffff', speedupFactor: 1.6 },
  /** Evacuation route: green running chevrons on a glowing lane with white edge lines (GB 13495 safety green). */
  evacuation: { type: 'arrow', width: 1.6, opacity: 1, color: '20e070ff', passColor: 'ffffffff', speedupFactor: 1.2 },
  /** Minimal flowing light: translucent lane, thin bright core and soft comets moving toward the end point. */
  flow_light: { type: 'flash', width: 1.2, opacity: 0.9, color: '35f0b0ff', passColor: 'ffffffff', speedupFactor: 1 },
  steam_pipe: { type: 'round_pipe', width: 0.6, opacity: 1, color: 'c8d2dcff', passColor: 'ff8a2aff', speedupFactor: 1 },
  water_pipe: { type: 'pipe1', width: 0.5, opacity: 1, color: '2f8cffff', passColor: '9fe6ffff', speedupFactor: 0.8 },
  gas_pipe: { type: 'pipe2', width: 0.4, opacity: 1, color: 'ffd23fff', passColor: 'ff8a2aff', speedupFactor: 0.8 },
  cable_tray: { type: 'square_pipe', width: 0.5, opacity: 1, color: '8a99abff', passColor: 'c6ff3dff', speedupFactor: 1 },
} as const;
export const PATH_PRESET_NAMES = Object.keys(PATH_PRESETS) as Array<keyof typeof PATH_PRESETS>;
export const PathStyleSchema = withPreset(PATH_PRESETS, z.object({
  preset: z.enum(PATH_PRESET_NAMES as [keyof typeof PATH_PRESETS, ...Array<keyof typeof PATH_PRESETS>]).optional(),
  type: z.enum(PATH_TYPES).default('fit_solid'),
  width: z.number().finite().positive().default(0.5),
  speedupFactor: z.number().finite().min(0).max(100).default(1),
  opacity: z.number().finite().min(0).max(1).default(0.5),
  color: HexaSchema.default('ff8a2aff'),
  passColor: HexaSchema.default('0a4bffff'),
}).strict());
export const PolylineSchema = z.object({ coordinates: z.array(Vec3Schema).min(2).max(20000), bClosed: z.boolean().default(false) }).strict();

export const ParabolaStyleSchema = z.object({
  topHeight: z.number().finite().positive().default(5),
  topScale: z.number().finite().min(0).max(1).default(0.5),
  type: z.enum(['arrow', 'solid', 'scanline']).default('scanline'),
  width: z.number().finite().positive().default(0.3),
  color: HexaSchema.default('ff2f82ff'),
  gather: z.boolean().default(false),
}).strict();

export const Text3DStyleSchema = z.object({
  text: z.string().min(1).max(256),
  color: HexaSchema.default('1b60ffff'),
  type: z.enum(['plain', 'reflection', 'metal', 'technology', 'classic', 'minimalist', 'industrial']).default('plain'),
  outline: z.number().finite().min(0).max(1).default(0),
  portrait: z.boolean().default(false),
  space: z.number().finite().min(0).max(10).default(0),
  faceToCamera: z.boolean().default(false),
}).strict();

export const HeatMapStyleSchema = z.object({
  type: z.enum(['fit', 'plane']).default('plane'),
  brushDiameter: z.number().finite().positive().default(4),
  blendMode: z.enum(['additive', 'max']).default('additive'),
  mappingValueRange: Pair.default([1, 100]),
  mappingHeightRange: Pair.default([-1000000, 1000000]),
  gradientSetting: z.array(HexaSchema).min(2).max(16).default(['3319ff00', '50ff7aff', '2dff09ff', 'ffd400ff', 'ff0000ff']),
  colorMapping: z.object({ valueArray: z.array(z.number().finite()).max(32), colorArray: z.array(HexaSchema).max(32) }).strict().optional(),
}).strict().superRefine((style, ctx) => {
  if (style.mappingValueRange[0] >= style.mappingValueRange[1]) ctx.addIssue({ code: 'custom', message: 'mappingValueRange must be ascending' });
  const values = style.colorMapping?.valueArray || [];
  if (values.some((value, index) => index > 0 && value <= values[index - 1])) ctx.addIssue({ code: 'custom', message: 'colorMapping.valueArray must be ascending' });
});
export const PointValuesSchema = z.object({
  features: z.array(z.object({ point: Vec3Schema, value: z.number().finite() }).strict()).max(100000),
}).strict();

export const HighlightAreaStyleSchema = z.object({
  interiorColor: HexaSchema.default('ffd23f40'),
  exteriorColor: HexaSchema.default('00000080'),
  exteriorOutlineColor: HexaSchema.default('ffd23fff'),
  exteriorSaturation: z.number().finite().min(-100).max(100).default(0),
  exteriorBrightness: z.number().finite().min(-100).max(100).default(0),
  exteriorContrast: z.number().finite().min(-100).max(100).default(0),
  bFeathering: z.boolean().default(false),
  customColors: z.record(HexaSchema).default({}),
}).strict();

export const TransformFields = {
  location: Vec3Schema.default([0, 0, 0]),
  rotator: RotatorSchema.default({}),
  scale3d: z.tuple([z.number().finite().positive(), z.number().finite().positive(), z.number().finite().positive()]).default([1, 1, 1]),
};

/*
 * Fire: particle fire effect (flame + embers + smoke column + ground glow + flickering light), GPU-animated.
 * `location` is the base of the fire; sizes are metres.
 */
export const FireStyleSchema = z.object({
  /** small ≈ 1 m, medium ≈ 2.5 m, large ≈ 5 m flame height; `scale` multiplies on top. */
  intensity: z.enum(['small', 'medium', 'large']).default('medium'),
  scale: z.number().finite().positive().max(20).default(1),
  /** Base radius of the burning area (m). */
  radius: z.number().finite().positive().max(50).default(1.2),
  flameColor: HexaSchema.default('ff7a1aff'),
  coreColor: HexaSchema.default('ffe08aff'),
  smoke: z.boolean().default(true),
  smokeColor: HexaSchema.default('4a4a4a80'),
  /** Smoke column height (m); default 6 × flame height. */
  smokeHeight: z.number().finite().positive().max(200).optional(),
  /** Orange ground glow ring. */
  glow: z.boolean().default(true),
  /** Flickering point light. Off by default: adding a light recompiles every lit material in the scene (frame stall). */
  light: z.boolean().default(false),
  /** Wind as [x, z] m/s, bends flame and smoke. */
  wind: Pair.default([0.4, 0]),
  speed: z.number().finite().positive().max(10).default(1),
}).strict();

/*
 * Vtk: simulation results (VTK legacy .vtk, EnSight Gold .case, or a dataset.json per 仿真数据交付规范) rendered as a
 * colour-mapped surface. Data-space unit / up axis / anchor are normalised by `placement` before the usual transform.
 */
export const VTK_COLOR_MAPS = ['jet', 'rainbow', 'turbo', 'viridis', 'coolwarm', 'grayscale'] as const;
const AxisSchema = z.enum(['X', 'Y', 'Z']);
export const VtkSourceSchema = z.object({
  /** http(s):// URL, file:// path on the rendering machine (served by the platform whitelist), or a relative URL. */
  url: z.string().trim().min(1).max(4096),
  format: z.enum(['auto', 'vtk', 'ensight', 'dataset']).default('auto'),
  /** dataset.json case id; defaults to the manifest defaultCase. */
  caseId: z.string().max(256).optional(),
  /** Time-step files for VTK legacy animations (frame i = frames[i]); `url` is then only the base for relative paths. */
  frames: z.array(z.string().trim().min(1).max(4096)).max(10000).optional(),
  times: z.array(z.number().finite()).max(10000).optional(),
  /** Part (EnSight) names to load; default: dataset.json walls, otherwise everything. */
  parts: z.array(z.string().max(256)).max(1000).optional(),
  headers: z.record(z.string()).default({}),
}).strict();
export const VtkPlacementSchema = z.object({
  /** Length unit of the data (overrides dataset.json); numbers are metres per data unit. Default metres. */
  unit: z.union([z.enum(['mm', 'cm', 'm', 'inch']), z.number().finite().positive()]).optional(),
  /** Up axis of the data (overrides dataset.json). Default Y. */
  upAxis: AxisSchema.optional(),
  /** Which point of the (unit/axis-normalised) data bounds sits at `location`. */
  anchor: z.enum(['origin', 'center', 'bottomCenter']).default('origin'),
  /** Mirror half models across a data-space plane; `false` disables the dataset.json symmetry mirror. */
  mirror: z.union([z.literal(false), z.object({ axis: AxisSchema, value: z.number().finite().default(0) }).strict()]).optional(),
}).strict();
export const VtkStyleSchema = z.object({
  /** Field to colour by; default dataset.json defaultField, else the first field. */
  field: z.string().max(256).optional(),
  /** Vector/tensor display: magnitude or a component index. */
  component: z.union([z.literal('magnitude'), z.number().int().min(0).max(8)]).default('magnitude'),
  colorMap: z.union([z.enum(VTK_COLOR_MAPS), z.array(z.tuple([z.number().min(0).max(1), HexaSchema])).min(2).max(32)]).default('jet'),
  /** auto: current frame; global: all frames (loads every frame once); [min, max]: fixed. */
  range: z.union([z.enum(['auto', 'global']), Pair]).default('auto'),
  opacity: z.number().finite().min(0).max(1).default(1),
  showEdges: z.boolean().default(false),
  nanColor: HexaSchema.default('808080ff'),
  legend: z.object({
    visible: z.boolean().default(true),
    position: z.enum(['right', 'left']).default('right'),
    title: z.string().max(128).optional(),
  }).strict().default({}),
}).strict().superRefine((style, ctx) => {
  if (Array.isArray(style.range) && style.range[0] >= style.range[1]) ctx.addIssue({ code: 'custom', message: 'range must be ascending' });
});
export const VtkPlayerSchema = z.object({
  frame: z.number().int().min(0).default(0),
  playing: z.boolean().default(false),
  fps: z.number().finite().positive().max(60).default(5),
  loop: z.boolean().default(true),
}).strict();
/** Volume point cloud and velocity particles (built and cached by the platform; needs file:// or http(s) sources). */
export const VtkVolumeSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(['points', 'particles', 'both']).default('both'),
  /** Volume part name; default the dataset.json `volume` part, OpenFOAM internalMesh, or the whole VTK grid. */
  part: z.string().max(256).optional(),
  /** Target number of point-cloud points (voxel downsampling). */
  points: z.number().int().min(1000).max(2_000_000).default(300000),
  /** Velocity field; default U / velocity / first vector field. */
  velocity: z.string().max(256).optional(),
  pointSize: z.number().finite().positive().max(32).default(2),
  pointOpacity: z.number().finite().min(0).max(1).default(0.35),
  particles: z.object({
    count: z.number().int().min(100).max(200000).default(20000),
    /** Multiplier on the automatic speed (fastest flow crosses the domain in ~10 s). */
    speed: z.number().finite().positive().max(100).default(1),
    /** Streak length in seconds of travel. */
    trail: z.number().finite().min(0).max(5).default(0.25),
    /** 'speed' colours by |velocity| with vtkStyle.colorMap; otherwise a fixed HEXA colour. */
    color: z.union([z.literal('speed'), HexaSchema]).default('speed'),
    opacity: z.number().finite().min(0).max(1).default(0.9),
  }).strict().default({}),
}).strict();

export const EntitySchemas = {
  Static: z.object({
    ...BasicShape, ...TransformFields,
    asset: z.object({ assetId: IdSchema, assetRevision: IdSchema }).strict(),
  }).strict(),
  Poi: z.object({ ...BasicShape, location: Vec3Schema, poiStyle: PoiStyleSchema.default({}), visible2D: Visible2DSchema.default({}) }).strict(),
  Window: z.object({ ...BasicShape, location: Vec3Schema, windowStyle: WindowStyleSchema, visible2D: Visible2DSchema.default({}) }).strict(),
  Range: z.object({
    ...BasicShape, rangeStyle: RangeStyleSchema.default({}),
    polygon2D: Polygon2DSchema.optional(), circlePolygon2D: CirclePolygon2DSchema.optional(),
  }).strict(),
  Path: z.object({ ...BasicShape, polyline: PolylineSchema, pathStyle: PathStyleSchema.default({}) }).strict(),
  Parabola: z.object({ ...BasicShape, polyline: PolylineSchema, parabolaStyle: ParabolaStyleSchema.default({}) }).strict(),
  Text3D: z.object({
    ...BasicShape, ...TransformFields, text3DStyle: Text3DStyleSchema,
    visible2D: z.object({ camera: z.object({ hideDistance: z.number().finite().positive().optional() }).strict().default({}) }).strict().default({}),
  }).strict(),
  HeatMap: z.object({ ...BasicShape, points: PointValuesSchema, heatMapStyle: HeatMapStyleSchema.default({}) }).strict(),
  HighlightArea: z.object({ ...BasicShape, polygon2D: Polygon2DSchema, highlightAreaStyle: HighlightAreaStyleSchema.default({}) }).strict(),
  Fire: z.object({ ...BasicShape, location: Vec3Schema, fireStyle: FireStyleSchema.default({}) }).strict(),
  Vtk: z.object({
    ...BasicShape, ...TransformFields, source: VtkSourceSchema, placement: VtkPlacementSchema.default({}),
    vtkStyle: VtkStyleSchema.default({}), vtkPlayer: VtkPlayerSchema.default({}), vtkVolume: VtkVolumeSchema.default({}),
  }).strict(),
} as const;

export type EntityDataMap = { [K in EntityType]: z.infer<(typeof EntitySchemas)[K]> & { type: K; eid: string } };
export type EntityInputMap = { [K in EntityType]: z.input<(typeof EntitySchemas)[K]> };
export type EntityData = EntityDataMap[EntityType];
export type AnyEntityInput = { [K in EntityType]: EntityInputMap[K] & { type: K } }[EntityType];
/** Types positioned by `location` (SetLocation / SnapTo). */
export const LOCATED_TYPES: ReadonlySet<EntityType> = new Set(['Static', 'Poi', 'Window', 'Text3D', 'Vtk', 'Fire']);
/** Types with full 3D transforms (SetRotator / SetScale3d). */
export const TRANSFORM_TYPES: ReadonlySet<EntityType> = new Set(['Static', 'Text3D', 'Vtk']);

export const OutlineOptionsSchema = z.object({ bOutline: z.boolean().default(true), color: HexaSchema.default('ffb020ff'), bCanbeOccluded: z.boolean().default(true) }).strict();
export const HighlightOptionsSchema = z.object({ bHighlight: z.boolean().default(true), color: HexaSchema.default('ff4d4fff') }).strict();
export type OutlineOptions = z.input<typeof OutlineOptionsSchema>;
export type HighlightOptions = z.input<typeof HighlightOptionsSchema>;

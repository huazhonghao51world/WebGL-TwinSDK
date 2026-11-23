import * as sdk from '@twin/sdk';
import { Entity, TwinError, type SceneDocument, type TwinPlatformClient, type TwinViewer } from '@twin/sdk';

export type LogLevel = 'info' | 'result' | 'warn' | 'error';
export interface LogEntry { id: number; level: LogLevel; time: string; text: string; image?: string }
export interface RunResult { runId: string; ok: boolean; durationMs: number; requestId: string | null; error: TwinError | Error | null }

type Listener = (...args: never[]) => void;
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<unknown>;
const PARAMS = ['viewer', 'platform', 'log', 'sleep', 'signal', 'overlay', 'ctx', 'sdk', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'customApi'];
let DEFAULT_LIMITS: unknown = null;
export function rememberDefaultLimits(viewer: TwinViewer): void { DEFAULT_LIMITS ??= viewer.camera.getLimits(); }

/* Entity listeners registered by example code are tracked so the next run can release them. */
let activeTracker: Set<() => void> | null = null;
for (const method of ['onClick', 'onDbClick', 'onMouseEnter', 'onMouseOut'] as const) {
  const original = Entity.prototype[method];
  Entity.prototype[method] = function (this: Entity, listener: Parameters<typeof original>[0]) {
    const off = original.call(this, listener);
    const tracker = activeTracker;
    if (!tracker) return off;
    tracker.add(off);
    return () => { off(); tracker.delete(off); };
  };
}

export function format(value: unknown): string {
  if (value instanceof TwinError) return `${value.code}: ${value.message}${value.details === undefined ? '' : `\n${format(value.details)}`}`;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  try {
    const text = JSON.stringify(value, (_key, item) => typeof item === 'number' && !Number.isInteger(item) ? Number(item.toFixed(4)) : item, 2);
    return text.length > 6000 ? `${text.slice(0, 6000)}\n… (${text.length} 字符，已截断)` : text;
  } catch { return String(value); }
}
function findRequestId(value: unknown): string | null {
  if (value instanceof TwinError) return value.requestId;
  if (value && typeof value === 'object' && 'requestId' in value && typeof value.requestId === 'string') return value.requestId;
  return null;
}

/** Executes example code against the live viewer and undoes its side effects before the next run. */
export class ExampleRunner {
  private controller: AbortController | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private intervals = new Set<ReturnType<typeof setInterval>>();
  private unsubscribers = new Set<() => void>();
  private objectUrls: string[] = [];
  private nextLog = 1;

  constructor(
    private readonly emit: (entry: LogEntry) => void,
    private readonly overlay: () => HTMLElement,
  ) {}

  log(level: LogLevel, ...values: unknown[]): void {
    const image = values.find((value): value is Blob => value instanceof Blob && value.type.startsWith('image/'));
    let url: string | undefined;
    if (image) { url = URL.createObjectURL(image); this.objectUrls.push(url); }
    const text = values.map(value => value instanceof Blob ? `Blob(${value.type}, ${value.size} bytes)` : format(value)).join(' ');
    const method = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    method.call(console, `%c[twin-debug:${level}]`, `color:${level === 'result' ? '#4ddac1' : level === 'info' ? '#8fb4ff' : 'inherit'};font-weight:600`, ...values);
    this.emit({ id: this.nextLog++, level, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }), text, image: url });
  }

  private sandboxViewer(viewer: TwinViewer): TwinViewer {
    const track = (off: () => void) => { this.unsubscribers.add(off); return () => { off(); this.unsubscribers.delete(off); }; };
    const events = {
      on: (name: never, listener: Listener) => track(viewer.events.on(name, listener)),
      once: (name: never, listener: Listener) => track(viewer.events.once(name, listener)),
    };
    return new Proxy(viewer, {
      get(target, key) {
        if (key === 'events') return events;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  async run(code: string, viewer: TwinViewer, platform: TwinPlatformClient, ctx: Record<string, unknown>, customApi?: (viewer: TwinViewer, log: (...values: unknown[]) => void) => sdk.CustomApiSet): Promise<RunResult> {
    const runId = sdk.uuid();
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;
    const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
      if (signal.aborted) { reject(new TwinError('E_OPERATION_CANCELLED', '示例已被新的运行或重置取消')); return; }
      const timer = setTimeout(() => { this.timers.delete(timer); resolve(); }, ms);
      this.timers.add(timer);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(new TwinError('E_OPERATION_CANCELLED', '示例已被新的运行或重置取消')); }, { once: true });
    });
    const guard = (callback: () => void) => () => {
      if (signal.aborted) return;
      try { callback(); } catch (error) { this.log('error', '定时回调异常', error); }
    };
    const timeout = (callback: () => void, ms?: number) => {
      const timer = setTimeout(() => { this.timers.delete(timer); guard(callback)(); }, ms);
      this.timers.add(timer);
      return timer;
    };
    const interval = (callback: () => void, ms?: number) => {
      const timer = setInterval(guard(callback), Math.max(16, ms || 0));
      this.intervals.add(timer);
      return timer;
    };
    const clear = (timer: ReturnType<typeof setTimeout>) => { clearTimeout(timer); clearInterval(timer); this.timers.delete(timer); this.intervals.delete(timer); };
    const log = (...values: unknown[]) => this.log('info', ...values);
    log.warn = (...values: unknown[]) => this.log('warn', ...values);
    log.error = (...values: unknown[]) => this.log('error', ...values);

    activeTracker = this.unsubscribers;
    const started = performance.now();
    try {
      const execute = new AsyncFunction(...PARAMS, `"use strict";\n${code}`);
      const sandboxed = this.sandboxViewer(viewer);
      const functions = customApi ? customApi(sandboxed, log) : sdk.createCustomApi(sandboxed, []);
      const value = await execute(sandboxed, platform, log, sleep, signal, this.overlay(), Object.freeze({ ...ctx }), sdk, timeout, interval, clear, clear, functions);
      const durationMs = performance.now() - started;
      if (value !== undefined) this.log('result', value);
      return { runId, ok: true, durationMs, requestId: findRequestId(value), error: null };
    } catch (cause) {
      const durationMs = performance.now() - started;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      if (!(error instanceof TwinError && error.code === 'E_OPERATION_CANCELLED' && signal.aborted)) this.log('error', error);
      return { runId, ok: false, durationMs, requestId: findRequestId(error), error };
    }
  }

  /** Releases everything the previous example created, then restores the case document if it was mutated. */
  async cleanup(viewer: TwinViewer | null, baseline: SceneDocument | null): Promise<string[]> {
    this.controller?.abort();
    this.controller = null;
    for (const timer of this.timers) clearTimeout(timer);
    for (const timer of this.intervals) clearInterval(timer);
    this.timers.clear();
    this.intervals.clear();
    for (const off of this.unsubscribers) off();
    this.unsubscribers.clear();
    this.overlay().replaceChildren();
    const actions: string[] = [];
    if (!viewer || viewer.getState() !== 'ready') return actions;
    const attempt = (name: string, callback: () => void) => {
      try { callback(); actions.push(name); } catch { /* the operation may legitimately be unavailable for this scene */ }
    };
    attempt('camera.stop', () => viewer.camera.stop());
    const extensionKeys = viewer.extensions.listStates();
    const extensionCamera = viewer.extensions.cameraControlledBy;
    viewer.extensions.reset();
    if (extensionKeys.length || extensionCamera) actions.push(`extensions.reset(${extensionKeys.join(', ') || extensionCamera})`);
    if (viewer.camera.getMode().mode !== 'RTS') { await viewer.camera.setMode({ mode: 'RTS', durationMs: 0 }); actions.push("camera.setMode('RTS')"); }
    if (viewer.camera.getCollision().mode !== 'none') attempt('camera.resetCollision', () => viewer.camera.resetCollision());
    if (viewer.camera.getGroundAdaption().mode !== 'avoid') attempt("camera.setGroundAdaption('avoid')", () => viewer.camera.setGroundAdaption({ mode: 'avoid' }));
    if (viewer.camera.isCollisionBoundsVisible()) attempt('camera.showCollisionBounds(false)', () => viewer.camera.showCollisionBounds(false));
    if (viewer.tools.getActive()) attempt('tools.end', () => viewer.tools.end());
    if (viewer.measurements.isActive()) attempt('measurements.end', () => viewer.measurements.end());
    if (viewer.camera.isSelfRotating()) attempt('camera.toggleSelfRotate(false)', () => viewer.camera.toggleSelfRotate(false));
    if (viewer.camera.getFollow()) attempt('camera.stopFollow', () => viewer.camera.stopFollow());
    const speed = viewer.camera.getSpeed();
    if (speed.rotateSpeed !== 1 || speed.zoomSpeed !== 1 || speed.panSpeed !== 1) attempt('camera.resetSpeed', () => viewer.camera.resetSpeed());
    if (viewer.motion.list().length) { await viewer.motion.stopAll({ restore: true }); actions.push('motion.stopAll(restore)'); }
    if (viewer.environment.getEnvironment().active || JSON.stringify(viewer.environment.getScenePostSettings()) !== JSON.stringify(sdk.DEFAULT_POST)) attempt('environment.reset', () => viewer.environment.reset());
    if (viewer.animations.getState().kind !== 'none') attempt('animations.stop', () => viewer.animations.stop());
    attempt('clipping.clear', () => viewer.clipping.clear());
    if (viewer.hierarchy.getHiddenNodes().length) attempt('hierarchy.showAllNodes', () => viewer.hierarchy.showAllNodes());
    if (viewer.measurements.get().points.length) attempt('measurements.clear', () => viewer.measurements.clear());
    if (viewer.diagnostics.getMetrics().annotations) attempt('annotations.clear', () => viewer.annotations.clear());
    attempt('authoring.detachGizmo', () => viewer.authoring.detachGizmo());
    if (viewer.picking.isBoxSelecting()) attempt('picking.cancelBoxSelect', () => viewer.picking.cancelBoxSelect());
    if (viewer.outline.list().some(group => !group.id.startsWith('entity-outline-'))) attempt('outline.clear', () => viewer.outline.clear());
    const style = viewer.selection.getStyle();
    if (style.mode !== 'outline' || style.color !== '#ffb020') attempt('selection.setStyle(default)', () => viewer.selection.setStyle({ mode: 'outline', color: '#ffb020' }));
    if (JSON.stringify(viewer.camera.getLimits()) !== JSON.stringify(DEFAULT_LIMITS)) attempt('camera.resetLimits', () => viewer.camera.resetLimits());
    attempt('selection.isolate(null)', () => viewer.selection.isolate(null));
    if (viewer.selection.get()) attempt('selection.clear', () => viewer.selection.clear());
    if (viewer.scene.covering.get().length) { await viewer.scene.covering.clear(); actions.push('scene.covering.clear'); }
    const models = viewer.scene.getByTypes(['Static']);
    if (models.length) {
      attempt('scene.setEntityOutline(false)', () => viewer.scene.setEntityOutline({ entities: models, bOutline: false }));
      attempt('scene.setEntityHighlight(false)', () => viewer.scene.setEntityHighlight({ entities: models, bHighlight: false }));
      const locked = models.filter(model => model.bLocked);
      if (locked.length) { await viewer.scene.setLocked(locked, false); actions.push('scene.setLocked(false)'); }
    }
    if (viewer.diagnostics.getMetrics().pixelRatio !== 1) attempt('viewport.setPixelRatio(1)', () => viewer.viewport.setPixelRatio(1));
    if (baseline && JSON.stringify(viewer.scene.getDocument()) !== JSON.stringify(baseline)) {
      if (viewer.scene.patch(structuredClone(baseline))) actions.push('scene.patch(baseline)');
      else { await viewer.scene.load(structuredClone(baseline)); actions.push('scene.load(baseline)'); }
    }
    for (const url of this.objectUrls.splice(0)) setTimeout(() => URL.revokeObjectURL(url), 60000);
    return actions;
  }

  dispose(): void {
    void this.cleanup(null, null);
    for (const url of this.objectUrls.splice(0)) URL.revokeObjectURL(url);
  }
}

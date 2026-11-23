import * as THREE from 'three';
import { parseWith, z, type Vec3 } from '@twin/contracts';
import { PickPointOptionsSchema, PickPolylineOptionsSchema, type PickPointOptions, type PickPolylineOptions } from './tools-types.js';
export * from './tools-types.js';

/*
 * Pick tools aligned with wdpapi PickerPoint (StartPickPoint / GetPickedPoints / EndPickPoint) and PickerPolyline
 * (StartPickPolyline / GetPickedPolylines / EndPickPolyline). While a tool is active, left clicks pick points instead
 * of selecting entities; double click (or Esc) closes the current polyline. End* returns the result and removes all
 * helper graphics, restoring normal interaction.
 */



export interface ToolHost {
  world: THREE.Scene;
  layer: HTMLElement;
  camera: THREE.PerspectiveCamera;
  viewport(): { width: number; height: number };
  /** World point under the pointer, honouring coordZRef. */
  pick(clientX: number, clientY: number, mode: 'surface' | 'ground'): THREE.Vector3 | null;
  emit(name: 'tools.pointPicked' | 'tools.polylinePicked', payload: unknown): void;
}

type Mode = { kind: 'point'; options: z.infer<typeof PickPointOptionsSchema> } | { kind: 'polyline'; options: z.infer<typeof PickPolylineOptionsSchema> };
const round = (value: number) => Math.round(value * 1000) / 1000;

export class PickTools {
  private mode: Mode | null = null;
  private points: Vec3[] = [];
  private polylines: Vec3[][] = [];
  private current: Vec3[] = [];
  private readonly group = new THREE.Group();
  private labels: Array<{ element: HTMLDivElement; point: THREE.Vector3 }> = [];
  private line: THREE.Line | null = null;
  constructor(private readonly host: ToolHost) {
    this.group.name = 'twin-pick-tools';
    this.group.renderOrder = 999;
    host.world.add(this.group);
  }
  get active(): 'point' | 'polyline' | null { return this.mode?.kind ?? null; }

  startPickPoint(options: PickPointOptions = {}): void {
    this.end();
    this.mode = { kind: 'point', options: parseWith(PickPointOptionsSchema, options) };
    this.points = [];
  }
  getPickedPoints(): Vec3[] { return structuredClone(this.points); }
  /** Ends point picking, removes markers/labels and returns the picked points. */
  endPickPoint(): Vec3[] {
    const points = this.getPickedPoints();
    if (this.mode?.kind === 'point') this.end();
    return points;
  }
  startPickPolyline(options: PickPolylineOptions = {}): void {
    this.end();
    this.mode = { kind: 'polyline', options: parseWith(PickPolylineOptionsSchema, options) };
    this.polylines = [];
    this.current = [];
  }
  getPickedPolylines(): Vec3[][] {
    const finished = structuredClone(this.polylines);
    return this.current.length >= 2 ? [...finished, structuredClone(this.current)] : finished;
  }
  /** Ends polyline picking (closing the current line), removes helpers and returns all polylines. */
  endPickPolyline(): Vec3[][] {
    if (this.mode?.kind !== 'polyline') return this.getPickedPolylines();
    this.finishPolyline();
    const result = structuredClone(this.polylines);
    this.end();
    return result;
  }
  /** Closes the polyline being drawn; the next click starts a new one. */
  finishPolyline(): void {
    if (this.mode?.kind !== 'polyline') return;
    if (this.current.length >= 2) {
      this.polylines.push(this.current);
      this.host.emit('tools.polylinePicked', { index: this.polylines.length - 1, points: structuredClone(this.current) });
    }
    this.current = [];
    this.line = null;
  }
  /** Returns true when the click was consumed by a tool. */
  handleClick(clientX: number, clientY: number): boolean {
    if (!this.mode) return false;
    const hit = this.host.pick(clientX, clientY, this.mode.options.coordZRef);
    if (!hit) return true;
    const point = [round(hit.x), round(hit.y), round(hit.z)] as Vec3;
    if (this.mode.kind === 'point') {
      this.points.push(point);
      this.decorate(hit, this.points.length);
      this.host.emit('tools.pointPicked', { index: this.points.length - 1, point });
    } else {
      const last = this.current[this.current.length - 1];
      if (last && Math.hypot(last[0] - point[0], last[1] - point[1], last[2] - point[2]) < 1e-3) return true;
      this.current.push(point);
      this.decorate(hit, this.current.length);
      this.redrawLine();
    }
    return true;
  }
  handleDoubleClick(): boolean {
    if (this.mode?.kind !== 'polyline') return false;
    this.finishPolyline();
    return true;
  }
  private decorate(point: THREE.Vector3, index: number): void {
    const options = this.mode!.options;
    if (options.iconShow) {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), new THREE.MeshBasicMaterial({ color: this.mode!.kind === 'point' ? '#ffd23f' : `#${(this.mode as { options: { color: string } }).options.color.replace('#', '')}`, depthTest: false }));
      marker.position.copy(point);
      marker.renderOrder = 999;
      this.group.add(marker);
    }
    if (options.coordinateShow) {
      const element = document.createElement('div');
      element.className = 'twin-pick-label';
      element.textContent = `${index}: ${point.x.toFixed(2)}, ${point.y.toFixed(2)}, ${point.z.toFixed(2)}`;
      element.style.cssText = 'position:absolute;left:0;top:0;padding:2px 6px;border-radius:3px;background:rgba(8,20,36,.85);border:1px solid #ffd23f;color:#ffe9a0;font:11px Consolas,monospace;white-space:nowrap;pointer-events:none';
      this.host.layer.append(element);
      this.labels.push({ element, point: point.clone() });
    }
  }
  private redrawLine(): void {
    if (this.current.length < 2) return;
    const geometry = new THREE.BufferGeometry().setFromPoints(this.current.map(point => new THREE.Vector3(...point)));
    if (this.line) { this.line.geometry.dispose(); this.line.geometry = geometry; return; }
    const color = `#${(this.mode as { options: { color: string } }).options.color.replace('#', '')}`;
    this.line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, depthTest: false }));
    this.line.renderOrder = 999;
    this.group.add(this.line);
  }
  frame(): void {
    if (!this.labels.length) return;
    const { width, height } = this.host.viewport();
    for (const label of this.labels) {
      const projected = label.point.clone().project(this.host.camera);
      const visible = projected.z >= -1 && projected.z <= 1;
      label.element.style.display = visible ? '' : 'none';
      if (visible) label.element.style.transform = `translate(${(projected.x + 1) * width / 2 + 8}px, ${(1 - projected.y) * height / 2 - 8}px) translateY(-100%)`;
    }
  }
  /** Leaves any tool mode and removes helper graphics without returning data. */
  end(): void {
    this.mode = null;
    this.current = [];
    this.line = null;
    for (const child of [...this.group.children]) {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      (mesh.material as THREE.Material | undefined)?.dispose();
      child.removeFromParent();
    }
    for (const label of this.labels) label.element.remove();
    this.labels = [];
  }
  dispose(): void { this.end(); this.group.removeFromParent(); }
}

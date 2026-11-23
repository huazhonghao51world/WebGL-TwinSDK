/** Business-side simulated data source: produces plain values; visual mapping is done by the dashboard through SDK entity APIs. */
export interface DeviceReading { customId: string; temperature: number; rpm: number; alarm: 'none' | 'warning' | 'critical' }
export interface Snapshot { timestamp: number; readings: DeviceReading[] }

export class SimulatedFeed {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly startedAt = Date.now();
  private history: Snapshot[] = [];
  private lastArchived = 0;
  produced = 0;
  constructor(private readonly customIds: string[], private readonly onSnapshot: (snapshot: Snapshot) => void, private readonly onError: (error: unknown) => void) {}
  get historyLength(): number { return this.history.length; }
  start(): void {
    this.stop();
    this.timer = setInterval(() => {
      try { this.tick(); } catch (error) { this.stop(); this.onError(error); }
    }, 500);
    this.tick();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  dispose(): void { this.stop(); this.history = []; }
  replay(index: number): Snapshot {
    this.stop();
    const snapshot = this.history[index];
    if (!snapshot) throw new Error('没有可回放的状态快照');
    this.onSnapshot(snapshot);
    return snapshot;
  }
  private tick(): void {
    const now = Date.now();
    const seconds = (now - this.startedAt) / 1000;
    const readings = this.customIds.map((customId, index) => {
      const temperature = 56 + Math.sin(seconds * 0.25 + index * 0.8) * 21 + (index % 3 === 2 ? 8 : 0);
      const rpm = 1450 + Math.sin(seconds * 0.5 + index) * 35;
      const alarm: DeviceReading['alarm'] = temperature >= 80 ? 'critical' : temperature >= 65 ? 'warning' : 'none';
      return { customId, temperature, rpm, alarm };
    });
    this.produced += readings.length * 2;
    const snapshot = { timestamp: now, readings };
    this.onSnapshot(snapshot);
    if (now - this.lastArchived >= 1000) {
      this.lastArchived = now;
      this.history.push(structuredClone(snapshot));
      if (this.history.length > 60) this.history.shift();
    }
  }
}

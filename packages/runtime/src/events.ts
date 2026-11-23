export class EventBus<Events extends object> {
  private listeners: { [K in keyof Events]?: Set<(event: Events[K]) => void> } = {};
  on<K extends keyof Events>(name: K, listener: (event: Events[K]) => void): () => void {
    const set = this.listeners[name] || new Set<(event: Events[K]) => void>();
    this.listeners[name] = set;
    set.add(listener);
    return () => { set.delete(listener); };
  }
  once<K extends keyof Events>(name: K, listener: (event: Events[K]) => void): () => void {
    const off = this.on(name, event => { off(); listener(event); });
    return off;
  }
  emit<K extends keyof Events>(name: K, event: Events[K]): void {
    for (const listener of [...(this.listeners[name] || [])]) {
      try { listener(event); }
      catch (error) { console.error(`Twin consumer event handler failed: ${String(name)}`, error); }
    }
  }
  clear(): void { this.listeners = {}; }
  has<K extends keyof Events>(name: K): boolean { return (this.listeners[name]?.size || 0) > 0; }
  count(): number {
    let count = 0;
    for (const key in this.listeners) count += this.listeners[key]?.size || 0;
    return count;
  }
}

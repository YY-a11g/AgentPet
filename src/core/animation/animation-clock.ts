// ============================================================
// Animation Clock — unified requestAnimationFrame scheduler
// All pet instances share one rAF loop to reduce CPU wakeups.
// ============================================================

export type FrameCallback = (deltaMs: number, elapsedMs: number) => void;

export type FrameSlot = {
  id: string;
  callback: FrameCallback;
  targetFps: number;
  priority: number;          // higher = called first
  lastFrameTime: number;
  accumulatedDelta: number;
  enabled: boolean;
};

export class AnimationClock {
  private slots: Map<string, FrameSlot> = new Map();
  private rafId: number | null = null;
  private lastTick: number = 0;
  private running: boolean = false;
  private targetInterval: number = 1000 / 60;  // base 60fps tick

  // ---- registration ----

  register(id: string, callback: FrameCallback, targetFps: number = 30, priority: number = 0): void {
    this.slots.set(id, {
      id,
      callback,
      targetFps,
      priority,
      lastFrameTime: performance.now(),
      accumulatedDelta: 0,
      enabled: true,
    });

    if (!this.running) this.start();
  }

  unregister(id: string): void {
    this.slots.delete(id);
    if (this.slots.size === 0) this.stop();
  }

  setEnabled(id: string, enabled: boolean): void {
    const slot = this.slots.get(id);
    if (slot) slot.enabled = enabled;
  }

  /** Dynamically adjust a slot's FPS (used for focus/blur frame rate control) */
  setFps(id: string, fps: number): void {
    const slot = this.slots.get(id);
    if (slot) slot.targetFps = fps;
  }

  private loop = (): void => {
    if (!this.running) return;

    const now = performance.now();
    const rawDelta = now - this.lastTick;
    this.lastTick = now;

    const deltaMs = Math.min(rawDelta, 100);

    const sorted = Array.from(this.slots.values())
      .filter(s => s.enabled)
      .sort((a, b) => b.priority - a.priority);

    for (const slot of sorted) {
      slot.accumulatedDelta += deltaMs;
      const slotInterval = 1000 / slot.targetFps;

      if (slot.accumulatedDelta >= slotInterval) {
        const elapsed = now - slot.lastFrameTime;
        slot.callback(slot.accumulatedDelta, elapsed);
        slot.lastFrameTime = now;
        slot.accumulatedDelta = 0;
      }
    }

    this.scheduleNext();
  };

  private scheduleNext(): void {
    if (typeof requestAnimationFrame !== 'undefined') {
      this.rafId = requestAnimationFrame(this.loop);
    } else {
      // Fallback for Node.js main process
      this.rafId = setTimeout(this.loop, 16) as unknown as number;
    }
  }

  // ---- lifecycle ----

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTick = performance.now();
    this.scheduleNext();
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this.rafId);
      } else {
        clearTimeout(this.rafId);
      }
      this.rafId = null;
    }
  }

  // ---- query ----

  getSlot(id: string): FrameSlot | undefined {
    return this.slots.get(id);
  }

  get activeSlotCount(): number {
    return Array.from(this.slots.values()).filter(s => s.enabled).length;
  }

  /** Total effective frame rate across all slots */
  get combinedLoad(): number {
    return Array.from(this.slots.values())
      .filter(s => s.enabled)
      .reduce((sum, s) => sum + s.targetFps, 0);
  }
}

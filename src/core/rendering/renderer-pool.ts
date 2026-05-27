// ============================================================
// Renderer Pool — manages WebGL contexts & renderer instances
// Limits concurrent WebGL contexts (browser limit is typically 8-16)
// ============================================================

import { ModelType, RendererConfig } from '../types';

export type RendererState = 'idle' | 'active' | 'suspended';

export interface BaseRenderer {
  type: ModelType;
  state: RendererState;
  initialize(config: RendererConfig): Promise<void>;
  render(deltaMs: number): void;
  playAnimation(name: string, loop?: boolean): void;
  setExpression(name: string, weight?: number): void;
  resize(width: number, height: number): void;
  suspend(): void;       // Release GPU resources but keep state
  resume(): Promise<void>;  // Re-acquire resources
  destroy(): void;
}

export class RendererPool {
  private renderers: Map<string, BaseRenderer> = new Map();       // petId → renderer
  private webGLContextCount: number = 0;
  private maxWebGLContexts: number = 3;    // hard limit for shared contexts
  private suspendedQueue: string[] = [];    // petIds waiting for a context slot

  // ---- register / unregister ----

  register(petId: string, renderer: BaseRenderer): void {
    this.renderers.set(petId, renderer);
  }

  unregister(petId: string): void {
    const renderer = this.renderers.get(petId);
    if (renderer) {
      renderer.destroy();
      this.renderers.delete(petId);
      if (this.usesWebGL(renderer.type)) {
        this.webGLContextCount = Math.max(0, this.webGLContextCount - 1);
        this.tryWakeSuspended();
      }
    }
  }

  getRenderer(petId: string): BaseRenderer | undefined {
    return this.renderers.get(petId);
  }

  // ---- context management ----

  private usesWebGL(type: ModelType): boolean {
    return type === '3d-gltf' || type === '3d-vrm' || type === 'live2d-cubism';
  }

  /** Request a WebGL context slot. If none available, suspend least-important renderer. */
  async requestContext(petId: string, _priority: number): Promise<boolean> {
    const renderer = this.renderers.get(petId);
    if (!renderer) return false;
    if (!this.usesWebGL(renderer.type)) return true; // 2D canvas doesn't need WebGL

    if (this.webGLContextCount < this.maxWebGLContexts) {
      this.webGLContextCount++;
      return true;
    }

    // Need to suspend a lower-priority renderer
    const candidates = Array.from(this.renderers.entries())
      .filter(([id, r]) => id !== petId && r.state === 'active' && this.usesWebGL(r.type))
      .sort(([, a], [, b]) => {
        // Sort by state priority: idle < active, then oldest first
        const scoreA = a.state === 'idle' ? 0 : 1;
        const scoreB = b.state === 'idle' ? 0 : 1;
        return scoreA - scoreB;
      });

    if (candidates.length > 0) {
      const [victimId, victim] = candidates[0];
      victim.suspend();
      this.suspendedQueue.push(victimId);
      this.webGLContextCount = Math.max(0, this.webGLContextCount - 1);
      this.webGLContextCount++;
      return true;
    }

    // No one to suspend; queue this pet
    this.suspendedQueue.push(petId);
    renderer.suspend();
    return false;
  }

  releaseContext(petId: string): void {
    const renderer = this.renderers.get(petId);
    if (renderer && this.usesWebGL(renderer.type)) {
      this.webGLContextCount = Math.max(0, this.webGLContextCount - 1);
    }
    this.tryWakeSuspended();
  }

  private async tryWakeSuspended(): Promise<void> {
    while (this.webGLContextCount < this.maxWebGLContexts && this.suspendedQueue.length > 0) {
      const petId = this.suspendedQueue.shift()!;
      const renderer = this.renderers.get(petId);
      if (renderer) {
        await renderer.resume();
        this.webGLContextCount++;
      }
    }
  }

  // ---- batch operations ----

  /** Suspend all renderers (app going to background) */
  suspendAll(): void {
    for (const renderer of this.renderers.values()) {
      if (renderer.state === 'active') {
        renderer.suspend();
      }
    }
  }

  /** Resume all previously active renderers */
  async resumeAll(): Promise<void> {
    for (const renderer of this.renderers.values()) {
      if (renderer.state === 'suspended') {
        await renderer.resume();
      }
    }
  }

  // ---- query ----

  getStats(): { total: number; active: number; suspended: number; webGLContexts: number } {
    let active = 0;
    let suspended = 0;
    for (const r of this.renderers.values()) {
      if (r.state === 'active') active++;
      if (r.state === 'suspended') suspended++;
    }
    return {
      total: this.renderers.size,
      active,
      suspended,
      webGLContexts: this.webGLContextCount,
    };
  }

  destroyAll(): void {
    for (const renderer of this.renderers.values()) {
      renderer.destroy();
    }
    this.renderers.clear();
    this.webGLContextCount = 0;
    this.suspendedQueue = [];
  }
}

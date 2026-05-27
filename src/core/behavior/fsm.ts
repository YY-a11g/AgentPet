// ============================================================
// Finite State Machine — drives per-pet behavior state transitions
// ============================================================

import { AgentState } from '../types';

export type StateTransition = {
  from: AgentState;
  to: AgentState;
};

export type StateHandler = {
  onEnter?: () => void | Promise<void>;
  onExit?: () => void | Promise<void>;
  onUpdate?: (deltaMs: number) => void;
};

export type TransitionGuard = () => boolean | Promise<boolean>;

export class FiniteStateMachine {
  private current: AgentState;
  private previous: AgentState | null = null;
  private handlers: Map<AgentState, StateHandler> = new Map();
  private guards: Map<string, TransitionGuard> = new Map();   // key: "from->to"
  private transitionListeners: Array<(from: AgentState, to: AgentState) => void> = [];
  private timeInState: number = 0;

  constructor(initial: AgentState = AgentState.Idle) {
    this.current = initial;
  }

  // ---- state management ----

  get state(): AgentState {
    return this.current;
  }

  get previousState(): AgentState | null {
    return this.previous;
  }

  get stateDuration(): number {
    return this.timeInState;
  }

  registerHandler(state: AgentState, handler: StateHandler): void {
    this.handlers.set(state, handler);
  }

  addGuard(from: AgentState, to: AgentState, guard: TransitionGuard): void {
    this.guards.set(`${from}->${to}`, guard);
  }

  onTransition(listener: (from: AgentState, to: AgentState) => void): void {
    this.transitionListeners.push(listener);
  }

  // ---- transition ----

  async transition(to: AgentState): Promise<boolean> {
    if (to === this.current) return false;

    // Check guard
    const guard = this.guards.get(`${this.current}->${to}`);
    if (guard) {
      const allowed = await guard();
      if (!allowed) return false;
    }

    // Exit current state
    const currentHandler = this.handlers.get(this.current);
    if (currentHandler?.onExit) {
      await currentHandler.onExit();
    }

    // Perform transition
    this.previous = this.current;
    this.current = to;
    this.timeInState = 0;

    // Enter new state
    const nextHandler = this.handlers.get(to);
    if (nextHandler?.onEnter) {
      await nextHandler.onEnter();
    }

    // Notify listeners
    for (const listener of this.transitionListeners) {
      listener(this.previous, to);
    }

    return true;
  }

  /** Force transition, bypassing guards */
  async forceTransition(to: AgentState): Promise<void> {
    const currentHandler = this.handlers.get(this.current);
    if (currentHandler?.onExit) {
      await currentHandler.onExit();
    }

    this.previous = this.current;
    this.current = to;
    this.timeInState = 0;

    const nextHandler = this.handlers.get(to);
    if (nextHandler?.onEnter) {
      await nextHandler.onEnter();
    }

    for (const listener of this.transitionListeners) {
      listener(this.previous, to);
    }
  }

  // ---- update tick ----

  update(deltaMs: number): void {
    this.timeInState += deltaMs;
    const handler = this.handlers.get(this.current);
    handler?.onUpdate?.(deltaMs);
  }

  // ---- check allowed transitions ----

  canTransition(to: AgentState): boolean {
    const guard = this.guards.get(`${this.current}->${to}`);
    // Without a guard, any transition is allowed
    return guard === undefined;
  }

  reset(initial: AgentState = AgentState.Idle): void {
    this.previous = null;
    this.current = initial;
    this.timeInState = 0;
  }
}

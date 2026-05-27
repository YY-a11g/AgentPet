// ============================================================
// Behavior Decision Engine — integrates FSM + Emotion + context
// to produce behavioral outputs (animations, expressions, actions)
// ============================================================

import { AgentState, EmotionVector, PersonalityProfile, PetConfig } from '../types';
import { FiniteStateMachine } from './fsm';
import { EmotionEngine, EmotionEvent } from './emotion-engine';
import { ConfigRuntime, BehaviorActionDef, IdleActionRule } from '../config-runtime';

export type BehaviorAction =
  | { type: 'play_animation'; name: string; priority: number }
  | { type: 'show_bubble'; text: string; duration: number }
  | { type: 'move_to'; x: number; y: number; speed: number }
  | { type: 'look_at'; x: number; y: number }
  | { type: 'idle_action'; name: string }
  | { type: 'social_gesture'; targetPetId: string; gesture: string }
  | { type: 'play_sound'; name: string }
  | { type: 'change_expression'; expression: string };

export type BehaviorContext = {
  timeOfDay: number;
  idleTime: number;
  nearbyPets: string[];
  userActive: boolean;
  unreadNotifications: number;
  pendingTasks: number;
};

function defToAction(def: BehaviorActionDef): BehaviorAction {
  return { ...def } as BehaviorAction;
}

export class BehaviorDecisionEngine {
  private fsm: FiniteStateMachine;
  private emotion: EmotionEngine;
  private config: PetConfig;
  private idleActionTimer: number = 0;
  private lastUserInteraction: number = Date.now();
  private outputQueue: BehaviorAction[] = [];
  private unsubConfig: () => void;

  constructor(config: PetConfig) {
    this.config = config;
    this.fsm = new FiniteStateMachine(AgentState.Idle);
    this.emotion = new EmotionEngine(config.personality.traits);
    this.setupStateHandlers();

    this.unsubConfig = ConfigRuntime.onChange(() => {
      this.setupStateHandlers();
    });
  }

  get idleActionInterval(): number {
    return ConfigRuntime.get('idleActionIntervalMs');
  }

  private setupStateHandlers(): void {
    const behaviors = ConfigRuntime.get('stateBehaviors');

    // Idle handler is always present
    this.fsm.registerHandler(AgentState.Idle, {
      onEnter: () => { this.idleActionTimer = 0; },
      onUpdate: (deltaMs: number) => {
        this.idleActionTimer += deltaMs;
        if (this.idleActionTimer >= this.idleActionInterval) {
          this.idleActionTimer = 0;
          this.emitIdleAction();
        }
      },
    });

    for (const [stateKey, behavior] of Object.entries(behaviors)) {
      if (stateKey === AgentState.Idle) continue;
      const state = stateKey as AgentState;
      const enterActions = behavior.enterActions;
      if (enterActions.length === 0) continue;

      this.fsm.registerHandler(state, {
        onEnter: () => {
          for (const def of enterActions) {
            if (def.type === 'play_animation' && state === AgentState.Success) {
              const mood = this.emotion.mood;
              this.queueAction(defToAction({
                ...def,
                name: mood > 0 ? def.name : 'success_modest',
              }));
            } else {
              this.queueAction(defToAction(def));
            }
          }
        },
      });
    }
  }

  private emitIdleAction(): void {
    const ctx = this.buildContext();
    const actions: BehaviorAction[] = [];
    const p = this.config.personality.traits;
    const rules = ConfigRuntime.get('idleActionRules');

    for (const rule of rules) {
      if (this.evaluateIdleCondition(rule, p, ctx)) {
        for (const def of rule.actions) {
          actions.push(defToAction(def));
        }
      }
    }

    // Boredom check
    if (ctx.idleTime > ConfigRuntime.get('boredomThresholdMs') && p.extraversion > 0.6) {
      // Already handled by the last idle rule
    }

    for (const action of actions) {
      this.queueAction(action);
    }
  }

  private evaluateIdleCondition(
    rule: IdleActionRule,
    traits: import('../types').PersonalityTraits,
    ctx: BehaviorContext,
  ): boolean {
    try {
      const random = Math.random();
      return new Function('random', 'traits', 'ctx', `return ${rule.condition}`)(random, traits, ctx);
    } catch {
      return false;
    }
  }

  private buildContext(): BehaviorContext {
    const now = new Date();
    const nearbyPets = (this as any)._nearbyPets || [];
    return {
      timeOfDay: now.getHours(),
      idleTime: Date.now() - this.lastUserInteraction,
      nearbyPets,
      userActive: true,
      unreadNotifications: 0,
      pendingTasks: 0,
    };
  }

  setNearbyPets(petIds: string[]): void {
    (this as any)._nearbyPets = petIds;
  }

  queueAction(action: BehaviorAction): void {
    this.outputQueue.push(action);
  }

  drainActions(): BehaviorAction[] {
    const actions = [...this.outputQueue];
    this.outputQueue = [];
    return actions;
  }

  get state(): AgentState { return this.fsm.state; }
  get emotionState() { return this.emotion.current; }
  get mood(): number { return this.emotion.mood; }

  async setState(state: AgentState): Promise<boolean> {
    return this.fsm.transition(state);
  }

  async forceState(state: AgentState): Promise<void> {
    return this.fsm.forceTransition(state);
  }

  triggerEmotion(event: EmotionEvent): void {
    this.emotion.applyEvent(event);
  }

  onUserInteraction(): void {
    this.lastUserInteraction = Date.now();
    this.emotion.applyEvent({ type: 'user_attention', intensity: 0.4, source: 'user' });
  }

  update(deltaMs: number): void {
    this.fsm.update(deltaMs);
    this.emotion.update(deltaMs / 1000);
    this.buildContext();
  }

  shouldSocialInteract(otherPetState: AgentState, distance: number): boolean {
    if (distance > ConfigRuntime.get('socialProximityPx')) return false;
    if (this.fsm.state !== AgentState.Idle) return false;
    const p = this.config.personality.traits;
    return p.extraversion > 0.4 && Math.random() < ConfigRuntime.get('socialInteractionChance');
  }

  serialize() {
    return {
      fsmState: this.fsm.state,
      emotion: this.emotion.serialize(),
      lastUserInteraction: this.lastUserInteraction,
    };
  }

  deserialize(data: ReturnType<typeof this.serialize>): void {
    this.emotion.deserialize(data.emotion);
    this.lastUserInteraction = data.lastUserInteraction;
  }

  destroy(): void {
    this.unsubConfig();
  }
}

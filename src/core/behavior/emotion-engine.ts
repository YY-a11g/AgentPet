// ============================================================
// Emotion Engine — Plutchik-inspired emotion model with decay
// ============================================================

import { EmotionVector, EmotionState, DEFAULT_EMOTION, PersonalityTraits } from '../types';
import { ConfigRuntime } from '../config-runtime';

export type EmotionEvent = {
  type: EmotionEventType;
  intensity: number;
  source: string;
};

export type EmotionEventType =
  | 'user_praise'
  | 'user_scold'
  | 'task_success'
  | 'task_failure'
  | 'pet_greeting'
  | 'pet_conflict'
  | 'surprise_event'
  | 'idle_boredom'
  | 'user_attention'
  | 'user_ignore';

export class EmotionEngine {
  private state: EmotionState;
  private personality: PersonalityTraits;
  private unsubConfig: () => void;

  constructor(personality: PersonalityTraits, initial?: Partial<EmotionVector>) {
    this.personality = personality;
    const baseline = this.computeBaseline();
    this.state = {
      current: { ...baseline, ...initial },
      baseline,
      decayRate: ConfigRuntime.get('emotionDecayRate'),
      lastUpdated: Date.now(),
    };

    this.unsubConfig = ConfigRuntime.onChange(() => {
      this.state.decayRate = ConfigRuntime.get('emotionDecayRate');
      this.state.baseline = this.computeBaseline();
    });
  }

  private computeBaseline(): EmotionVector {
    const p = this.personality;
    const formula = ConfigRuntime.get('emotionBaselineFormula');

    const evalFormula = (expr: string): number => {
      try {
        const fn = new Function('openness', 'conscientiousness', 'extraversion', 'agreeableness', 'neuroticism',
          `return Math.max(0, Math.min(1, ${expr}));`);
        return fn(p.openness, p.conscientiousness, p.extraversion, p.agreeableness, p.neuroticism);
      } catch {
        return 0.5;
      }
    };

    return {
      joy: evalFormula(formula.joy),
      sadness: evalFormula(formula.sadness),
      anger: evalFormula(formula.anger),
      fear: evalFormula(formula.fear),
      surprise: evalFormula(formula.surprise),
      trust: evalFormula(formula.trust),
      anticipation: evalFormula(formula.anticipation),
    };
  }

  // ---- current state ----

  get current(): EmotionVector {
    return { ...this.state.current };
  }

  get baseline(): EmotionVector {
    return { ...this.state.baseline };
  }

  /** Dominant emotion label */
  get dominant(): { emotion: keyof EmotionVector; intensity: number } {
    let maxKey: keyof EmotionVector = 'joy';
    let maxVal = 0;
    for (const [key, val] of Object.entries(this.state.current)) {
      if (val > maxVal) {
        maxVal = val;
        maxKey = key as keyof EmotionVector;
      }
    }
    return { emotion: maxKey, intensity: maxVal };
  }

  /** Combined mood score: -1 (very negative) to +1 (very positive) */
  get mood(): number {
    const c = this.state.current;
    return (c.joy + c.trust + c.anticipation - c.sadness - c.anger - c.fear) / 3;
  }

  // ---- event injection ----

  applyEvent(event: EmotionEvent): void {
    const deltas = this.eventToDelta(event);
    for (const [key, delta] of Object.entries(deltas)) {
      const k = key as keyof EmotionVector;
      this.state.current[k] = clamp(this.state.current[k] + delta, 0, 1);
    }
    this.state.lastUpdated = Date.now();
  }

  private eventToDelta(event: EmotionEvent): Partial<EmotionVector> {
    const i = event.intensity;
    const deltas = ConfigRuntime.get('emotionEventDeltas');
    const base = deltas[event.type];
    if (!base) return {};

    const result: Partial<EmotionVector> = {};
    for (const [key, val] of Object.entries(base)) {
      (result as any)[key] = val * i;
    }
    return result;
  }

  /** Blend another emotion vector into current (used for social mirroring) */
  mirror(other: EmotionVector, factor: number): void {
    const open = this.personality.openness; // more open pets mirror more
    const effectiveFactor = factor * open;
    for (const key of Object.keys(this.state.current) as Array<keyof EmotionVector>) {
      this.state.current[key] = lerp(this.state.current[key], other[key], effectiveFactor);
    }
  }

  // ---- decay update (call each frame or on timer) ----

  update(deltaSec: number): void {
    const decay = this.state.decayRate * deltaSec;
    for (const key of Object.keys(this.state.current) as Array<keyof EmotionVector>) {
      this.state.current[key] = lerp(this.state.current[key], this.state.baseline[key], decay);
    }
  }

  // ---- personality update (if traits change at runtime) ----

  updatePersonality(traits: PersonalityTraits): void {
    this.personality = traits;
    this.state.baseline = this.computeBaseline();
  }

  // ---- serialization ----

  serialize(): EmotionState {
    return structuredClone(this.state);
  }

  deserialize(state: EmotionState): void {
    this.state = structuredClone(state);
  }
}

// ---- helpers ----

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

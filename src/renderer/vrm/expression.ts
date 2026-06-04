// VRM Expression system — smooth emotion transitions with compound blendshapes.
//
// Ported from @proj-airi/stage-ui-three composables/vrm/expression.ts.
// De-Vue-ified: ref() → plain mutable state, no reactivity.
//
// Key features:
//   - Compound emotions (e.g. "happy" = happy + aa blendshapes)
//   - Cubic-eased lerp transitions between emotion states
//   - Auto-reset to neutral after configurable timeout
//   - Clamped intensity (0–1) per emotion

export interface ExpressionDef {
  name: string;
  value: number;
  duration?: number;
  curve?: (t: number) => number;
}

export interface EmotionState {
  expression?: ExpressionDef[];
  blendDuration?: number;
}

export interface EmoteState {
  currentEmotion: string | null;
  isTransitioning: boolean;
  transitionProgress: number;
  currentExpressionValues: Map<string, number>;
  targetExpressionValues: Map<string, number>;
  resetTimeoutId: ReturnType<typeof setTimeout> | null;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function clampIntensity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

const DEFAULT_BLEND_DURATION = 0.3;

const EMOTION_STATES = new Map<string, EmotionState>([
  ['happy', {
    expression: [
      { name: 'happy', value: 0.7, duration: 0.3 },
      { name: 'aa', value: 0.2 },
    ],
    blendDuration: 0.4,
  }],
  ['sad', {
    expression: [
      { name: 'sad', value: 0.7 },
      { name: 'oh', value: 0.15 },
    ],
    blendDuration: 0.4,
  }],
  ['angry', {
    expression: [
      { name: 'angry', value: 0.7 },
      { name: 'ee', value: 0.3 },
    ],
    blendDuration: 0.3,
  }],
  ['surprised', {
    expression: [
      { name: 'surprised', value: 0.8 },
      { name: 'oh', value: 0.4 },
    ],
    blendDuration: 0.15,
  }],
  ['neutral', {
    expression: [
      { name: 'neutral', value: 1.0 },
    ],
    blendDuration: 0.6,
  }],
  ['think', {
    expression: [
      { name: 'think', value: 0.7 },
    ],
    blendDuration: 0.5,
  }],
]);

export function createEmoteState(): EmoteState {
  return {
    currentEmotion: null,
    isTransitioning: false,
    transitionProgress: 0,
    currentExpressionValues: new Map(),
    targetExpressionValues: new Map(),
    resetTimeoutId: null,
  };
}

export function addEmotionState(emotionName: string, state: EmotionState): void {
  EMOTION_STATES.set(emotionName, state);
}

export function removeEmotionState(emotionName: string): void {
  EMOTION_STATES.delete(emotionName);
}

function clearResetTimeout(state: EmoteState): void {
  if (state.resetTimeoutId !== null) {
    clearTimeout(state.resetTimeoutId);
    state.resetTimeoutId = null;
  }
}

/**
 * Transition to an emotion with optional intensity (0–1).
 * Blends smoothly from current expression values to target using cubic easing.
 */
export function setEmotion(
  vrm: any,
  state: EmoteState,
  emotionName: string,
  intensity: number = 1,
): void {
  clearResetTimeout(state);

  if (!EMOTION_STATES.has(emotionName)) {
    console.warn(`[Expression] Emotion "${emotionName}" not found`);
    return;
  }

  const emotionState = EMOTION_STATES.get(emotionName)!;
  state.currentEmotion = emotionName;
  state.isTransitioning = true;
  state.transitionProgress = 0;
  state.currentExpressionValues.clear();
  state.targetExpressionValues.clear();

  const normalizedIntensity = clampIntensity(intensity);

  // Capture current values as start point for lerp
  if (vrm?.expressionManager) {
    const em = vrm.expressionManager;
    const expressionNames = em.getExpressionNames
      ? em.getExpressionNames()
      : Object.keys(em.expressionMap || {});
    for (const name of expressionNames) {
      const currentValue = em.getValue(name) || 0;
      state.currentExpressionValues.set(name, currentValue);
      state.targetExpressionValues.set(name, 0);
    }
  }

  // Set target values from emotion definition
  for (const expr of emotionState.expression || []) {
    state.targetExpressionValues.set(expr.name, expr.value * normalizedIntensity);
  }
}

/**
 * Set an emotion that automatically resets to neutral after `ms` milliseconds.
 */
export function setEmotionWithResetAfter(
  vrm: any,
  state: EmoteState,
  emotionName: string,
  ms: number,
  intensity: number = 1,
): void {
  clearResetTimeout(state);
  setEmotion(vrm, state, emotionName, intensity);

  state.resetTimeoutId = setTimeout(() => {
    setEmotion(vrm, state, 'neutral');
    state.resetTimeoutId = null;
  }, ms);
}

/**
 * Call every frame BEFORE vrm.update().
 * Advances the transition and applies interpolated expression values.
 */
export function updateEmote(vrm: any, state: EmoteState, deltaTime: number): void {
  if (!state.isTransitioning || !state.currentEmotion) return;
  if (!vrm?.expressionManager) return;

  const emotionState = EMOTION_STATES.get(state.currentEmotion);
  if (!emotionState) return;

  const blendDuration = emotionState.blendDuration || DEFAULT_BLEND_DURATION;

  state.transitionProgress += deltaTime / blendDuration;
  if (state.transitionProgress >= 1.0) {
    state.transitionProgress = 1.0;
    state.isTransitioning = false;
  }

  const t = easeInOutCubic(state.transitionProgress);

  for (const [exprName, targetValue] of state.targetExpressionValues) {
    const startValue = state.currentExpressionValues.get(exprName) || 0;
    const currentValue = lerp(startValue, targetValue, t);
    vrm.expressionManager.setValue(exprName, currentValue);
  }
}

/**
 * Clean up — clear any pending auto-reset timeout.
 */
export function disposeEmote(state: EmoteState): void {
  clearResetTimeout(state);
}

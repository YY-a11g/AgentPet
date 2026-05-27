// ============================================================
// ConfigRuntime — externalized behavior/animation/emotion mappings
// Replaces hardcoded dependencies with a runtime-configurable
// data store. All modules read from this single source of truth.
// ============================================================

import {
  AgentState, EmotionVector, EmotionModifier, AnimationMapping,
} from './types';

// ---- Re-export types that consumers need ----
export type { EmotionModifier, AnimationMapping };

// ============================================================
// Mouse Interaction Config — click/double-click/right-click
// ============================================================
export type MouseActionType = 'motion' | 'chat' | 'contextMenu' | 'none';

export interface MouseAction {
  type: MouseActionType;
  /** Motion name to play (only for type='motion'). Examples: tap, flick, flickUp, flickDown, special, idle */
  motionName?: string;
}

export interface MouseInteractionConfig {
  click: MouseAction;
  doubleClick: MouseAction;
  rightClick: MouseAction;
}

// ============================================================
// Motion Description Config — catalog of available motions for
// the LLM and control panel. Maps motion names to human-readable
// descriptions and usage hints (when to trigger).
// ============================================================
export interface MotionDescriptionEntry {
  /** Motion name / state keyword (e.g. "tap", "happy", "flick") */
  motionName: string;
  /** Human-readable description of what the motion looks like */
  description: string;
  /** Guidance on when this motion should be triggered */
  usageHint: string;
}

export type MotionDescriptionsConfig = MotionDescriptionEntry[];

// ============================================================
// State → Animation Config
// ============================================================
export interface StateAnimationConfig {
  animationName: string;
  priority: number;
  blendDuration: number;
  loop: boolean;
}

// ============================================================
// State → Behavior Config
// ============================================================
export type BehaviorActionDef =
  | { type: 'play_animation'; name: string; priority: number }
  | { type: 'show_bubble'; text: string; duration: number }
  | { type: 'idle_action'; name: string }
  | { type: 'social_gesture'; gesture: string }
  | { type: 'change_expression'; expression: string };

export interface StateBehaviorConfig {
  enterActions: BehaviorActionDef[];
}

// ============================================================
// Idle Action Rule
// ============================================================
export interface IdleActionRule {
  /** Human-readable description */
  label: string;
  /** JS expression evaluated against: random, personality traits, ctx */
  condition: string;
  /** Actions to emit when condition is true */
  actions: BehaviorActionDef[];
}

// ============================================================
// Emotion → VFX Rule
// ============================================================
export interface EmotionVFXRule {
  emotion: keyof EmotionVector;
  threshold: number;
  effectType: 'particles' | 'overlay';
  preset: string;
}

// ============================================================
// Physical Modifier Config
// ============================================================
export interface PhysicalModifierConfig {
  mouseProximity: {
    thresholdPx: number;
    speedFactor: number;
  };
  dragging: {
    speedMultiplier: number;
  };
  collision: {
    intensityMultiplier: number;
  };
}

// ============================================================
// Emotion Baseline Formula
// ============================================================
export interface EmotionBaselineFormula {
  joy: string;
  sadness: string;
  anger: string;
  fear: string;
  surprise: string;
  trust: string;
  anticipation: string;
}

// ============================================================
// Full Runtime Config
// ============================================================
export interface RuntimeConfigData {
  mouseInteractions: MouseInteractionConfig;
  motionDescriptions: MotionDescriptionsConfig;
  stateAnimations: Record<string, StateAnimationConfig>;
  animationEmotionModifiers: Record<string, EmotionModifier[]>;
  stateBehaviors: Record<string, StateBehaviorConfig>;
  idleActionRules: IdleActionRule[];
  emotionEventDeltas: Record<string, Partial<EmotionVector>>;
  emotionVFXRules: EmotionVFXRule[];
  physicalModifiers: PhysicalModifierConfig;
  emotionBaselineFormula: EmotionBaselineFormula;
  emotionDecayRate: number;
  idleActionIntervalMs: number;
  boredomThresholdMs: number;
  socialProximityPx: number;
  socialInteractionChance: number;
  emotionBubbleDelay: number;
}

// ============================================================
// Defaults (mirrors current hardcoded values)
// ============================================================

const DEFAULT_MOUSE_INTERACTIONS: MouseInteractionConfig = {
  click:       { type: 'motion', motionName: 'tap' },
  doubleClick: { type: 'chat' },
  rightClick:  { type: 'contextMenu' },
};

const DEFAULT_MOTION_DESCRIPTIONS: MotionDescriptionsConfig = [
  { motionName: 'tap',        description: '轻拍/点击反应',           usageHint: '用户单击宠物时；对话中表示轻微肯定、打招呼、或回应简短问题' },
  { motionName: 'flick',      description: '滑动/轻拂动作',           usageHint: '表示引导注意、指向某物、或轻松地切换话题' },
  { motionName: 'idle',       description: '待机/呼吸动作',           usageHint: '默认空闲状态；对话等待用户输入时' },
  { motionName: 'special',    description: '特殊动作',                 usageHint: '表示特别提醒、强调重要信息或庆祝' },
  { motionName: 'happy',      description: '开心/高兴动作',           usageHint: '对话中收到好消息、用户表扬宠物、或完成任务后' },
  { motionName: 'sad',        description: '伤心/难过动作',           usageHint: '对话中听到坏消息、用户表达不满、或任务失败时' },
  { motionName: 'surprised',  description: '惊讶动作',                 usageHint: '对话中收到意外信息、用户说出惊人的内容时' },
  { motionName: 'thinking',   description: '思考动作',                 usageHint: '对话中处理复杂问题、等待LLM响应时' },
  { motionName: 'talking',    description: '说话动作',                 usageHint: '对话中宠物正在回复用户时使用' },
  { motionName: 'listening',  description: '倾听动作',                 usageHint: '对话中用户正在说话或输入时' },
  { motionName: 'working',    description: '工作中动作',               usageHint: '执行工具调用或后台任务时' },
  { motionName: 'waiting',    description: '等待动作',                 usageHint: '等待外部事件、用户确认或长时间操作时' },
];

const DEFAULT_STATE_ANIMATIONS: Record<string, StateAnimationConfig> = {
  [AgentState.Idle]:        { animationName: 'idle',       priority: 10, blendDuration: 300, loop: true },
  [AgentState.Listening]:   { animationName: 'listening',  priority: 60, blendDuration: 200, loop: true },
  [AgentState.Thinking]:    { animationName: 'thinking',   priority: 70, blendDuration: 200, loop: true },
  [AgentState.Planning]:    { animationName: 'thinking',   priority: 70, blendDuration: 200, loop: true },
  [AgentState.Executing]:   { animationName: 'working',    priority: 75, blendDuration: 150, loop: true },
  [AgentState.Speaking]:    { animationName: 'talking',    priority: 80, blendDuration: 100, loop: true },
  [AgentState.WaitingUser]: { animationName: 'waiting',    priority: 50, blendDuration: 300, loop: true },
  [AgentState.Success]:     { animationName: 'happy',      priority: 85, blendDuration: 200, loop: false },
  [AgentState.Error]:       { animationName: 'sad',        priority: 85, blendDuration: 150, loop: false },
  [AgentState.Interrupted]: { animationName: 'surprised',  priority: 90, blendDuration: 100, loop: false },
};

const DEFAULT_ANIMATION_EMOTION_MODIFIERS: Record<string, EmotionModifier[]> = {
  idle: [
    { emotion: 'joy', targetAnimationProperty: 'speed', factor: 0.5 },
    { emotion: 'sadness', targetAnimationProperty: 'amplitude', factor: -0.3 },
  ],
  thinking: [
    { emotion: 'anticipation', targetAnimationProperty: 'speed', factor: 0.4 },
  ],
  talking: [
    { emotion: 'joy', targetAnimationProperty: 'amplitude', factor: 0.6 },
    { emotion: 'anger', targetAnimationProperty: 'intensity', factor: 0.3 },
  ],
  happy: [
    { emotion: 'joy', targetAnimationProperty: 'amplitude', factor: 0.8 },
    { emotion: 'surprise', targetAnimationProperty: 'speed', factor: 0.5 },
  ],
  sad: [
    { emotion: 'sadness', targetAnimationProperty: 'amplitude', factor: -0.4 },
    { emotion: 'fear', targetAnimationProperty: 'speed', factor: -0.2 },
  ],
};

const DEFAULT_STATE_BEHAVIORS: Record<string, StateBehaviorConfig> = {
  [AgentState.Idle]:        { enterActions: [] },
  [AgentState.Listening]:   { enterActions: [{ type: 'play_animation', name: 'listening', priority: 70 }] },
  [AgentState.Thinking]:    { enterActions: [
    { type: 'play_animation', name: 'thinking', priority: 80 },
    { type: 'show_bubble', text: '...', duration: 2000 },
  ]},
  [AgentState.Planning]:    { enterActions: [{ type: 'play_animation', name: 'thinking', priority: 80 }] },
  [AgentState.Executing]:   { enterActions: [{ type: 'play_animation', name: 'working', priority: 80 }] },
  [AgentState.Speaking]:    { enterActions: [{ type: 'play_animation', name: 'talking', priority: 80 }] },
  [AgentState.WaitingUser]: { enterActions: [] },
  [AgentState.Success]:     { enterActions: [{ type: 'play_animation', name: 'happy_jump', priority: 90 }] },
  [AgentState.Error]:       { enterActions: [
    { type: 'play_animation', name: 'error_sad', priority: 90 },
    { type: 'show_bubble', text: '!', duration: 1500 },
  ]},
  [AgentState.Interrupted]: { enterActions: [{ type: 'play_animation', name: 'surprised', priority: 95 }] },
};

const DEFAULT_IDLE_ACTION_RULES: IdleActionRule[] = [
  {
    label: '眨眼 (blink)',
    condition: 'random < 0.3',
    actions: [{ type: 'idle_action', name: 'blink' }],
  },
  {
    label: '挥手 (wave) — 外向性格',
    condition: 'random >= 0.3 && random < 0.5 && traits.extraversion > 0.5',
    actions: [{ type: 'idle_action', name: 'wave' }],
  },
  {
    label: '伸展 (stretch)',
    condition: 'random >= 0.5 && random < 0.65',
    actions: [{ type: 'idle_action', name: 'stretch' }],
  },
  {
    label: '瞥向附近宠物 (glance)',
    condition: 'random >= 0.65 && random < 0.75 && ctx.nearbyPets.length > 0',
    actions: [{ type: 'social_gesture', gesture: 'glance' }],
  },
  {
    label: '主动询问 — 尽责性格',
    condition: 'random >= 0.75 && random < 0.85 && ctx.pendingTasks > 0 && traits.conscientiousness > 0.5',
    actions: [{ type: 'show_bubble', text: '有什么需要帮忙的吗？', duration: 3000 }],
  },
  {
    label: '无聊叹气 — 空闲>60s + 外向性格',
    condition: 'ctx.idleTime > 60000 && traits.extraversion > 0.6',
    actions: [{ type: 'idle_action', name: 'bored_sigh' }],
  },
];

const DEFAULT_EMOTION_EVENT_DELTAS: Record<string, Partial<EmotionVector>> = {
  user_praise:      { joy: 0.15, trust: 0.1, sadness: -0.05 },
  user_scold:       { sadness: 0.15, anger: 0.05, joy: -0.1, trust: -0.05 },
  task_success:     { joy: 0.2, anticipation: 0.05, sadness: -0.05 },
  task_failure:     { sadness: 0.15, fear: 0.05, joy: -0.05 },
  pet_greeting:     { joy: 0.1, trust: 0.1, surprise: 0.05 },
  pet_conflict:     { anger: 0.1, sadness: 0.05, trust: -0.05 },
  surprise_event:   { surprise: 0.25, anticipation: 0.1 },
  idle_boredom:     { sadness: 0.03, anticipation: -0.02, joy: -0.02 },
  user_attention:   { joy: 0.1, trust: 0.05, anticipation: 0.05 },
  user_ignore:      { sadness: 0.05, trust: -0.03, joy: -0.03 },
};

const DEFAULT_EMOTION_VFX_RULES: EmotionVFXRule[] = [
  { emotion: 'joy',     threshold: 0.7, effectType: 'particles', preset: 'hearts' },
  { emotion: 'sadness', threshold: 0.6, effectType: 'particles', preset: 'teardrops' },
  { emotion: 'anger',   threshold: 0.5, effectType: 'overlay',   preset: 'steam' },
  { emotion: 'surprise',threshold: 0.6, effectType: 'particles', preset: 'exclamation' },
];

const DEFAULT_PHYSICAL_MODIFIERS: PhysicalModifierConfig = {
  mouseProximity: { thresholdPx: 200, speedFactor: 0.3 },
  dragging: { speedMultiplier: 0.5 },
  collision: { intensityMultiplier: 1.2 },
};

const DEFAULT_EMOTION_BASELINE_FORMULA: EmotionBaselineFormula = {
  joy:           '0.4 + extraversion * 0.3 + agreeableness * 0.2',
  sadness:       '(1 - extraversion) * 0.2 + neuroticism * 0.3',
  anger:         'neuroticism * 0.15',
  fear:          'neuroticism * 0.2 - openness * 0.1',
  surprise:      'openness * 0.3',
  trust:         'agreeableness * 0.4 + (1 - neuroticism) * 0.2',
  anticipation:  'openness * 0.2 + conscientiousness * 0.2',
};

// ============================================================
// ConfigRuntime singleton
// ============================================================

class ConfigRuntimeImpl {
  private data: RuntimeConfigData;
  private listeners: Array<() => void> = [];

  constructor() {
    this.data = this.buildDefaults();
  }

  private buildDefaults(): RuntimeConfigData {
    return {
      mouseInteractions: { ...DEFAULT_MOUSE_INTERACTIONS },
      motionDescriptions: DEFAULT_MOTION_DESCRIPTIONS.map(e => ({ ...e })),
      stateAnimations: { ...DEFAULT_STATE_ANIMATIONS },
      animationEmotionModifiers: { ...DEFAULT_ANIMATION_EMOTION_MODIFIERS },
      stateBehaviors: { ...DEFAULT_STATE_BEHAVIORS },
      idleActionRules: DEFAULT_IDLE_ACTION_RULES.map(r => ({ ...r, actions: [...r.actions] })),
      emotionEventDeltas: { ...DEFAULT_EMOTION_EVENT_DELTAS },
      emotionVFXRules: DEFAULT_EMOTION_VFX_RULES.map(r => ({ ...r })),
      physicalModifiers: { ...DEFAULT_PHYSICAL_MODIFIERS },
      emotionBaselineFormula: { ...DEFAULT_EMOTION_BASELINE_FORMULA },
      emotionDecayRate: 0.02,
      idleActionIntervalMs: 8000,
      boredomThresholdMs: 60000,
      socialProximityPx: 300,
      socialInteractionChance: 0.02,
      emotionBubbleDelay: 2000,
    };
  }

  /** Get all config data (returns a deep copy) */
  getAll(): RuntimeConfigData {
    return JSON.parse(JSON.stringify(this.data));
  }

  /** Replace entire config (used for import/restore) */
  setAll(data: RuntimeConfigData): void {
    this.data = JSON.parse(JSON.stringify(data));
    this.notifyListeners();
  }

  /** Get a specific section */
  get<K extends keyof RuntimeConfigData>(key: K): RuntimeConfigData[K] {
    return JSON.parse(JSON.stringify(this.data[key]));
  }

  /** Update a specific section */
  set(key: keyof RuntimeConfigData, value: any): void {
    (this.data as any)[key] = value;
    this.notifyListeners();
  }

  /** Reset a section (or all) to defaults */
  reset(key?: keyof RuntimeConfigData): void {
    const defaults = this.buildDefaults();
    if (key) {
      (this.data as any)[key] = defaults[key];
    } else {
      this.data = defaults;
    }
    this.notifyListeners();
  }

  /** Subscribe to config changes */
  onChange(fn: () => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter(l => l !== fn);
    };
  }

  private notifyListeners(): void {
    for (const fn of this.listeners) fn();
  }
}

/** Global config runtime singleton */
export const ConfigRuntime = new ConfigRuntimeImpl();

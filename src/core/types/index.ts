// ============================================================
// AgentPet — Shared Types & Interfaces
// ============================================================

// ---------- Pet identity ----------
export interface PetConfig {
  id: string;
  name: string;
  role: PetRole;
  personality: PersonalityProfile;
  appearance: AppearanceConfig;
  tools: ToolPermission[];
}

export type PetRole = 'assistant' | 'companion' | 'butler' | 'researcher' | 'cheerleader' | 'custom';

export interface PersonalityProfile {
  traits: PersonalityTraits;
  speechStyle: SpeechStyle;
  interests: string[];
  boundaries: string[];       // topics to avoid
}

export interface PersonalityTraits {
  openness: number;            // 0..1
  conscientiousness: number;  // 0..1
  extraversion: number;       // 0..1
  agreeableness: number;      // 0..1
  neuroticism: number;        // 0..1
}

export interface SpeechStyle {
  formality: number;           // 0=casual, 1=formal
  verbosity: number;           // 0=terse, 1=verbose
  playfulness: number;         // 0=serious, 1=playful
  empathy: number;             // 0=detached, 1=empathetic
}

// ---------- Appearance ----------
export interface AppearanceConfig {
  modelType: ModelType;
  modelPath: string;           // path to model file, folder, or sprite atlas
  scale: number;
  /** State → animation name mapping (Live2D motion names or VRM .vrma paths). */
  animations: Record<string, string>;

  // VRM idle animation (optional — falls back to procedural idle)
  /** Set to 'procedural' (default) or a path to a .vrma file. */
  idleAnimation?: string;
  /** Path to per-character animation directory (defaults to model folder). */
  animationPath?: string;
  /** Path to shared animation directory for common .vrma files. */
  sharedAnimationPath?: string;
}

export type ModelType = '2d-sprite' | '2d-spine' | '3d-gltf' | '3d-vrm' | '3d-glb' | 'live2d-cubism';

// ---------- Tool permission ----------
export interface ToolPermission {
  toolName: string;
  allowed: boolean;
  requiresConfirmation: boolean;  // user must approve before execution
}

// ============================================================
// Agent state machine
// ============================================================
export enum AgentState {
  Idle = 'idle',
  Listening = 'listening',
  Thinking = 'thinking',
  Planning = 'planning',
  Executing = 'executing',
  Speaking = 'speaking',
  WaitingUser = 'waiting_user',
  Success = 'success',
  Error = 'error',
  Interrupted = 'interrupted',
}

// ============================================================
// Emotion system
// ============================================================
export interface EmotionVector {
  joy: number;         // 0..1
  sadness: number;     // 0..1
  anger: number;       // 0..1
  fear: number;        // 0..1
  surprise: number;    // 0..1
  trust: number;       // 0..1
  anticipation: number;// 0..1
}

export interface EmotionState {
  current: EmotionVector;
  baseline: EmotionVector;     // personality-driven default
  decayRate: number;           // speed of return to baseline
  lastUpdated: number;         // timestamp
}

export const DEFAULT_EMOTION: EmotionVector = {
  joy: 0.6, sadness: 0.05, anger: 0.05, fear: 0.05, surprise: 0.1, trust: 0.6, anticipation: 0.15,
};

// ============================================================
// Task & plan structures
// ============================================================
export interface TaskPlan {
  id: string;
  originalInstruction: string;
  steps: TaskStep[];
  currentStepIndex: number;
  status: TaskStatus;
  createdAt: number;
  completedAt?: number;
}

export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled';

export interface TaskStep {
  id: string;
  description: string;
  toolName?: string;            // tool to invoke, if any
  toolParams?: Record<string, unknown>;
  dependencies: string[];       // step IDs that must complete first
  status: TaskStatus;
  result?: TaskResult;
  retries: number;
  maxRetries: number;
}

export interface TaskResult {
  success: boolean;
  output: unknown;
  error?: string;
  duration: number;             // ms
}

// ============================================================
// Tool definitions (OpenAI function-calling compatible)
// ============================================================
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
  handler: (params: Record<string, unknown>, context: ToolContext) => Promise<ToolResult>;
  category: ToolCategory;
  risk: 'low' | 'medium' | 'high';
}

export type ToolCategory = 'file' | 'web' | 'calendar' | 'system' | 'notification' | 'application' | 'smart_home';

export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required: string[];
}

export interface ToolParameterProperty {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: string[];
  default?: unknown;
}

export interface ToolResult {
  success: boolean;
  data: unknown;
  message: string;
  error?: string;
}

export interface ToolContext {
  petId: string;
  userId: string;
  sessionId: string;
}

// ============================================================
// Agent communication
// ============================================================
export interface AgentMessage {
  id: string;
  from: string;           // petId
  to: string | 'broadcast'; // petId or broadcast
  type: AgentMessageType;
  payload: unknown;
  timestamp: number;
  replyTo?: string;        // message id being replied to
}

export type AgentMessageType =
  | 'task_assign'
  | 'task_delegate'
  | 'report'
  | 'chat'
  | 'status_query'
  | 'status_response'
  | 'coordination'
  | 'conflict_resolution'
  | 'social_interaction';

// ============================================================
// Animation mapping
// ============================================================
export interface AnimationMapping {
  agentState: AgentState;
  animationName: string;
  priority: number;          // higher = overrides lower
  blendDuration: number;     // ms for transition
  loop: boolean;
  emotionModifiers: EmotionModifier[];
}

export interface EmotionModifier {
  emotion: keyof EmotionVector;
  targetAnimationProperty: 'speed' | 'amplitude' | 'intensity' | 'hue';
  factor: number;            // multiplier based on emotion intensity
}

// ============================================================
// Memory
// ============================================================
export interface MemoryEntry {
  id: string;
  type: 'conversation' | 'event' | 'fact' | 'preference' | 'reflection';
  content: string;
  embedding?: number[];       // vector embedding for RAG
  importance: number;         // 0..1, affects retention
  createdAt: number;
  lastAccessed: number;
  accessCount: number;
  tags: string[];
  source: string;             // petId or 'user' or 'system'
  ttl?: number;               // optional expiration timestamp
}

export interface SharedMemoryEntry extends MemoryEntry {
  visibility: 'private' | 'shared' | 'public';  // private=pet only, shared=all pets, public=user+all pets
}

// ============================================================
// Rendering
// ============================================================
export interface RendererConfig {
  type: ModelType;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  transparent: boolean;
  fps: number;
}

export interface AnimationFrame {
  name: string;
  duration: number;           // ms
  loop: boolean;
  sprites?: SpriteFrame[];    // for 2D sprite sheets
  boneAnimation?: BoneKeyframe[];  // for Spine/Live2D
  blendShape?: BlendShapeKeyframe[]; // for 3D facial
}

export interface SpriteFrame {
  textureIndex: number;
  duration: number;
}

export interface BoneKeyframe {
  bone: string;
  time: number;
  x: number; y: number;
  rotation: number;
  scaleX: number; scaleY: number;
}

export interface BlendShapeKeyframe {
  name: string;
  time: number;
  weight: number;
}

// ============================================================
// Conversation
// ============================================================
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  timestamp: number;
  petId?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

// ============================================================
// Pet instance runtime state
// ============================================================
export interface PetInstanceState {
  config: PetConfig;
  agentState: AgentState;
  emotion: EmotionState;
  activePlan: TaskPlan | null;
  conversation: ChatMessage[];
  position: WindowPosition;
  visible: boolean;
  focused: boolean;
  fps: number;
  createdAt: number;
  stats: PetStats;
}

export interface WindowPosition {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PetStats {
  tasksCompleted: number;
  tasksFailed: number;
  messagesSent: number;
  interactionsWithUser: number;
  interactionsWithPets: number;
  uptime: number;             // total active ms
}

// ============================================================
// Coordination protocol
// ============================================================
export enum CoordinationStrategy {
  Central = 'central',       // one master agent decomposes & assigns
  Democratic = 'democratic', // all agents bid on subtasks
}

export interface TaskBid {
  petId: string;
  stepId: string;
  confidence: number;        // 0..1, how well this pet can handle it
  reasoning: string;
}

// ============================================================
// AgentPet — Central Configuration
// All configurable settings with defaults and env var overrides.
// To override: set AGENTPET_<SECTION>_<KEY> environment variable.
// Example: AGENTPET_LLM_MODEL=deepseek-chat
// ============================================================

// ============================================================
// LLM Provider Configuration
// ============================================================
export interface LLMProviderConfig {
  /** Provider type */
  provider: 'deepseek' | 'openai' | 'anthropic' | 'ollama' | 'custom';
  /** Model name (e.g. deepseek-chat, gpt-4o-mini, claude-sonnet-4-6) */
  model: string;
  /** API base URL. Defaults to the provider's official endpoint */
  baseUrl: string;
  /** API key. Falls back to env: DEEPSEEK_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY */
  apiKey: string;
  /** Maximum completion tokens per request */
  maxTokens: number;
  /** Sampling temperature (0-2). Lower = more deterministic */
  temperature: number;
  /** Top-p nucleus sampling (0-1) */
  topP: number;
  /** Request timeout in milliseconds */
  timeoutMs: number;
  /** Maximum retries on failure */
  maxRetries: number;
  /** Custom HTTP headers (for proxies, org IDs, etc.) */
  headers: Record<string, string>;
}

export const DEFAULT_LLM_CONFIG: LLMProviderConfig = {
  provider: 'deepseek',
  model: 'deepseek-chat',
  baseUrl: '',
  apiKey: '',
  maxTokens: 2048,
  temperature: 0.7,
  topP: 1.0,
  timeoutMs: 30000,
  maxRetries: 2,
  headers: {},
};

// ============================================================
// Pet Appearance Configuration
// ============================================================
export interface AppearanceConfig {
  /** Default window width for new pets */
  defaultWidth: number;
  /** Default window height for new pets */
  defaultHeight: number;
  /** Window transparency enabled */
  transparent: boolean;
  /** Show window frame / title bar */
  frame: boolean;
  /** Always on top of other windows */
  alwaysOnTop: boolean;
  /** User-resizable windows */
  resizable: boolean;
  /** Focused pet render FPS */
  activeFps: number;
  /** Unfocused pet render FPS */
  idleFps: number;
  /** Hidden pet FPS (0 = pause render) */
  hiddenFps: number;
}

export const DEFAULT_APPEARANCE_CONFIG: AppearanceConfig = {
  defaultWidth: 220,
  defaultHeight: 280,
  transparent: true,
  frame: false,
  alwaysOnTop: true,
  resizable: false,
  activeFps: 30,
  idleFps: 10,
  hiddenFps: 0,
};

// ============================================================
// Pet Behavior Configuration
// ============================================================
export interface BehaviorConfig {
  /** Interval between idle actions (ms) */
  idleActionIntervalMs: number;
  /** Boredom threshold: idle time before bored actions (ms) */
  boredomThresholdMs: number;
  /** Proximity distance to trigger social interaction (px) */
  socialProximityPx: number;
  /** Chance of social interaction per proximity check (0-1) */
  socialInteractionChance: number;
  /** Emotion decay rate per second toward baseline */
  emotionDecayRate: number;
  /** Speech bubble default display duration (ms) */
  bubbleDurationMs: number;
}

export const DEFAULT_BEHAVIOR_CONFIG: BehaviorConfig = {
  idleActionIntervalMs: 8000,
  boredomThresholdMs: 60000,
  socialProximityPx: 300,
  socialInteractionChance: 0.02,
  emotionDecayRate: 0.02,
  bubbleDurationMs: 3000,
};

// ============================================================
// Agent System Configuration
// ============================================================
export interface AgentConfig {
  /** Maximum steps in a task plan before requiring reflection */
  maxStepsBeforeReflection: number;
  /** Maximum total retries across all steps */
  maxTotalRetries: number;
  /** Maximum steps per plan */
  maxStepsPerPlan: number;
  /** Conversation context window (message count) */
  maxConversationMessages: number;
  /** Approximate token limit for LLM context */
  maxContextTokens: number;
  /** Whether high-risk tool calls require user confirmation */
  confirmHighRiskTools: boolean;
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  maxStepsBeforeReflection: 10,
  maxTotalRetries: 5,
  maxStepsPerPlan: 7,
  maxConversationMessages: 100,
  maxContextTokens: 8000,
  confirmHighRiskTools: true,
};

// ============================================================
// Multi-Pet System Configuration
// ============================================================
export interface MultiPetConfig {
  /** Maximum number of simultaneous pets */
  maxPets: number;
  /** Maximum concurrent WebGL contexts */
  maxWebGLContexts: number;
  /** Auto-start pet(s) on app launch */
  autoSpawnCount: number;
}

export const DEFAULT_MULTI_PET_CONFIG: MultiPetConfig = {
  maxPets: 5,
  maxWebGLContexts: 3,
  autoSpawnCount: 1,
};

// ============================================================
// System / Platform Configuration
// ============================================================
export interface SystemConfig {
  /** Start minimized to tray */
  startMinimized: boolean;
  /** Launch on system startup */
  launchOnBoot: boolean;
  /** UI language */
  language: 'zh-CN' | 'en-US';
  /** Data directory for persistence */
  dataDir: string;
  /** Log level: debug | info | warn | error */
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export const DEFAULT_SYSTEM_CONFIG: SystemConfig = {
  startMinimized: false,
  launchOnBoot: false,
  language: 'zh-CN',
  dataDir: '',
  logLevel: 'info',
};

// ============================================================
// Master AppConfig — aggregates all sections
// ============================================================
export interface AppConfig {
  llm: LLMProviderConfig;
  appearance: AppearanceConfig;
  behavior: BehaviorConfig;
  agent: AgentConfig;
  multiPet: MultiPetConfig;
  system: SystemConfig;
  /** Schema version for migration support */
  version: string;
}

export const DEFAULT_APP_CONFIG: AppConfig = {
  llm: { ...DEFAULT_LLM_CONFIG },
  appearance: { ...DEFAULT_APPEARANCE_CONFIG },
  behavior: { ...DEFAULT_BEHAVIOR_CONFIG },
  agent: { ...DEFAULT_AGENT_CONFIG },
  multiPet: { ...DEFAULT_MULTI_PET_CONFIG },
  system: { ...DEFAULT_SYSTEM_CONFIG },
  version: '1.0.0',
};

// ============================================================
// Environment Variable Overrides
// AGENTPET_LLM_MODEL=deepseek-chat
// AGENTPET_LLM_PROVIDER=openai
// AGENTPET_LLM_API_KEY=sk-...
// AGENTPET_LLM_BASE_URL=https://...
// AGENTPET_LLM_MAX_TOKENS=4096
// AGENTPET_LLM_TEMPERATURE=0.5
// AGENTPET_SYSTEM_LANGUAGE=en-US
// AGENTPET_SYSTEM_LOG_LEVEL=debug
// AGENTPET_MULTI_PET_MAX_PETS=3
// ============================================================
export function applyEnvOverrides(config: AppConfig): AppConfig {
  const c = structuredClone(config);

  // LLM overrides
  if (process.env.AGENTPET_LLM_PROVIDER) {
    c.llm.provider = process.env.AGENTPET_LLM_PROVIDER as LLMProviderConfig['provider'];
  }
  if (process.env.AGENTPET_LLM_MODEL) c.llm.model = process.env.AGENTPET_LLM_MODEL;
  if (process.env.AGENTPET_LLM_BASE_URL) c.llm.baseUrl = process.env.AGENTPET_LLM_BASE_URL;
  if (process.env.AGENTPET_LLM_MAX_TOKENS) c.llm.maxTokens = Number(process.env.AGENTPET_LLM_MAX_TOKENS);
  if (process.env.AGENTPET_LLM_TEMPERATURE) c.llm.temperature = Number(process.env.AGENTPET_LLM_TEMPERATURE);
  if (process.env.AGENTPET_LLM_TIMEOUT_MS) c.llm.timeoutMs = Number(process.env.AGENTPET_LLM_TIMEOUT_MS);

  // API key: check provider-specific env vars
  if (!c.llm.apiKey) {
    switch (c.llm.provider) {
      case 'deepseek': c.llm.apiKey = process.env.DEEPSEEK_API_KEY || ''; break;
      case 'openai': c.llm.apiKey = process.env.OPENAI_API_KEY || ''; break;
      case 'anthropic': c.llm.apiKey = process.env.ANTHROPIC_API_KEY || ''; break;
    }
  }

  // System overrides
  if (process.env.AGENTPET_SYSTEM_LANGUAGE) {
    c.system.language = process.env.AGENTPET_SYSTEM_LANGUAGE as SystemConfig['language'];
  }
  if (process.env.AGENTPET_SYSTEM_LOG_LEVEL) {
    c.system.logLevel = process.env.AGENTPET_SYSTEM_LOG_LEVEL as SystemConfig['logLevel'];
  }
  if (process.env.AGENTPET_MULTI_PET_MAX_PETS) {
    c.multiPet.maxPets = Number(process.env.AGENTPET_MULTI_PET_MAX_PETS);
  }

  return c;
}

// ============================================================
// Runtime config (singleton — set once during app init)
// ============================================================
let _config: AppConfig = DEFAULT_APP_CONFIG;

export function initConfig(overrides?: Partial<AppConfig>): AppConfig {
  _config = applyEnvOverrides({
    ...DEFAULT_APP_CONFIG,
    ...overrides,
    llm: { ...DEFAULT_APP_CONFIG.llm, ...(overrides?.llm || {}) },
    appearance: { ...DEFAULT_APP_CONFIG.appearance, ...(overrides?.appearance || {}) },
    behavior: { ...DEFAULT_APP_CONFIG.behavior, ...(overrides?.behavior || {}) },
    agent: { ...DEFAULT_APP_CONFIG.agent, ...(overrides?.agent || {}) },
    multiPet: { ...DEFAULT_APP_CONFIG.multiPet, ...(overrides?.multiPet || {}) },
    system: { ...DEFAULT_APP_CONFIG.system, ...(overrides?.system || {}) },
  });
  return _config;
}

export function getConfig(): AppConfig {
  return _config;
}

export function updateConfig(patch: Partial<AppConfig>): AppConfig {
  _config = {
    ..._config,
    ...patch,
    llm: { ..._config.llm, ...(patch.llm || {}) },
    appearance: { ..._config.appearance, ...(patch.appearance || {}) },
    behavior: { ..._config.behavior, ...(patch.behavior || {}) },
    agent: { ..._config.agent, ...(patch.agent || {}) },
    multiPet: { ..._config.multiPet, ...(patch.multiPet || {}) },
    system: { ..._config.system, ...(patch.system || {}) },
  };
  return _config;
}

// ============================================================
// PetManager — centralized multi-instance lifecycle manager
// Creates, destroys, clones pet instances. Manages resource pools,
// inter-pet communication routing, and global coordination.
// ============================================================

import { v4 as uuidv4 } from 'uuid';
import {
  PetConfig, PetInstanceState, PetRole, PersonalityProfile,
  PersonalityTraits, SpeechStyle, AppearanceConfig, ModelType,
  AgentState, WindowPosition, PetStats, EmotionVector,
  CoordinationStrategy, AgentMessage,
} from './types';
import { AgentEngine, type AgentEventType } from './agent/agent-engine';
import { ToolScheduler } from './agent/tool-scheduler';
import { MultiAgentCoordinator, AgentInstance } from './agent/multi-agent-coordinator';
import { AgentBus } from './agent/agent-bus';
import { MemorySystem, SharedMemoryPool } from './memory/memory-system';
import { BehaviorDecisionEngine } from './behavior/behavior-decision';
import { EmotionEngine } from './behavior/emotion-engine';
import { AgentAnimationMapper } from './animation/agent-animation-mapper';
import { AnimationClock } from './animation/animation-clock';
import { RendererPool } from './rendering/renderer-pool';
import { ConversationManager } from './ai/conversation-manager';
import { LLMProvider, LLMConfig } from './ai/llm-provider';

export type PetInstance = {
  config: PetConfig;
  state: PetInstanceState;
  agent: AgentEngine;
  behavior: BehaviorDecisionEngine;
  emotion: EmotionEngine;
  memory: MemorySystem;
  conversation: ConversationManager;
  animationMapper: AgentAnimationMapper;
};

export type PetManagerConfig = {
  maxPets: number;
  defaultLLM: LLMConfig;
  systemPrompt: string;
};

export class PetManager {
  private pets: Map<string, PetInstance> = new Map();
  private bus: AgentBus;
  private coordinator: MultiAgentCoordinator;
  private toolScheduler: ToolScheduler;
  private sharedMemory: SharedMemoryPool;
  private animationClock: AnimationClock;
  private rendererPool: RendererPool;
  private config: PetManagerConfig;
  private eventListeners: Map<string, Array<(data: unknown) => void>> = new Map();

  constructor(config: PetManagerConfig) {
    this.config = config;
    this.bus = new AgentBus();
    this.toolScheduler = new ToolScheduler();
    this.coordinator = new MultiAgentCoordinator(this.bus);
    this.sharedMemory = new SharedMemoryPool();
    this.animationClock = new AnimationClock();
    this.rendererPool = new RendererPool();
  }

  // ---- pet lifecycle ----

  /**
   * Create a new pet instance.
   */
  createPet(overrides: Partial<PetConfig> = {}): PetInstance {
    if (this.pets.size >= this.config.maxPets) {
      throw new Error(`Maximum pet count (${this.config.maxPets}) reached.`);
    }

    const config = this.buildPetConfig(overrides);
    const petId = config.id;

    // Memory
    const memory = new MemorySystem(petId);

    // Conversation
    const conversation = new ConversationManager({
      maxMessages: 100,
      maxContextTokens: 8000,
      systemPrompt: this.config.systemPrompt,
      petName: config.name,
    }, memory);

    // Emotion
    const emotion = new EmotionEngine(config.personality.traits);

    // Behavior
    const behavior = new BehaviorDecisionEngine(config);

    // Animation mapper
    const animationMapper = new AgentAnimationMapper();

    // Agent engine
    const agent = new AgentEngine(config, this.toolScheduler, memory, this.config.defaultLLM);

    // Wire agent events → behavior + emotion
    agent.on((event: { type: AgentEventType; data: unknown }) => {
      switch (event.type) {
        case 'state_changed': {
          const { to } = event.data as { from: AgentState; to: AgentState };
          behavior.setState(to);
          break;
        }
        case 'step_completed':
          emotion.applyEvent({ type: 'task_success', intensity: 0.5, source: 'system' });
          break;
        case 'step_failed':
          emotion.applyEvent({ type: 'task_failure', intensity: 0.6, source: 'system' });
          break;
      }
    });

    // Initial state
    const state = this.buildInitialState(config);

    // Build instance
    const instance: PetInstance = {
      config,
      state,
      agent,
      behavior,
      emotion,
      memory,
      conversation,
      animationMapper,
    };

    this.pets.set(petId, instance);

    // Register with coordinator
    this.coordinator.register({
      petId,
      config,
      engine: agent,
      online: true,
      busy: false,
    });

    // Subscribe to bus
    this.bus.subscribe(petId, async (msg: AgentMessage) => {
      if (msg.type === 'social_interaction') {
        const payload = msg.payload as { interaction: string };
        behavior.triggerEmotion({ type: 'pet_greeting', intensity: 0.3, source: msg.from });
        // Queue social animation
        animationMapper.queueOneShot(`social_${payload.interaction}`, 60, 2000);
      }
      if (msg.type === 'task_assign') {
        // Task assigned by another pet; process it
        const payload = msg.payload as { step: any; originalInstruction: string };
        conversation.addSystemMessage(`Task assigned by ${msg.from}: ${payload.step.description}`);
        agent.processInstruction(payload.step.description, conversation.getMessages());
      }
    });

    // Start animation clock slot
    this.animationClock.register(petId, (deltaMs: number) => {
      this.updatePet(instance, deltaMs);
    }, 30);

    this.emit('pet_created', { petId, config });

    return instance;
  }

  /**
   * Destroy a pet instance and clean up all resources.
   */
  destroyPet(petId: string): void {
    const instance = this.pets.get(petId);
    if (!instance) return;

    // Persist state before destroying
    this.persistPetState(instance);

    // Unregister from all subsystems
    this.animationClock.unregister(petId);
    this.bus.unsubscribeAll(petId);
    this.coordinator.unregister(petId);
    this.rendererPool.unregister(petId);
    this.toolScheduler.removePetPermissions(petId);

    this.pets.delete(petId);
    this.emit('pet_destroyed', { petId });
  }

  /**
   * Clone an existing pet (same appearance + config, new identity).
   */
  clonePet(sourcePetId: string): PetInstance {
    const source = this.pets.get(sourcePetId);
    if (!source) throw new Error(`Pet "${sourcePetId}" not found.`);

    const newConfig: Partial<PetConfig> = {
      ...source.config,
      id: uuidv4(),
      name: `${source.config.name} (clone)`,
    };

    return this.createPet(newConfig);
  }

  // ---- pet update loop ----

  private updatePet(instance: PetInstance, deltaMs: number): void {
    // Update behavior engine
    instance.behavior.update(deltaMs);

    // Drain behavior actions → drive animations
    const actions = instance.behavior.drainActions();
    for (const action of actions) {
      if (action.type === 'play_animation') {
        instance.animationMapper.queueOneShot(action.name, action.priority, 2000);
      }
    }

    // Update state stats
    instance.state.stats.uptime += deltaMs;
  }

  // ---- instruction processing ----

  /**
   * Process a user instruction — routes to the right pet(s).
   * If the instruction requires multi-pet coordination, the coordinator
   * decomposes and distributes it.
   */
  async processInstruction(
    petId: string,
    instruction: string,
  ): Promise<string> {
    const instance = this.pets.get(petId);
    if (!instance) throw new Error(`Pet "${petId}" not found.`);

    // Check if this needs multi-agent coordination
    const needsCoordination = this.detectCoordinationNeed(instruction);

    if (needsCoordination) {
      const assignments = await this.coordinator.decomposeAndAssign(instruction, {
        userId: 'default',
        sessionId: 'default',
      });

      // Each assigned pet processes their subtask
      const results: string[] = [];
      for (const [assignedPetId, steps] of assignments) {
        const pet = this.pets.get(assignedPetId);
        if (pet) {
          for (const step of steps) {
            const plan = await pet.agent.processInstruction(
              step.description,
              pet.conversation.getMessages(),
            );
            results.push(`[${pet.config.name}] ${plan.status}: ${step.description}`);
          }
        }
      }

      // Update shared memory
      this.sharedMemory.add({
        type: 'event',
        content: `Multi-agent task: ${instruction}`,
        importance: 0.6,
        tags: ['coordination', 'task'],
        source: 'coordinator',
        visibility: 'shared',
      });

      return results.join('\n');
    }

    // Single-pet processing
    instance.behavior.onUserInteraction();
    instance.conversation.addUserMessage(instruction);

    const plan = await instance.agent.processInstruction(
      instruction,
      instance.conversation.getMessages(),
    );

    // Build response from completed steps
    const completedSteps = plan.steps.filter(s => s.status === 'completed');
    if (completedSteps.length > 0) {
      const lastResult = completedSteps[completedSteps.length - 1].result;
      const response = typeof lastResult?.output === 'string'
        ? lastResult.output
        : JSON.stringify(lastResult?.output);

      instance.conversation.addAssistantMessage(response);
      instance.state.stats.tasksCompleted++;
      return response;
    }

    if (plan.status === 'failed') {
      instance.state.stats.tasksFailed++;
      const failedStep = plan.steps.find(s => s.status === 'failed');
      return `Sorry, I couldn't complete that: ${failedStep?.result?.error || 'Unknown error'}`;
    }

    return 'Task processed.';
  }

  // ---- conversation mode (non-task) ----

  async converse(petId: string, message: string): Promise<string> {
    const instance = this.pets.get(petId);
    if (!instance) throw new Error(`Pet "${petId}" not found.`);

    instance.behavior.onUserInteraction();
    instance.conversation.addUserMessage(message);

    const response = await instance.agent.converse(instance.conversation.getMessages());
    instance.conversation.addAssistantMessage(response);
    instance.state.stats.messagesSent++;

    return response;
  }

  // ---- coordination detection ----

  private detectCoordinationNeed(instruction: string): boolean {
    const lower = instruction.toLowerCase();
    // Multi-task indicators
    const multiTaskPatterns = [
      /and.*also/, /then.*also/, /first.*then/,
      /both/, /two things/, /multiple/,
    ];
    const hasMultiTask = multiTaskPatterns.some(p => p.test(lower));

    // Requires different roles
    const needsSearch = lower.includes('search') || lower.includes('find') || lower.includes('look up');
    const needsReminder = lower.includes('remind') || lower.includes('schedule') || lower.includes('notify');

    return hasMultiTask || (needsSearch && needsReminder);
  }

  // ---- pet queries ----

  getPet(petId: string): PetInstance | undefined {
    return this.pets.get(petId);
  }

  /** Update the model path of an existing pet (called after runtime model switch) */
  updatePetModelPath(petId: string, modelPath: string): void {
    const pet = this.pets.get(petId);
    if (pet) {
      pet.config.appearance.modelPath = modelPath;
    }
  }

  getAllPets(): PetInstance[] {
    return Array.from(this.pets.values());
  }

  getPetsByRole(role: PetRole): PetInstance[] {
    return Array.from(this.pets.values()).filter(p => p.config.role === role);
  }

  getOnlinePets(): PetInstance[] {
    return Array.from(this.pets.values());
  }

  get petCount(): number {
    return this.pets.size;
  }

  // ---- pet state management ----

  setPetPosition(petId: string, position: WindowPosition): void {
    const instance = this.pets.get(petId);
    if (instance) instance.state.position = position;
  }

  focusPet(petId: string): void {
    const instance = this.pets.get(petId);
    if (!instance) return;
    instance.state.focused = true;
    this.animationClock.setFps(petId, 30);

    // Defocus others
    for (const [id, pet] of this.pets) {
      if (id !== petId) {
        pet.state.focused = false;
        this.animationClock.setFps(id, 10);
      }
    }
  }

  setPetVisibility(petId: string, visible: boolean): void {
    const instance = this.pets.get(petId);
    if (!instance) return;
    instance.state.visible = visible;

    if (!visible) {
      this.animationClock.setEnabled(petId, false);
      this.rendererPool.releaseContext(petId);
    } else {
      this.animationClock.setEnabled(petId, true);
      this.rendererPool.requestContext(petId, 0);
    }
  }

  // ---- proximity detection (for social interactions) ----

  checkProximityInteractions(): void {
    const pets = Array.from(this.pets.values());
    for (let i = 0; i < pets.length; i++) {
      for (let j = i + 1; j < pets.length; j++) {
        const a = pets[i];
        const b = pets[j];
        const dist = this.computeDistance(a.state.position, b.state.position);

        // Update nearby lists
        if (dist < 300) {
          if (a.behavior.shouldSocialInteract(b.behavior.state, dist)) {
            this.coordinator.triggerSocialInteraction(a.config.id, b.config.id, 'greeting');
          }
          if (b.behavior.shouldSocialInteract(a.behavior.state, dist)) {
            this.coordinator.triggerSocialInteraction(b.config.id, a.config.id, 'greeting');
          }
        }
      }
    }
  }

  private computeDistance(a: WindowPosition, b: WindowPosition): number {
    const cxA = a.x + a.width / 2;
    const cyA = a.y + a.height / 2;
    const cxB = b.x + b.width / 2;
    const cyB = b.y + b.height / 2;
    return Math.sqrt((cxB - cxA) ** 2 + (cyB - cyA) ** 2);
  }

  // ---- layout management ----

  /** Arrange pets in a horizontal row */
  arrangeRow(spacing: number = 20): void {
    let x = 100;
    const y = 100;
    for (const [, instance] of this.pets) {
      instance.state.position = { x, y, width: 200, height: 200 };
      x += 200 + spacing;
    }
  }

  /** Gather all pets around a center point (aggregate mode) */
  arrangeAggregate(centerX: number, centerY: number): void {
    const count = this.pets.size;
    if (count === 0) return;

    const radius = 150;
    let index = 0;
    for (const [, instance] of this.pets) {
      const angle = (2 * Math.PI * index) / count;
      instance.state.position = {
        x: centerX + Math.cos(angle) * radius,
        y: centerY + Math.sin(angle) * radius,
        width: 200,
        height: 200,
      };
      index++;
    }
  }

  /** Scatter pets randomly across the screen */
  arrangeScatter(screenWidth: number, screenHeight: number): void {
    for (const [, instance] of this.pets) {
      instance.state.position = {
        x: Math.random() * (screenWidth - 250) + 50,
        y: Math.random() * (screenHeight - 250) + 50,
        width: 200,
        height: 200,
      };
    }
  }

  // ---- coordination configuration ----

  setCoordinationStrategy(strategy: CoordinationStrategy): void {
    this.coordinator.setStrategy(strategy);
  }

  setMasterPet(petId: string): void {
    this.coordinator.setMaster(petId);
  }

  getCoordinator(): MultiAgentCoordinator {
    return this.coordinator;
  }

  getBus(): AgentBus {
    return this.bus;
  }

  getToolScheduler(): ToolScheduler {
    return this.toolScheduler;
  }

  getLLMConfig(): { provider: string; model: string; apiKey: string; baseUrl: string } {
    return {
      provider: this.config.defaultLLM.provider,
      model: this.config.defaultLLM.model,
      apiKey: this.config.defaultLLM.apiKey || '',
      baseUrl: this.config.defaultLLM.baseUrl || '',
    };
  }

  updateLLMConfig(cfg: { provider?: string; model?: string; apiKey?: string; baseUrl?: string }): void {
    if (cfg.provider) this.config.defaultLLM.provider = cfg.provider as any;
    if (cfg.model) this.config.defaultLLM.model = cfg.model;
    if (cfg.apiKey !== undefined) this.config.defaultLLM.apiKey = cfg.apiKey;
    if (cfg.baseUrl !== undefined) this.config.defaultLLM.baseUrl = cfg.baseUrl;

    // Update all existing pet agents with new LLM config
    for (const [petId, instance] of this.pets) {
      instance.agent.updateLLMConfig(this.config.defaultLLM);
    }
  }

  getSharedMemory(): SharedMemoryPool {
    return this.sharedMemory;
  }

  getAnimationClock(): AnimationClock {
    return this.animationClock;
  }

  getRendererPool(): RendererPool {
    return this.rendererPool;
  }

  // ---- event system ----

  on(event: string, listener: (data: unknown) => void): () => void {
    const list = this.eventListeners.get(event) ?? [];
    list.push(listener);
    this.eventListeners.set(event, list);
    return () => {
      const idx = list.indexOf(listener);
      if (idx !== -1) list.splice(idx, 1);
    };
  }

  private emit(event: string, data: unknown): void {
    const list = this.eventListeners.get(event);
    if (list) {
      for (const listener of list) {
        listener(data);
      }
    }
  }

  // ---- persistence ----

  persistPetState(instance: PetInstance): void {
    // Serialize critical state for later restoration
    const data = {
      config: instance.config,
      state: instance.state,
      memory: instance.memory.serialize(),
      conversation: instance.conversation.serialize(),
      agent: instance.agent.serialize(),
      behavior: instance.behavior.serialize(),
      emotion: instance.emotion.serialize(),
    };
    // Emit for main process to write to disk
    this.emit('persist_pet', { petId: instance.config.id, data });
  }

  persistAll(): void {
    for (const instance of this.pets.values()) {
      this.persistPetState(instance);
    }
  }

  restorePet(data: {
    config: PetConfig;
    state: PetInstanceState;
    memory: ReturnType<MemorySystem['serialize']>;
    conversation: ReturnType<ConversationManager['serialize']>;
    agent: ReturnType<AgentEngine['serialize']>;
    behavior: ReturnType<BehaviorDecisionEngine['serialize']>;
    emotion: ReturnType<EmotionEngine['serialize']>;
  }): PetInstance {
    const instance = this.createPet(data.config);
    instance.memory.deserialize(data.memory);
    instance.conversation.deserialize(data.conversation);
    instance.agent.deserialize(data.agent);
    instance.behavior.deserialize(data.behavior);
    instance.emotion.deserialize(data.emotion);
    instance.state = data.state;
    return instance;
  }

  // ---- cleanup ----

  shutdown(): void {
    this.persistAll();
    this.animationClock.stop();
    this.coordinator.shutdown();
    this.bus.clear();
    this.rendererPool.destroyAll();

    for (const petId of this.pets.keys()) {
      this.destroyPet(petId);
    }
    this.pets.clear();
  }

  // ---- internal helpers ----

  private buildPetConfig(overrides: Partial<PetConfig>): PetConfig {
    const defaults: PetConfig = {
      id: uuidv4(),
      name: `Pet_${this.pets.size + 1}`,
      role: 'companion',
      personality: this.defaultPersonality(),
      appearance: {
        modelType: '2d-sprite',
        modelPath: 'resources/pets/default',
        scale: 1.0,
        animations: {},
      },
      tools: [],
    };

    return { ...defaults, ...overrides, id: overrides.id ?? defaults.id };
  }

  private defaultPersonality(): PersonalityProfile {
    return {
      traits: {
        openness: 0.6,
        conscientiousness: 0.5,
        extraversion: 0.7,
        agreeableness: 0.8,
        neuroticism: 0.3,
      },
      speechStyle: {
        formality: 0.3,
        verbosity: 0.5,
        playfulness: 0.7,
        empathy: 0.8,
      },
      interests: ['chatting', 'helping', 'learning'],
      boundaries: [],
    };
  }

  private buildInitialState(config: PetConfig): PetInstanceState {
    return {
      config,
      agentState: AgentState.Idle,
      emotion: {
        current: { joy: 0.6, sadness: 0.05, anger: 0.05, fear: 0.05, surprise: 0.1, trust: 0.6, anticipation: 0.15 },
        baseline: { joy: 0.6, sadness: 0.05, anger: 0.05, fear: 0.05, surprise: 0.1, trust: 0.6, anticipation: 0.15 },
        decayRate: 0.02,
        lastUpdated: Date.now(),
      },
      activePlan: null,
      conversation: [],
      position: { x: 100, y: 100, width: 200, height: 200 },
      visible: true,
      focused: false,
      fps: 30,
      createdAt: Date.now(),
      stats: {
        tasksCompleted: 0,
        tasksFailed: 0,
        messagesSent: 0,
        interactionsWithUser: 0,
        interactionsWithPets: 0,
        uptime: 0,
      },
    };
  }
}

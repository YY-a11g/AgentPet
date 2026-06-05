// ============================================================
// PetManager — centralized multi-instance lifecycle manager
// Creates, destroys, clones pet instances. Manages resource pools,
// inter-pet communication routing, and global coordination.
// ============================================================

import { v4 as uuidv4 } from 'uuid';
import {
  PetConfig, PetInstanceState, PetRole,
  AgentState, WindowPosition,
  CoordinationStrategy, AgentMessage,
} from './types';
import { AgentEngine, type AgentEventType } from './agent/agent-engine';
import { ToolScheduler } from './agent/tool-scheduler';
import { MultiAgentCoordinator } from './agent/multi-agent-coordinator';
import { AgentBus } from './agent/agent-bus';
import { MemorySystem, SharedMemoryPool } from './memory/memory-system';
import { BehaviorDecisionEngine } from './behavior/behavior-decision';
import { EmotionEngine } from './behavior/emotion-engine';
import { AgentAnimationMapper } from './animation/agent-animation-mapper';
import { AnimationClock } from './animation/animation-clock';
import { RendererPool } from './rendering/renderer-pool';
import { ConversationManager } from './ai/conversation-manager';
import { LLMConfig } from './ai/llm-provider';
import { buildPetConfig, buildInitialState } from './pet-factory';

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
  private autoSaveTimer: ReturnType<typeof setInterval> | null = null;

  /** Callback invoked when behavior engine emits a show_bubble action. */
  public onShowBubble: ((petId: string, text: string, duration: number) => void) | null = null;

  /** Callback invoked when an agent's state changes. */
  public onStateChange: ((petId: string, agentState: string) => void) | null = null;

  constructor(config: PetManagerConfig) {
    this.config = config;
    this.bus = new AgentBus();
    this.toolScheduler = new ToolScheduler();
    this.coordinator = new MultiAgentCoordinator(this.bus);
    this.sharedMemory = new SharedMemoryPool();
    this.animationClock = new AnimationClock();
    this.rendererPool = new RendererPool();

    // Auto-save every 30 seconds to prevent data loss
    this.autoSaveTimer = setInterval(() => {
      if (this.pets.size > 0) this.persistAll();
    }, 30000);
  }

  // ---- pet lifecycle ----

  /**
   * Create a new pet instance.
   */
  createPet(overrides: Partial<PetConfig> = {}): PetInstance {
    if (this.pets.size >= this.config.maxPets) {
      throw new Error(`Maximum pet count (${this.config.maxPets}) reached.`);
    }

    const config = buildPetConfig(overrides, this.pets.size + 1);
    const petId = config.id;

    // Memory
    const memory = new MemorySystem();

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
          if (this.onStateChange) this.onStateChange(config.id, to);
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
    const state = buildInitialState(config);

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

    // Drain behavior actions → drive animations & bubbles
    const actions = instance.behavior.drainActions();
    for (const action of actions) {
      if (action.type === 'play_animation') {
        instance.animationMapper.queueOneShot(action.name, action.priority, 2000);
      } else if (action.type === 'show_bubble') {
        if (this.onShowBubble) {
          this.onShowBubble(instance.config.id, action.text, action.duration);
        }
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
    this.persistPetState(instance);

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
      // Auto-detect model type: handles .vrm files, .model3.json files, and
      // directories containing .vrm files (per-character folder layout).
      const lowerPath = modelPath.toLowerCase();
      if (lowerPath.endsWith('.vrm')) {
        pet.config.appearance.modelType = '3d-vrm' as any;
      } else if (lowerPath.endsWith('.glb')) {
        pet.config.appearance.modelType = '3d-glb' as any;
      } else if (lowerPath.endsWith('.model3.json')) {
        pet.config.appearance.modelType = 'live2d-cubism' as any;
      } else {
        // Could be a directory — scan for .vrm files inside
        try {
          const fs = require('fs');
          const stat = fs.statSync(modelPath);
          if (stat.isDirectory()) {
            const entries: string[] = fs.readdirSync(modelPath);
            if (entries.some((f: string) => f.toLowerCase().endsWith('.vrm'))) {
              pet.config.appearance.modelType = '3d-vrm' as any;
            } else if (entries.some((f: string) => f.toLowerCase().endsWith('.glb'))) {
              pet.config.appearance.modelType = '3d-glb' as any;
            }
          }
        } catch (_) { /* not a directory, keep existing modelType */ }
      }
      this.persistPetState(pet);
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
    for (const [, instance] of this.pets) {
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
      agentState: instance.agent.serialize(),
      behaviorState: instance.behavior.serialize(),
      emotionState: instance.emotion.serialize(),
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
    memory: any;
    conversation: any;
    agentState: any;
    behaviorState: any;
    emotionState: any;
  }): PetInstance {
    const instance = this.createPet(data.config);
    instance.memory.deserialize(data.memory);
    instance.conversation.deserialize(data.conversation);
    instance.agent.deserialize(data.agentState);
    instance.behavior.deserialize(data.behaviorState);
    instance.emotion.deserialize(data.emotionState);
    instance.state = data.state;
    return instance;
  }

  // ---- cleanup ----

  shutdown(): void {
    if (this.autoSaveTimer) clearInterval(this.autoSaveTimer);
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
}

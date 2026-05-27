// ============================================================
// Multi-Agent Coordinator — task decomposition & role-based assignment
// ============================================================

import {
  PetConfig, TaskPlan, TaskStep, CoordinationStrategy,
  TaskBid, AgentMessage,
} from '../types';
import { AgentBus } from './agent-bus';
import { AgentEngine } from './agent-engine';
import { ToolScheduler } from './tool-scheduler';

export type AgentInstance = {
  petId: string;
  config: PetConfig;
  engine: AgentEngine;
  online: boolean;
  busy: boolean;
};

export class MultiAgentCoordinator {
  private agents: Map<string, AgentInstance> = new Map();
  private bus: AgentBus;
  private strategy: CoordinationStrategy = CoordinationStrategy.Democratic;
  private masterPetId: string | null = null;

  constructor(bus: AgentBus) {
    this.bus = bus;
    this.setupBusListeners();
  }

  // ---- agent registry ----

  register(instance: AgentInstance): void {
    this.agents.set(instance.petId, instance);

    // Listen for state changes
    instance.engine.on(event => {
      if (event.type === 'plan_created') {
        this.bus.send({
          from: instance.petId,
          to: 'broadcast',
          type: 'report',
          payload: { action: 'plan_created', planId: (event.data as TaskPlan).id },
        });
      }
    });
  }

  unregister(petId: string): void {
    this.agents.delete(petId);
    if (this.masterPetId === petId) {
      this.masterPetId = null;
      this.electNewMaster();
    }
  }

  setOnline(petId: string, online: boolean): void {
    const agent = this.agents.get(petId);
    if (agent) agent.online = online;
  }

  // ---- coordination strategy ----

  setStrategy(strategy: CoordinationStrategy): void {
    this.strategy = strategy;
  }

  setMaster(petId: string): void {
    const agent = this.agents.get(petId);
    if (agent && agent.config.role === 'butler') {
      this.masterPetId = petId;
      this.strategy = CoordinationStrategy.Central;
    }
  }

  private electNewMaster(): void {
    // Prefer butler role, then highest conscientiousness
    let best: AgentInstance | null = null;
    for (const agent of this.agents.values()) {
      if (!agent.online) continue;
      if (agent.config.role === 'butler') {
        best = agent;
        break;
      }
      if (!best || agent.config.personality.traits.conscientiousness >
        best.config.personality.traits.conscientiousness) {
        best = agent;
      }
    }
    if (best) {
      this.masterPetId = best.petId;
    }
  }

  // ---- task decomposition & delegation ----

  /**
   * Decompose a complex instruction and assign subtasks.
   * Central mode: master pet's engine plans, then assigns.
   * Democratic mode: all pets receive the instruction and bid on subtasks.
   */
  async decomposeAndAssign(
    instruction: string,
    context: { userId: string; sessionId: string },
  ): Promise<Map<string, TaskStep[]>> {
    if (this.strategy === CoordinationStrategy.Central && this.masterPetId) {
      return this.centralDecompose(instruction, context);
    }
    return this.democraticDecompose(instruction, context);
  }

  private async centralDecompose(
    instruction: string,
    context: { userId: string; sessionId: string },
  ): Promise<Map<string, TaskStep[]>> {
    const master = this.agents.get(this.masterPetId!);
    if (!master || !master.online) {
      // Fall back to democratic
      return this.democraticDecompose(instruction, context);
    }

    // Let master plan the full task
    const plan = await master.engine.processInstruction(instruction, []);
    const assignments = new Map<string, TaskStep[]>();

    // Assign each step to the best-suited available agent
    for (const step of plan.steps) {
      if (!step.toolName) {
        // Non-tool steps go to master
        const steps = assignments.get(master.petId) ?? [];
        steps.push(step);
        assignments.set(master.petId, steps);
        continue;
      }

      // Find agent best suited for this tool
      const bestAgent = this.findBestAgentForStep(step);
      if (bestAgent) {
        const steps = assignments.get(bestAgent.petId) ?? [];
        steps.push(step);
        assignments.set(bestAgent.petId, steps);

        // Notify via bus
        await this.bus.assignTask(master.petId, bestAgent.petId, {
          step,
          originalInstruction: instruction,
        });
      } else {
        // No suitable agent; master handles it
        const steps = assignments.get(master.petId) ?? [];
        steps.push(step);
        assignments.set(master.petId, steps);
      }
    }

    return assignments;
  }

  private async democraticDecompose(
    instruction: string,
    context: { userId: string; sessionId: string },
  ): Promise<Map<string, TaskStep[]>> {
    // Broadcast the instruction; all agents bid
    const onlineAgents = Array.from(this.agents.values()).filter(a => a.online && !a.busy);
    const assignments = new Map<string, TaskStep[]>();

    // For democratic mode, each agent proposes what they can do
    const bids: TaskBid[] = [];

    for (const agent of onlineAgents) {
      // Simplification: each agent self-evaluates based on role + tools
      const roleMatch = this.evaluateRoleMatch(agent.config, instruction);
      if (roleMatch > 0.3) {
        bids.push({
          petId: agent.petId,
          stepId: 'root',
          confidence: roleMatch,
          reasoning: `As ${agent.config.role}, I can help with this`,
        });
      }
    }

    // Sort bids by confidence
    bids.sort((a, b) => b.confidence - a.confidence);

    // Top bidder gets the task; if close, split
    if (bids.length === 0) {
      // Default: first available agent
      const first = onlineAgents[0];
      if (first) {
        assignments.set(first.petId, [{
          id: `step_${Date.now()}`,
          description: instruction,
          toolName: undefined,
          dependencies: [],
          status: 'pending',
          retries: 0,
          maxRetries: 3,
        }]);
      }
    } else if (bids.length >= 2 && bids[0].confidence - bids[1].confidence < 0.15) {
      // Split: primary gets the main task, secondary assists
      const primary = bids[0];
      const secondary = bids[1];
      assignments.set(primary.petId, [{
        id: `step_${Date.now()}_main`,
        description: instruction,
        toolName: undefined,
        dependencies: [],
        status: 'pending',
        retries: 0,
        maxRetries: 3,
      }]);
      // Notify secondary to assist
      await this.bus.send({
        from: 'coordinator',
        to: secondary.petId,
        type: 'coordination',
        payload: { action: 'assist', primary: primary.petId, instruction },
      });
    } else {
      const winner = bids[0];
      assignments.set(winner.petId, [{
        id: `step_${Date.now()}`,
        description: instruction,
        toolName: undefined,
        dependencies: [],
        status: 'pending',
        retries: 0,
        maxRetries: 3,
      }]);
    }

    return assignments;
  }

  // ---- agent selection helpers ----

  private findBestAgentForStep(step: TaskStep): AgentInstance | null {
    if (!step.toolName) return null;

    let best: AgentInstance | null = null;
    let bestScore = -1;

    for (const agent of this.agents.values()) {
      if (!agent.online || agent.busy) continue;

      // Score based on role-tool match + availability
      let score = 0;
      const role = agent.config.role;

      if (step.toolName.includes('web') || step.toolName.includes('search')) {
        score += role === 'researcher' ? 3 : role === 'assistant' ? 1 : 0;
      }
      if (step.toolName.includes('calendar') || step.toolName.includes('notification') || step.toolName.includes('remind')) {
        score += role === 'butler' ? 3 : role === 'assistant' ? 2 : 0;
      }
      if (step.toolName.includes('file') || step.toolName.includes('system')) {
        score += role === 'assistant' ? 2 : role === 'butler' ? 1 : 0;
      }

      // Personality bonus: conscientious agents are more reliable
      score += agent.config.personality.traits.conscientiousness * 2;

      if (score > bestScore) {
        bestScore = score;
        best = agent;
      }
    }

    return best;
  }

  private evaluateRoleMatch(config: PetConfig, instruction: string): number {
    const lower = instruction.toLowerCase();
    let score = 0.3; // base

    if (config.role === 'researcher' && (lower.includes('search') || lower.includes('find') || lower.includes('look up'))) {
      score += 0.5;
    }
    if (config.role === 'butler' && (lower.includes('remind') || lower.includes('schedule') || lower.includes('notify'))) {
      score += 0.5;
    }
    if (config.role === 'cheerleader' && (lower.includes('encourage') || lower.includes('cheer'))) {
      score += 0.5;
    }
    if (config.role === 'companion' && (lower.includes('chat') || lower.includes('talk'))) {
      score += 0.4;
    }

    return Math.min(1, score);
  }

  // ---- inter-agent communication listeners ----

  private setupBusListeners(): void {
    this.bus.subscribeBroadcast(async (msg: AgentMessage) => {
      if (msg.type === 'status_query') {
        const agent = this.agents.get(msg.from);
        if (agent) {
          await this.bus.send({
            from: msg.from,
            to: msg.from,
            type: 'status_response',
            payload: {
              state: agent.engine.currentState,
              busy: agent.busy,
              online: agent.online,
            },
            replyTo: msg.id,
          });
        }
      }
    });
  }

  // ---- query ----

  getOnlineAgents(): AgentInstance[] {
    return Array.from(this.agents.values()).filter(a => a.online);
  }

  getBusyAgents(): AgentInstance[] {
    return Array.from(this.agents.values()).filter(a => a.busy);
  }

  getAgentByRole(role: string): AgentInstance | undefined {
    return Array.from(this.agents.values()).find(a => a.config.role === role && a.online);
  }

  // ---- coordination for social interactions (proximity-based) ----

  async triggerSocialInteraction(petA: string, petB: string, type: string): Promise<void> {
    await this.bus.socialInteraction(petA, petB, type);
  }

  // ---- cleanup ----

  shutdown(): void {
    this.agents.clear();
  }
}

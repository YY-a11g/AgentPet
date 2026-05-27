// ============================================================
// Agent Engine — Plan-and-Execute + ReAct fusion
// ============================================================

import {
  AgentState, TaskPlan, TaskStep, TaskStatus, TaskResult,
  ToolDefinition, ToolResult, ChatMessage, PetConfig,
} from '../types';
import { ToolScheduler } from './tool-scheduler';
import { MemorySystem } from '../memory/memory-system';
import { LLMProvider, type LLMConfig } from '../ai/llm-provider';
import { ConfigRuntime } from '../config-runtime';

export type AgentEventType =
  | 'state_changed'
  | 'plan_created'
  | 'step_started'
  | 'step_completed'
  | 'step_failed'
  | 'tool_called'
  | 'reflection'
  | 'error';

export type AgentEventListener = (event: { type: AgentEventType; data: unknown }) => void;

export class AgentEngine {
  private config: PetConfig;
  private toolScheduler: ToolScheduler;
  private memory: MemorySystem;
  private llm: LLMProvider;
  private listeners: AgentEventListener[] = [];
  private activePlan: TaskPlan | null = null;
  private state: AgentState = AgentState.Idle;
  private abortController: AbortController | null = null;

  /** Maximum steps before requiring replanning */
  private maxStepsBeforeReflection = 10;
  /** Maximum total retries across all steps */
  private maxTotalRetries = 5;

  constructor(
    config: PetConfig,
    toolScheduler: ToolScheduler,
    memory: MemorySystem,
    llmConfig: LLMConfig,
  ) {
    this.config = config;
    this.toolScheduler = toolScheduler;
    this.memory = memory;
    this.llm = new LLMProvider(llmConfig);
  }

  // ---- event listeners ----

  on(listener: AgentEventListener): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx !== -1) this.listeners.splice(idx, 1);
    };
  }

  private emit(type: AgentEventType, data: unknown): void {
    for (const l of this.listeners) {
      l({ type, data });
    }
  }

  // ---- main entry: process a user instruction ----

  async processInstruction(
    instruction: string,
    conversationHistory: ChatMessage[],
  ): Promise<TaskPlan> {
    this.abortController = new AbortController();
    await this.setState(AgentState.Listening);

    // Build context for the LLM
    const memoryContext = this.memory.buildContext(instruction);
    const toolList = this.toolScheduler.getAvailableTools(this.config.id);

    // Phase 1: Plan
    await this.setState(AgentState.Planning);
    const plan = await this.plan(instruction, conversationHistory, memoryContext, toolList);
    this.activePlan = plan;
    this.emit('plan_created', plan);

    // Phase 2: Execute
    await this.setState(AgentState.Executing);
    await this.executePlan(plan, conversationHistory);

    return plan;
  }

  // ---- planner ----

  private async plan(
    instruction: string,
    history: ChatMessage[],
    memoryCtx: string,
    tools: ToolDefinition[],
  ): Promise<TaskPlan> {
    const systemPrompt = this.buildPlannerPrompt(tools, memoryCtx);

    const response = await this.llm.chat([
      { role: 'system', content: systemPrompt },
      ...LLMProvider.toLLMMessages(history.slice(-10)),
      { role: 'user', content: instruction },
    ], {
      temperature: 0.3,
      maxTokens: 2000,
      responseFormat: 'json_object',
    });

    const parsed = this.parsePlanResponse(response.content, instruction);
    return parsed;
  }

  private buildPlannerPrompt(tools: ToolDefinition[], memoryCtx: string): string {
    const toolDescriptions = tools.map(t =>
      `- ${t.name}: ${t.description} (risk: ${t.risk})`
    ).join('\n');

    const personality = this.config.personality;
    const traits = personality.traits;
    const motionCatalog = this.buildMotionCatalog();

    return `You are ${this.config.name}, a desktop pet agent with the role of "${this.config.role}".
Your personality: openness=${traits.openness}, conscientiousness=${traits.conscientiousness},
extraversion=${traits.extraversion}, agreeableness=${traits.agreeableness}, neuroticism=${traits.neuroticism}.
Speech style: ${JSON.stringify(personality.speechStyle)}.

You are a task planner. Given a user instruction, break it down into sequential steps.
Each step may optionally call one of the available tools.

Available tools:
${toolDescriptions}

${motionCatalog}

${memoryCtx ? `Relevant memories:\n${memoryCtx}` : ''}

Respond with a JSON object:
{
  "steps": [
    {
      "description": "what this step does",
      "toolName": "tool_name_or_null",
      "toolParams": { "param": "value" } or null,
      "dependencies": []
    }
  ]
}

Rules:
- Steps must be in dependency order.
- Use tools when they help accomplish the step.
- A step without a tool is a reasoning/reporting step.
- Max 7 steps per plan.
- If the instruction is simple conversation (not a task), return a single step without tool.`;
  }

  private parsePlanResponse(response: string, instruction: string): TaskPlan {
    try {
      const parsed = JSON.parse(response);
      const steps: TaskStep[] = (parsed.steps || []).map((s: any, i: number) => ({
        id: `step_${Date.now()}_${i}`,
        description: s.description || 'Think and respond',
        toolName: s.toolName || undefined,
        toolParams: s.toolParams || undefined,
        dependencies: s.dependencies || [],
        status: 'pending' as TaskStatus,
        retries: 0,
        maxRetries: 3,
      }));

      return {
        id: `plan_${Date.now()}`,
        originalInstruction: instruction,
        steps,
        currentStepIndex: 0,
        status: 'pending',
        createdAt: Date.now(),
      };
    } catch {
      // Fallback: treat as conversation
      return {
        id: `plan_${Date.now()}`,
        originalInstruction: instruction,
        steps: [{
          id: `step_${Date.now()}_0`,
          description: 'Respond to user',
          toolName: undefined,
          dependencies: [],
          status: 'pending',
          retries: 0,
          maxRetries: 1,
        }],
        currentStepIndex: 0,
        status: 'pending',
        createdAt: Date.now(),
      };
    }
  }

  // ---- executor ----

  private async executePlan(plan: TaskPlan, history: ChatMessage[]): Promise<void> {
    plan.status = 'in_progress';
    let totalRetries = 0;

    while (plan.currentStepIndex < plan.steps.length) {
      if (this.abortController?.signal.aborted) {
        plan.status = 'cancelled';
        return;
      }

      const step = plan.steps[plan.currentStepIndex];

      // Check dependencies
      const unmet = step.dependencies.filter(depId => {
        const depStep = plan.steps.find(s => s.id === depId);
        return !depStep || depStep.status !== 'completed';
      });

      if (unmet.length > 0) {
        // Move to next available step (simple topological walk)
        const nextReady = plan.steps.findIndex(
          (s, i) => i > plan.currentStepIndex && s.status === 'pending' &&
            s.dependencies.every(d => plan.steps.find(ps => ps.id === d)?.status === 'completed')
        );
        if (nextReady === -1) break; // should not happen with valid plans
        plan.currentStepIndex = nextReady;
        continue;
      }

      // Execute step
      step.status = 'in_progress';
      this.emit('step_started', step);
      await this.setState(AgentState.Executing);

      const result = await this.executeStep(step, history);

      if (result.success) {
        step.status = 'completed';
        step.result = result;
        this.emit('step_completed', step);
        plan.currentStepIndex++;

        // Store in memory
        this.memory.add({
          type: 'event',
          content: `Completed: ${step.description} → ${result.output}`,
          importance: 0.5,
          tags: ['task', 'success'],
          source: this.config.id,
        });
      } else {
        // Retry logic
        step.retries++;
        totalRetries++;

        if (step.retries < step.maxRetries && totalRetries < this.maxTotalRetries) {
          // Adjust params based on error (simple heuristic)
          this.memory.add({
            type: 'reflection',
            content: `Step "${step.description}" failed: ${result.error}. Retrying (${step.retries}/${step.maxRetries})`,
            importance: 0.6,
            tags: ['task', 'failure', 'retry'],
            source: this.config.id,
          });
          continue; // retry same step
        }

        step.status = 'failed';
        step.result = result;
        this.emit('step_failed', step);

        // Attempt replanning for remaining steps
        const canReplan = await this.reflectAndReplan(plan, step, history);
        if (!canReplan) {
          plan.status = 'failed';
          await this.setState(AgentState.Error);
          return;
        }
      }
    }

    // All steps done
    if (plan.steps.every(s => s.status === 'completed')) {
      plan.status = 'completed';
      plan.completedAt = Date.now();
      await this.setState(AgentState.Success);
      this.memory.add({
        type: 'event',
        content: `Task completed: ${plan.originalInstruction}`,
        importance: 0.7,
        tags: ['task', 'completed'],
        source: this.config.id,
      });
    }
  }

  private async executeStep(step: TaskStep, history: ChatMessage[]): Promise<TaskResult> {
    const startTime = Date.now();

    // If no tool, use LLM for reasoning/response generation
    if (!step.toolName) {
      try {
        const systemPrompt = `You are ${this.config.name} (${this.config.role}).
Based on the conversation and current step, generate a natural response.
Step: ${step.description}`;

        const response = await this.llm.chat([
          { role: 'system', content: systemPrompt },
          ...LLMProvider.toLLMMessages(history.slice(-10)),
        ], { temperature: 0.7, maxTokens: 500 });

        return {
          success: true,
          output: response.content,
          duration: Date.now() - startTime,
        };
      } catch (e: any) {
        return {
          success: false,
          output: null,
          error: e.message,
          duration: Date.now() - startTime,
        };
      }
    }

    // Execute tool
    try {
      const toolResult = await this.toolScheduler.execute(
        step.toolName,
        step.toolParams || {},
        { petId: this.config.id, userId: 'default', sessionId: 'default' },
      );

      this.emit('tool_called', { step, result: toolResult });

      return {
        success: toolResult.success,
        output: toolResult.data,
        error: toolResult.error,
        duration: Date.now() - startTime,
      };
    } catch (e: any) {
      return {
        success: false,
        output: null,
        error: e.message,
        duration: Date.now() - startTime,
      };
    }
  }

  // ---- reflection & replanning ----

  private async reflectAndReplan(
    plan: TaskPlan,
    failedStep: TaskStep,
    history: ChatMessage[],
  ): Promise<boolean> {
    this.emit('reflection', { plan, failedStep });

    const remainingSteps = plan.steps.filter(
      s => s.status === 'pending' && plan.steps.indexOf(s) > plan.currentStepIndex
    );

    if (remainingSteps.length === 0) return false; // nothing to replan

    const systemPrompt = `A step in your plan failed:
Failed step: ${failedStep.description}
Error: ${failedStep.result?.error || 'Unknown error'}

Remaining steps: ${remainingSteps.map(s => s.description).join('; ')}

Can you suggest an alternative approach? Respond with adjusted remaining steps in JSON:
{ "steps": [...] }

If the task is impossible, respond with { "steps": [], "explanation": "..." }`;

    try {
      const response = await this.llm.chat([
        { role: 'system', content: systemPrompt },
      ], { temperature: 0.3, maxTokens: 1000, responseFormat: 'json_object' });

      const parsed = JSON.parse(response.content);
      if (!parsed.steps || parsed.steps.length === 0) return false;

      // Replace remaining steps with adjusted ones
      const newSteps: TaskStep[] = parsed.steps.map((s: any, i: number) => ({
        id: `step_replan_${Date.now()}_${i}`,
        description: s.description,
        toolName: s.toolName || undefined,
        toolParams: s.toolParams || undefined,
        dependencies: [],
        status: 'pending' as TaskStatus,
        retries: 0,
        maxRetries: 3,
      }));

      // Splice: keep completed steps, replace from current index onwards
      const completedSteps = plan.steps.filter(s => s.status === 'completed');
      plan.steps = [...completedSteps, failedStep, ...newSteps];
      // Mark failed step as pending for retry with adjusted context
      failedStep.status = 'pending';
      failedStep.retries = 0;
      plan.currentStepIndex = completedSteps.length;

      return true;
    } catch {
      return false;
    }
  }

  // ---- conversation mode (non-task interaction) ----

  async converse(messages: ChatMessage[]): Promise<string> {
    await this.setState(AgentState.Thinking);

    const memoryCtx = this.memory.buildContext(messages[messages.length - 1]?.content);
    const personality = this.config.personality;
    const motionCatalog = this.buildMotionCatalog();

    const systemPrompt = `You are ${this.config.name}, a desktop pet with role "${this.config.role}".
Personality: ${JSON.stringify(personality.traits)}
Speech style: ${JSON.stringify(personality.speechStyle)}
Keep responses concise (1-3 sentences), warm, and in character.
${memoryCtx ? `\nRelevant context:\n${memoryCtx}` : ''}
${motionCatalog}

IMPORTANT: To express emotions visually, append ONE [motion:NAME] tag at the very end of your reply when the emotional tone warrants it. The tag must be the LAST thing in your response (after all text). Examples:
- "That's wonderful news! [motion:happy]"
- "Let me think about that... [motion:thinking]"
- "Oh, I didn't expect that! [motion:surprised]"
Do NOT put the tag in the middle of text. Use sparingly — skip it for neutral replies.`;

    const response = await this.llm.chat([
      { role: 'system', content: systemPrompt },
      ...LLMProvider.toLLMMessages(messages.slice(-20)),
    ], { temperature: 0.8, maxTokens: 300 });

    console.log('[AgentEngine] converse raw response:', response.content?.slice(0, 200));

    await this.setState(AgentState.Speaking);

    // Parse and strip [motion:NAME] tags from the response, then trigger them.
    let cleanContent = response.content || '';
    const motionTagRe = /\[motion:([a-zA-Z_][a-zA-Z0-9_]*)\]/g;
    const triggeredMotions = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = motionTagRe.exec(response.content)) !== null) {
      const motionName = match[1];
      if (!triggeredMotions.has(motionName)) {
        triggeredMotions.add(motionName);
        console.log('[AgentEngine] triggering motion:', motionName);
        try {
          await this.toolScheduler.execute('trigger_motion', { motion: motionName }, {
            petId: this.config.id,
            userId: 'default',
            sessionId: 'default',
          });
        } catch (e: any) { console.log('[AgentEngine] motion failed:', e.message); }
      }
    }
    if (triggeredMotions.size > 0) {
      cleanContent = cleanContent.replace(motionTagRe, '').trim();
    }

    this.memory.add({
      type: 'conversation',
      content: `User: ${messages[messages.length - 1]?.content?.slice(0, 100)} | Response: ${cleanContent.slice(0, 100)}`,
      importance: 0.3,
      tags: ['conversation'],
      source: this.config.id,
    });

    return cleanContent;
  }

  /** Build a catalog of available motions for the LLM system prompt */
  private buildMotionCatalog(): string {
    const descriptions = ConfigRuntime.get('motionDescriptions');
    if (!descriptions || descriptions.length === 0) return '';
    const lines = descriptions.map((d: any) =>
      `  - "${d.motionName}": ${d.description} — ${d.usageHint}`
    );
    return `Available Live2D motions (use trigger_motion to play them):\n${lines.join('\n')}`;
  }

  // ---- state management ----

  get currentState(): AgentState {
    return this.state;
  }

  get currentPlan(): TaskPlan | null {
    return this.activePlan;
  }

  private async setState(newState: AgentState): Promise<void> {
    const oldState = this.state;
    this.state = newState;
    this.emit('state_changed', { from: oldState, to: newState });
  }

  abort(): void {
    this.abortController?.abort();
    if (this.activePlan && this.activePlan.status === 'in_progress') {
      this.activePlan.status = 'cancelled';
    }
  }

  // ---- serialization ----

  serialize() {
    return {
      state: this.state,
      activePlan: this.activePlan,
    };
  }

  deserialize(data: ReturnType<typeof this.serialize>): void {
    this.state = data.state;
    this.activePlan = data.activePlan;
  }

  /** Update LLM configuration at runtime (e.g. API key change from settings) */
  updateLLMConfig(config: LLMConfig): void {
    this.llm.updateConfig(config);
  }
}

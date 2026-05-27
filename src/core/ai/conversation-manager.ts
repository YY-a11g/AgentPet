// ============================================================
// Conversation Manager — manages chat history with context window
// ============================================================

import { ChatMessage, ToolCall } from '../types';
import { MemorySystem } from '../memory/memory-system';

export type ConversationConfig = {
  maxMessages: number;        // max messages to keep in active window
  maxContextTokens: number;   // approximate token limit for context
  systemPrompt: string;
  petName: string;
};

export class ConversationManager {
  private messages: ChatMessage[] = [];
  private config: ConversationConfig;
  private memory: MemorySystem;

  constructor(config: ConversationConfig, memory: MemorySystem) {
    this.config = config;
    this.memory = memory;
  }

  // ---- message management ----

  add(message: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
    const full: ChatMessage = {
      ...message,
      id: generateMessageId(),
      timestamp: Date.now(),
    };
    this.messages.push(full);
    this.trimWindow();
    return full;
  }

  addUserMessage(content: string): ChatMessage {
    return this.add({ role: 'user', content });
  }

  addAssistantMessage(content: string, toolCalls?: ToolCall[]): ChatMessage {
    return this.add({ role: 'assistant', content, toolCalls });
  }

  addToolResult(toolCallId: string, result: string): ChatMessage {
    return this.add({ role: 'tool', content: result, toolCallId });
  }

  addSystemMessage(content: string): ChatMessage {
    return this.add({ role: 'system', content });
  }

  // ---- context window management ----

  private trimWindow(): void {
    // Keep messages within limit
    while (this.messages.length > this.config.maxMessages) {
      const removed = this.messages.shift();
      // Persist important removed messages to memory
      if (removed && (removed.role === 'user' || removed.role === 'assistant')) {
        const importance = removed.role === 'user' ? 0.4 : 0.3;
        this.memory.add({
          type: 'conversation',
          content: `[${removed.role}] ${removed.content.slice(0, 200)}`,
          importance,
          tags: ['conversation', 'archived'],
          source: 'system',
        });
      }
    }

    // Rough token estimation (4 chars ≈ 1 token)
    let totalChars = this.config.systemPrompt.length;
    for (const msg of this.messages) {
      totalChars += msg.content.length;
    }

    while (totalChars / 4 > this.config.maxContextTokens && this.messages.length > 4) {
      const removed = this.messages.shift();
      if (removed) totalChars -= removed.content.length;
    }
  }

  // ---- query ----

  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  getRecent(limit: number): ChatMessage[] {
    return this.messages.slice(-limit);
  }

  getLastUserMessage(): ChatMessage | undefined {
    return [...this.messages].reverse().find(m => m.role === 'user');
  }

  getConversationSummary(): string {
    return this.messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => `[${m.role}] ${m.content.slice(0, 150)}`)
      .join('\n');
  }

  // ---- context for LLM ----

  buildLLMContext(additionalContext?: string): ChatMessage[] {
    const ctx: ChatMessage[] = [];

    // System prompt with injected context
    let systemPrompt = this.config.systemPrompt;
    if (additionalContext) {
      systemPrompt += `\n\nContext:\n${additionalContext}`;
    }

    // Add relevant memories
    const memoryCtx = this.memory.buildContext();
    if (memoryCtx) {
      systemPrompt += `\n\nRelevant memories:\n${memoryCtx}`;
    }

    ctx.push({ id: 'system', role: 'system', content: systemPrompt, timestamp: Date.now() });
    ctx.push(...this.messages);

    return ctx;
  }

  // ---- continuous conversation across pets ----

  /** Merge messages from another conversation (for pet handoff) */
  mergeFrom(other: ConversationManager, limit: number = 10): void {
    const recent = other.getRecent(limit);
    for (const msg of recent) {
      if (!this.messages.some(m => m.id === msg.id)) {
        this.messages.push(msg);
      }
    }
    this.trimWindow();
  }

  // ---- serialization ----

  serialize(): ChatMessage[] {
    return structuredClone(this.messages);
  }

  deserialize(data: ChatMessage[]): void {
    this.messages = structuredClone(data);
  }

  clear(): void {
    this.messages = [];
  }

  get messageCount(): number {
    return this.messages.length;
  }
}

let msgIdCounter = 0;
function generateMessageId(): string {
  return `chat_${Date.now()}_${++msgIdCounter}`;
}

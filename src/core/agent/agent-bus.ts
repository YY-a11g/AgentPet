// ============================================================
// Agent Communication Bus — inter-pet messaging & event routing
// ============================================================

import { AgentMessage, AgentMessageType } from '../types';

export type MessageHandler = (message: AgentMessage) => void | Promise<void>;

export class AgentBus {
  private handlers: Map<string, MessageHandler[]> = new Map();  // petId → handlers
  private broadcastHandlers: MessageHandler[] = [];
  private messageLog: AgentMessage[] = [];
  private maxLogSize: number;

  constructor(maxLogSize: number = 1000) {
    this.maxLogSize = maxLogSize;
  }

  // ---- subscription ----

  subscribe(petId: string, handler: MessageHandler): () => void {
    const list = this.handlers.get(petId) ?? [];
    list.push(handler);
    this.handlers.set(petId, list);

    // Return unsubscribe function
    return () => {
      const idx = list.indexOf(handler);
      if (idx !== -1) list.splice(idx, 1);
    };
  }

  subscribeBroadcast(handler: MessageHandler): () => void {
    this.broadcastHandlers.push(handler);
    return () => {
      const idx = this.broadcastHandlers.indexOf(handler);
      if (idx !== -1) this.broadcastHandlers.splice(idx, 1);
    };
  }

  // ---- send ----

  async send(message: Omit<AgentMessage, 'id' | 'timestamp'>): Promise<AgentMessage> {
    const full: AgentMessage = {
      ...message,
      id: generateMessageId(),
      timestamp: Date.now(),
    };

    // Log
    this.messageLog.push(full);
    if (this.messageLog.length > this.maxLogSize) {
      this.messageLog = this.messageLog.slice(-this.maxLogSize);
    }

    // Route
    if (full.to === 'broadcast') {
      const promises: Promise<void>[] = [];
      for (const handler of this.broadcastHandlers) {
        promises.push(Promise.resolve(handler(full)));
      }
      // Also deliver to all subscribed pets
      for (const [, petHandlers] of this.handlers) {
        for (const handler of petHandlers) {
          promises.push(Promise.resolve(handler(full)));
        }
      }
      await Promise.all(promises);
    } else {
      const petHandlers = this.handlers.get(full.to);
      if (petHandlers) {
        await Promise.all(petHandlers.map(h => Promise.resolve(h(full))));
      }
    }

    return full;
  }

  /** Convenience: send a task assignment */
  async assignTask(fromPetId: string, toPetId: string, task: unknown): Promise<AgentMessage> {
    return this.send({
      from: fromPetId,
      to: toPetId,
      type: 'task_assign',
      payload: task,
    });
  }

  /** Convenience: send a report back */
  async sendReport(fromPetId: string, toPetId: string, report: unknown): Promise<AgentMessage> {
    return this.send({
      from: fromPetId,
      to: toPetId,
      type: 'report',
      payload: report,
    });
  }

  /** Convenience: query another pet's status */
  async queryStatus(fromPetId: string, toPetId: string): Promise<AgentMessage> {
    return this.send({
      from: fromPetId,
      to: toPetId,
      type: 'status_query',
      payload: {},
    });
  }

  /** Convenience: send social interaction trigger */
  async socialInteraction(fromPetId: string, toPetId: string, interaction: string): Promise<AgentMessage> {
    return this.send({
      from: fromPetId,
      to: toPetId,
      type: 'social_interaction',
      payload: { interaction },
    });
  }

  // ---- query history ----

  getHistory(petId?: string, type?: AgentMessageType, limit: number = 50): AgentMessage[] {
    let results = [...this.messageLog];
    if (petId) {
      results = results.filter(m => m.from === petId || m.to === petId);
    }
    if (type) {
      results = results.filter(m => m.type === type);
    }
    return results.slice(-limit);
  }

  /** Get conversation between two pets */
  getConversation(petA: string, petB: string, limit: number = 50): AgentMessage[] {
    return this.messageLog
      .filter(m =>
        (m.from === petA && m.to === petB) ||
        (m.from === petB && m.to === petA)
      )
      .slice(-limit);
  }

  // ---- cleanup ----

  unsubscribeAll(petId: string): void {
    this.handlers.delete(petId);
  }

  clear(): void {
    this.messageLog = [];
    this.handlers.clear();
    this.broadcastHandlers = [];
  }
}

let msgCounter = 0;
function generateMessageId(): string {
  return `msg_${Date.now()}_${++msgCounter}`;
}

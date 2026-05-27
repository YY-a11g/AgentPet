// ============================================================
// Tool Scheduler — unified tool registry with execution sandboxing
// ============================================================

import { ToolDefinition, ToolResult, ToolContext, ToolPermission } from '../types';

export class ToolScheduler {
  private tools: Map<string, ToolDefinition> = new Map();
  private petPermissions: Map<string, ToolPermission[]> = new Map();
  private executionLog: Array<{
    petId: string; toolName: string; params: Record<string, unknown>;
    result: ToolResult; timestamp: number;
  }> = [];

  // ---- tool registration ----

  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered`);
    }
    this.tools.set(tool.name, tool);
  }

  registerAll(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  // ---- permission management ----

  setPetPermissions(petId: string, permissions: ToolPermission[]): void {
    this.petPermissions.set(petId, permissions);
  }

  getAvailableTools(petId: string): ToolDefinition[] {
    const permissions = this.petPermissions.get(petId);
    if (!permissions) return []; // no permissions = no tools

    const allowed = new Set(
      permissions.filter(p => p.allowed).map(p => p.toolName)
    );

    return Array.from(this.tools.values()).filter(t => allowed.has(t.name));
  }

  /** Check if a pet has permission for a tool */
  canExecute(petId: string, toolName: string): boolean {
    const permissions = this.petPermissions.get(petId);
    if (!permissions) return false;
    const perm = permissions.find(p => p.toolName === toolName);
    return perm?.allowed === true;
  }

  /** Whether a tool requires user confirmation for this pet */
  requiresConfirmation(petId: string, toolName: string): boolean {
    const permissions = this.petPermissions.get(petId);
    if (!permissions) return true;
    const perm = permissions.find(p => p.toolName === toolName);
    return perm?.requiresConfirmation === true;
  }

  // ---- execution ----

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult> {
    const tool = this.tools.get(toolName);
    if (!tool) {
      return { success: false, data: null, message: '失败', error: `Unknown tool: ${toolName}` };
    }

    // Permission check
    if (!this.canExecute(context.petId, toolName)) {
      return {
        success: false,
        data: null,
        message: '权限不足',
        error: `Pet ${context.petId} is not authorized to use ${toolName}`,
      };
    }

    // High-risk tools log a warning (confirmation handled at UI layer)
    if (tool.risk === 'high') {
      console.warn(`[ToolScheduler] High-risk tool "${toolName}" invoked by ${context.petId}`);
    }

    try {
      const result = await tool.handler(params, context);
      this.executionLog.push({
        petId: context.petId,
        toolName,
        params,
        result,
        timestamp: Date.now(),
      });
      return result;
    } catch (error: any) {
      const errorResult: ToolResult = {
        success: false,
        data: null,
        message: '执行出错',
        error: error.message,
      };
      this.executionLog.push({
        petId: context.petId, toolName, params,
        result: errorResult, timestamp: Date.now(),
      });
      return errorResult;
    }
  }

  // ---- function-calling schema generation (OpenAI compatible) ----

  generateFunctionSchemas(petId: string): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: object };
  }> {
    const tools = this.getAvailableTools(petId);
    return tools.map(t => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  // ---- query ----

  getTool(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  getAllTools(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  getExecutionLog(petId?: string, limit: number = 50) {
    let log = [...this.executionLog];
    if (petId) log = log.filter(e => e.petId === petId);
    return log.slice(-limit);
  }

  // ---- cleanup ----

  removePetPermissions(petId: string): void {
    this.petPermissions.delete(petId);
  }

  clearLog(): void {
    this.executionLog = [];
  }
}

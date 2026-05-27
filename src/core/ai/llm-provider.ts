// ============================================================
// LLM Provider — abstraction over LLM APIs (OpenAI, Anthropic, local)
// ============================================================

import { ChatMessage } from '../types';

export type LLMConfig = {
  provider: 'openai' | 'anthropic' | 'deepseek' | 'ollama' | 'custom';
  apiKey?: string;
  baseUrl?: string;
  model: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  timeoutMs?: number;
  maxRetries?: number;
  headers?: Record<string, string>;
};

export type LLMMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolCalls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
};

export type LLMResponse = {
  content: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
};

export type CompletionOptions = {
  temperature?: number;
  maxTokens?: number;
  tools?: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: object };
  }>;
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
  responseFormat?: 'text' | 'json_object';
  stop?: string[];
};

export class LLMProvider {
  private config: LLMConfig;

  constructor(config: LLMConfig) {
    this.config = {
      temperature: 0.7,
      maxTokens: 2048,
      topP: 1.0,
      timeoutMs: 30000,
      maxRetries: 2,
      headers: {},
      ...config,
    };
  }

  async chat(messages: LLMMessage[], options?: CompletionOptions): Promise<LLMResponse> {
    // Validate API key
    if (!this.config.apiKey || this.config.apiKey === 'undefined') {
      throw new Error(
        `LLM API key not configured. ` +
        `Set DEEPSEEK_API_KEY environment variable or configure in Settings.`
      );
    }

    const mergedOptions: CompletionOptions = {
      temperature: this.config.temperature,
      maxTokens: this.config.maxTokens,
      ...options,
    };

    switch (this.config.provider) {
      case 'openai':
        return this.callOpenAI(messages, mergedOptions);
      case 'deepseek':
        return this.callDeepSeek(messages, mergedOptions);
      case 'anthropic':
        return this.callAnthropic(messages, mergedOptions);
      case 'ollama':
        return this.callOllama(messages, mergedOptions);
      case 'custom':
        return this.callCustom(messages, mergedOptions);
      default:
        throw new Error(`Unknown LLM provider: ${this.config.provider}`);
    }
  }

  private buildUrl(providerDefault: string): string {
    let base = this.config.baseUrl || providerDefault;
    // Normalize: strip trailing slash, ensure /v1 for OpenAI-compatible APIs
    base = base.replace(/\/+$/, '');
    if (!base.endsWith('/v1') && base !== providerDefault) {
      base += '/v1';
    }
    return `${base}/chat/completions`;
  }

  private async callOpenAI(messages: LLMMessage[], options: CompletionOptions): Promise<LLMResponse> {
    return this.callOpenAICompatible(
      this.buildUrl('https://api.openai.com/v1'), 'OpenAI', messages, options);
  }

  private async callDeepSeek(messages: LLMMessage[], options: CompletionOptions): Promise<LLMResponse> {
    return this.callOpenAICompatible(
      this.buildUrl('https://api.deepseek.com/v1'), 'DeepSeek', messages, options);
  }

  private async callOpenAICompatible(url: string, label: string, messages: LLMMessage[], options: CompletionOptions): Promise<LLMResponse> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      temperature: options.temperature,
      max_tokens: options.maxTokens,
    };

    if (options.tools?.length) {
      body.tools = options.tools;
      body.tool_choice = options.toolChoice || 'auto';
    }

    if (options.responseFormat === 'json_object') {
      body.response_format = { type: 'json_object' };
    }

    const apiKey = this.config.apiKey || '';
    const maskedKey = apiKey.length > 8
      ? apiKey.slice(0, 5) + '***' + apiKey.slice(-4)
      : '(empty or too short)';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      ...(this.config.headers || {}),
    };

    console.log(`[LLM] Calling ${label} API | model=${this.config.model} | key=${maskedKey}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs || 30000);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`${label} API error (${response.status}): ${err}`);
    }

    const data = await response.json() as any;
    const choice = data.choices?.[0];

    return {
      content: choice?.message?.content || '',
      toolCalls: choice?.message?.tool_calls?.map((tc: any) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: JSON.parse(tc.function.arguments),
      })),
      usage: data.usage ? {
        promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens,
        totalTokens: data.usage.total_tokens,
      } : undefined,
    };
  }

  private async callAnthropic(messages: LLMMessage[], options: CompletionOptions): Promise<LLMResponse> {
    const url = `${this.config.baseUrl || 'https://api.anthropic.com/v1'}/messages`;

    // Convert to Anthropic format
    const systemMsg = messages.find(m => m.role === 'system');
    const conversationMsgs = messages.filter(m => m.role !== 'system');

    const body: Record<string, unknown> = {
      model: this.config.model,
      max_tokens: options.maxTokens,
      temperature: options.temperature,
      messages: conversationMsgs.map(m => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      })),
    };

    if (systemMsg) {
      body.system = systemMsg.content;
    }

    if (options.tools?.length) {
      body.tools = options.tools;
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.config.apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${err}`);
    }

    const data = await response.json() as any;
    const content = data.content?.[0];

    return {
      content: content?.type === 'text' ? content.text : '',
      toolCalls: data.content
        ?.filter((c: any) => c.type === 'tool_use')
        .map((c: any) => ({
          id: c.id,
          name: c.name,
          arguments: c.input,
        })),
      usage: data.usage ? {
        promptTokens: data.usage.input_tokens,
        completionTokens: data.usage.output_tokens,
        totalTokens: data.usage.input_tokens + data.usage.output_tokens,
      } : undefined,
    };
  }

  private async callOllama(messages: LLMMessage[], options: CompletionOptions): Promise<LLMResponse> {
    const url = `${this.config.baseUrl || 'http://localhost:11434'}/api/chat`;

    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      stream: false,
      options: {
        temperature: options.temperature,
        num_predict: options.maxTokens,
      },
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Ollama API error (${response.status}): ${err}`);
    }

    const data = await response.json() as any;
    return {
      content: data.message?.content || '',
      usage: {
        promptTokens: data.prompt_eval_count || 0,
        completionTokens: data.eval_count || 0,
        totalTokens: (data.prompt_eval_count || 0) + (data.eval_count || 0),
      },
    };
  }

  private async callCustom(messages: LLMMessage[], options: CompletionOptions): Promise<LLMResponse> {
    if (!this.config.baseUrl) {
      throw new Error('Custom LLM provider requires a baseUrl');
    }

    const response = await fetch(this.config.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.config.apiKey ? { 'Authorization': `Bearer ${this.config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        temperature: options.temperature,
        max_tokens: options.maxTokens,
        tools: options.tools,
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Custom API error (${response.status}): ${err}`);
    }

    const data = await response.json() as any;
    return {
      content: data.content || data.message?.content || data.choices?.[0]?.message?.content || '',
      usage: data.usage,
    };
  }

  /** Non-streaming convenience */
  async complete(prompt: string, options?: CompletionOptions): Promise<string> {
    const response = await this.chat([{ role: 'user', content: prompt }], options);
    return response.content;
  }

  // ---- configuration ----

  updateConfig(patch: Partial<LLMConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  getConfig(): Readonly<LLMConfig> {
    return this.config;
  }

  /** Convert internal ChatMessage format to LLMMessage for API calls */
  static toLLMMessages(messages: ChatMessage[]): LLMMessage[] {
    return messages.map(m => ({
      role: m.role as LLMMessage['role'],
      content: m.content,
      toolCallId: m.toolCallId,
      toolCalls: m.toolCalls?.map(tc => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
      })),
    }));
  }
}

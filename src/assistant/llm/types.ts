import type { LlmThinkingLevel } from '../config/env';

export type LlmRole = 'user' | 'assistant' | 'tool';

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * Opaque signature emitted by thinking-capable Gemini models alongside function calls.
   * Must be echoed back verbatim in subsequent multi-turn requests.
   */
  thoughtSignature?: string;
}

export interface LlmChatMessage {
  role: LlmRole;
  content?: string;
  toolCalls?: LlmToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parametersJsonSchema: Record<string, unknown>;
}

export interface LlmChatOptions {
  systemInstruction?: string;
  maxOutputTokens: number;
  temperature: number;
  thinkingLevel?: LlmThinkingLevel;
  maxTotalInputChars?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type LlmErrorCode = 'INTERNAL' | 'RATE_LIMITED' | 'LLM_UNAVAILABLE' | 'CONTENT_BLOCKED';

export type LlmStreamEvent =
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_call';
      id: string;
      name: string;
      args: Record<string, unknown>;
      thoughtSignature?: string;
    }
  | { type: 'usage'; inputTokens: number; outputTokens: number; thinkingTokens: number }
  | { type: 'done'; finishReason: string }
  | {
      type: 'error';
      code: LlmErrorCode;
      message: string;
      retryable: boolean;
      retryAfter?: number;
      httpStatus?: number;
    };

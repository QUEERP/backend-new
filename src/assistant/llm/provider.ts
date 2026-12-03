import type { LlmChatMessage, LlmChatOptions, LlmStreamEvent, ToolDefinition } from './types';

export interface LlmProvider {
  readonly providerName: string;
  chat(
    messages: LlmChatMessage[],
    tools: ToolDefinition[],
    options: LlmChatOptions,
  ): AsyncIterable<LlmStreamEvent>;
}

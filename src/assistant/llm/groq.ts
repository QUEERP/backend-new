import crypto from 'node:crypto';
import type { Logger } from 'pino';
import type { LlmProvider } from './provider';
import {
  calculateTotalInputChars,
  computeRetryDelayMs,
  DEFAULT_MAX_TOTAL_INPUT_CHARS,
  defaultSleep,
  isAbortError,
  mapHttpStatusToError,
  MAX_MALFORMED_CHUNKS,
  MAX_RETRIES_BEFORE_FIRST_EVENT,
  readSseDataPayloads,
} from './shared';
import type { LlmChatMessage, LlmChatOptions, LlmStreamEvent, ToolDefinition } from './types';

export const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

export interface GroqProviderOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  defaultTimeoutMs?: number;
  maxTotalInputChars?: number;
  logger?: Logger;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomImpl?: () => number;
}

interface GroqDeltaToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface GroqUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
}

interface GroqStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      tool_calls?: GroqDeltaToolCall[];
    };
    finish_reason?: string | null;
  }>;
  usage?: GroqUsage | null;
  x_groq?: {
    usage?: GroqUsage | null;
  };
}

interface PendingToolCall {
  id: string;
  name: string;
  argumentsText: string;
}

function mapMessagesToOpenAiMessages(
  messages: LlmChatMessage[],
  systemInstruction?: string,
): Array<Record<string, unknown>> {
  const mapped: Array<Record<string, unknown>> = [];

  if (systemInstruction && systemInstruction.trim()) {
    mapped.push({ role: 'system', content: systemInstruction });
  }

  for (const msg of messages) {
    if (msg.role === 'user') {
      mapped.push({ role: 'user', content: msg.content ?? '' });
      continue;
    }

    if (msg.role === 'assistant') {
      const assistantMsg: Record<string, unknown> = {
        role: 'assistant',
        content: msg.content ?? null,
      };
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        assistantMsg.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
          },
        }));
      }
      mapped.push(assistantMsg);
      continue;
    }

    if (msg.role === 'tool') {
      mapped.push({
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        ...(msg.toolName ? { name: msg.toolName } : {}),
        content: msg.content ?? '',
      });
    }
  }

  return mapped;
}

function parseToolArgumentsObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return { value: parsed };
}

/**
 * Groq OpenAI-compatible Chat Completions SSE adapter (`POST /openai/v1/chat/completions`).
 * Key stays strictly in the `Authorization: Bearer ...` header and never appears in URLs, logs, or errors.
 */
export class GroqLlmProvider implements LlmProvider {
  public readonly providerName = 'groq';
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxTotalInputChars: number;
  private readonly logger?: Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomImpl: () => number;

  constructor(options: GroqProviderOptions) {
    if (!options.apiKey || !options.apiKey.trim()) {
      throw new Error('GROQ_API_KEY is required');
    }
    if (!options.model || !options.model.trim()) {
      throw new Error('LLM_MODEL is required');
    }
    this.apiKey = options.apiKey.trim();
    this.model = options.model.trim();
    this.baseUrl = (options.baseUrl ?? DEFAULT_GROQ_BASE_URL).replace(/\/$/, '');
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.maxTotalInputChars = options.maxTotalInputChars ?? DEFAULT_MAX_TOTAL_INPUT_CHARS;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.randomImpl = options.randomImpl ?? Math.random;
  }

  async *chat(
    messages: LlmChatMessage[],
    tools: ToolDefinition[],
    options: LlmChatOptions,
  ): AsyncIterable<LlmStreamEvent> {
    if (options.signal?.aborted) {
      return;
    }

    const maxChars = options.maxTotalInputChars ?? this.maxTotalInputChars;
    const totalInputChars = calculateTotalInputChars(messages, tools, options.systemInstruction);
    if (totalInputChars > maxChars) {
      yield {
        type: 'error',
        code: 'INTERNAL',
        message: 'Conversation input exceeds maximum allowed size.',
        retryable: false,
      };
      return;
    }

    const body: Record<string, unknown> = {
      model: this.model,
      messages: mapMessagesToOpenAiMessages(messages, options.systemInstruction),
      max_tokens: options.maxOutputTokens,
      temperature: options.temperature,
      stream: true,
      stream_options: { include_usage: true },
    };

    if (tools.length > 0) {
      body.tools = tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parametersJsonSchema,
        },
      }));
    }

    const endpoint = `${this.baseUrl}/chat/completions`;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const startedAt = Date.now();

    let emittedAnyEvent = false;
    let emittedVisibleText = false;
    let emittedToolCall = false;
    let lastInputTokens = 0;
    let lastOutputTokens = 0;
    let lastThinkingTokens = 0;
    let finishReason = 'stop';

    for (let attempt = 0; attempt <= MAX_RETRIES_BEFORE_FIRST_EVENT; attempt += 1) {
      if (options.signal?.aborted) {
        return;
      }

      const attemptController = new AbortController();
      let timedOut = false;

      const onExternalAbort = () => attemptController.abort();
      options.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, timeoutMs);

      try {
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: attemptController.signal,
        });

        if (!res.ok) {
          const errorBodyText = res.status === 400 ? await res.text().catch(() => '') : '';
          const mapped = mapHttpStatusToError(
            res.status,
            res.headers.get('retry-after'),
            errorBodyText,
          );
          this.logger?.warn(
            {
              provider: this.providerName,
              model: this.model,
              status: res.status,
              attempt,
              latencyMs: Date.now() - startedAt,
            },
            'Groq HTTP error response',
          );

          if (mapped.retryable && attempt < MAX_RETRIES_BEFORE_FIRST_EVENT && !emittedAnyEvent) {
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', onExternalAbort);
            const delayMs = computeRetryDelayMs(attempt, this.randomImpl, mapped.retryAfter);
            await this.sleepImpl(delayMs, options.signal);
            continue;
          }

          yield { type: 'error', ...mapped };
          return;
        }

        if (!res.body) {
          yield {
            type: 'error',
            code: 'LLM_UNAVAILABLE',
            message: 'AI provider returned an empty stream.',
            retryable: false,
          };
          return;
        }

        let malformedCount = 0;
        let sawUsage = false;
        const pendingToolCalls = new Map<number, PendingToolCall>();

        const flushToolCalls = function* (): Generator<LlmStreamEvent, boolean, unknown> {
          if (pendingToolCalls.size === 0) return true;
          const ordered = [...pendingToolCalls.entries()].sort((a, b) => a[0] - b[0]);
          pendingToolCalls.clear();
          for (const [, tc] of ordered) {
            if (!tc.name) continue;
            let args: Record<string, unknown>;
            try {
              args = parseToolArgumentsObject(tc.argumentsText);
            } catch {
              yield {
                type: 'error',
                code: 'LLM_UNAVAILABLE',
                message: 'AI provider returned malformed tool call arguments.',
                retryable: false,
              };
              return false;
            }
            emittedAnyEvent = true;
            emittedToolCall = true;
            yield {
              type: 'tool_call',
              id: tc.id || crypto.randomUUID(),
              name: tc.name,
              args,
            };
          }
          return true;
        };

        for await (const payload of readSseDataPayloads(res.body)) {
          let chunk: GroqStreamChunk | null = null;
          try {
            chunk = JSON.parse(payload) as GroqStreamChunk;
            malformedCount = 0;
          } catch {
            malformedCount += 1;
            if (malformedCount > MAX_MALFORMED_CHUNKS) {
              yield {
                type: 'error',
                code: 'LLM_UNAVAILABLE',
                message: 'AI provider returned malformed stream data.',
                retryable: false,
              };
              return;
            }
          }

          if (!chunk) {
            continue;
          }

          const usage = chunk.usage ?? chunk.x_groq?.usage;
          if (usage) {
            sawUsage = true;
            if (typeof usage.prompt_tokens === 'number') {
              lastInputTokens = usage.prompt_tokens;
            }
            if (typeof usage.completion_tokens === 'number') {
              lastOutputTokens = usage.completion_tokens;
            }
            if (typeof usage.completion_tokens_details?.reasoning_tokens === 'number') {
              lastThinkingTokens = usage.completion_tokens_details.reasoning_tokens;
            }
          }

          const choice = chunk.choices?.[0];
          if (!choice) {
            continue;
          }

          const delta = choice.delta;
          if (delta?.tool_calls) {
            for (const tcDelta of delta.tool_calls) {
              const idx = typeof tcDelta.index === 'number' ? tcDelta.index : 0;
              const existing = pendingToolCalls.get(idx) ?? {
                id: '',
                name: '',
                argumentsText: '',
              };
              if (tcDelta.id) {
                existing.id = tcDelta.id;
              }
              if (tcDelta.function?.name) {
                existing.name += tcDelta.function.name;
              }
              if (typeof tcDelta.function?.arguments === 'string') {
                existing.argumentsText += tcDelta.function.arguments;
              }
              pendingToolCalls.set(idx, existing);
            }
          }

          if (typeof delta?.content === 'string' && delta.content.length > 0) {
            emittedAnyEvent = true;
            emittedVisibleText = true;
            yield {
              type: 'text_delta',
              text: delta.content,
            };
          }

          if (choice.finish_reason) {
            finishReason = choice.finish_reason;
            if (choice.finish_reason === 'content_filter') {
              yield {
                type: 'error',
                code: 'CONTENT_BLOCKED',
                message: "I can't help with that request",
                retryable: false,
              };
              return;
            }
            const flushedOk = yield* flushToolCalls();
            if (!flushedOk) {
              return;
            }
          }
        }

        const flushedOk = yield* flushToolCalls();
        if (!flushedOk) {
          return;
        }

        if (sawUsage) {
          emittedAnyEvent = true;
          yield {
            type: 'usage',
            inputTokens: lastInputTokens,
            outputTokens: lastOutputTokens,
            thinkingTokens: lastThinkingTokens,
          };
        }

        if (
          (finishReason === 'length' || finishReason === 'MAX_TOKENS') &&
          !emittedVisibleText &&
          !emittedToolCall
        ) {
          this.logger?.warn(
            {
              provider: this.providerName,
              model: this.model,
              status: 200,
              latencyMs: Date.now() - startedAt,
              inputTokens: lastInputTokens,
              outputTokens: lastOutputTokens,
              thinkingTokens: lastThinkingTokens,
              finishReason,
            },
            'Groq stream exhausted output budget before emitting visible text',
          );
          yield {
            type: 'error',
            code: 'INTERNAL',
            message:
              'The answer ran out of its output budget. Please try again or ask a shorter question.',
            retryable: false,
          };
          return;
        }

        this.logger?.info(
          {
            provider: this.providerName,
            model: this.model,
            status: 200,
            latencyMs: Date.now() - startedAt,
            inputTokens: lastInputTokens,
            outputTokens: lastOutputTokens,
            thinkingTokens: lastThinkingTokens,
            finishReason,
          },
          'Groq stream completed',
        );

        yield { type: 'done', finishReason };
        return;
      } catch (err) {
        if (options.signal?.aborted && !timedOut) {
          return;
        }

        if (timedOut) {
          this.logger?.warn(
            {
              provider: this.providerName,
              model: this.model,
              attempt,
              latencyMs: Date.now() - startedAt,
            },
            'Groq request timed out',
          );
          yield {
            type: 'error',
            code: 'LLM_UNAVAILABLE',
            message: 'AI provider request timed out.',
            retryable: true,
          };
          return;
        }

        if (isAbortError(err)) {
          return;
        }

        this.logger?.warn(
          {
            provider: this.providerName,
            model: this.model,
            attempt,
            latencyMs: Date.now() - startedAt,
          },
          'Groq network or stream failure',
        );

        if (!emittedAnyEvent && attempt < MAX_RETRIES_BEFORE_FIRST_EVENT) {
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', onExternalAbort);
          const delayMs = computeRetryDelayMs(attempt, this.randomImpl);
          await this.sleepImpl(delayMs, options.signal);
          continue;
        }

        yield {
          type: 'error',
          code: 'LLM_UNAVAILABLE',
          message: 'AI provider is temporarily unavailable. Please try again.',
          retryable: false,
        };
        return;
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}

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

export { DEFAULT_MAX_TOTAL_INPUT_CHARS };
export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
]);

export interface GeminiProviderOptions {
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

interface GeminiFunctionCallPart {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: GeminiFunctionCallPart;
}

interface GeminiStreamChunk {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
    finishReason?: string;
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<Record<string, unknown>>;
}

function parseToolResponseObject(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) {
    return { result: null };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { result: parsed };
  } catch {
    return { result: raw };
  }
}

function mapMessagesToGeminiContents(messages: LlmChatMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: msg.content ?? '' }],
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          const part: Record<string, unknown> = {
            functionCall: {
              ...(tc.id ? { id: tc.id } : {}),
              name: tc.name,
              args: tc.args,
            },
          };
          if (tc.thoughtSignature) {
            part.thoughtSignature = tc.thoughtSignature;
          }
          parts.push(part);
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
      continue;
    }

    if (msg.role === 'tool') {
      const fnPart: Record<string, unknown> = {
        functionResponse: {
          ...(msg.toolCallId ? { id: msg.toolCallId } : {}),
          name: msg.toolName ?? '',
          response: parseToolResponseObject(msg.content),
        },
      };
      const prev = contents[contents.length - 1];
      const prevIsFunctionUserTurn =
        prev &&
        prev.role === 'user' &&
        prev.parts.every((p) => Object.prototype.hasOwnProperty.call(p, 'functionResponse'));
      if (prevIsFunctionUserTurn) {
        prev.parts.push(fnPart);
      } else {
        contents.push({ role: 'user', parts: [fnPart] });
      }
    }
  }

  return contents;
}

/**
 * Gemini REST `streamGenerateContent?alt=sse` adapter.
 * Key stays strictly in the `x-goog-api-key` header and never appears in URLs, logs, or errors.
 */
export class GeminiLlmProvider implements LlmProvider {
  public readonly providerName = 'gemini';
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxTotalInputChars: number;
  private readonly logger?: Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomImpl: () => number;

  constructor(options: GeminiProviderOptions) {
    if (!options.apiKey || !options.apiKey.trim()) {
      throw new Error('GEMINI_API_KEY is required');
    }
    if (!options.model || !options.model.trim()) {
      throw new Error('LLM_MODEL is required');
    }
    this.apiKey = options.apiKey.trim();
    this.model = options.model.trim();
    this.baseUrl = (options.baseUrl ?? DEFAULT_GEMINI_BASE_URL).replace(/\/$/, '');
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
      contents: mapMessagesToGeminiContents(messages),
      generationConfig: {
        maxOutputTokens: options.maxOutputTokens,
        temperature: options.temperature,
        ...(options.thinkingLevel
          ? { thinkingConfig: { thinkingLevel: options.thinkingLevel.toUpperCase() } }
          : {}),
      },
    };

    if (options.systemInstruction && options.systemInstruction.trim()) {
      body.systemInstruction = {
        parts: [{ text: options.systemInstruction }],
      };
    }

    if (tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parametersJsonSchema: tool.parametersJsonSchema,
          })),
        },
      ];
    }

    const endpoint = `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const startedAt = Date.now();

    let emittedAnyEvent = false;
    let emittedVisibleText = false;
    let emittedToolCall = false;
    let lastInputTokens = 0;
    let lastCandidatesTokens = 0;
    let lastThinkingTokens = 0;
    let finishReason = 'STOP';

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
            'x-goog-api-key': this.apiKey,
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
            'Gemini HTTP error response',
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

        for await (const payload of readSseDataPayloads(res.body)) {
          let chunk: GeminiStreamChunk | null = null;
          try {
            chunk = JSON.parse(payload) as GeminiStreamChunk;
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

          if (chunk) {
            if (chunk.promptFeedback?.blockReason) {
              yield {
                type: 'error',
                code: 'CONTENT_BLOCKED',
                message: "I can't help with that request",
                retryable: false,
              };
              return;
            }

            if (chunk.usageMetadata) {
              sawUsage = true;
              if (typeof chunk.usageMetadata.promptTokenCount === 'number') {
                lastInputTokens = chunk.usageMetadata.promptTokenCount;
              }
              if (typeof chunk.usageMetadata.candidatesTokenCount === 'number') {
                lastCandidatesTokens = chunk.usageMetadata.candidatesTokenCount;
              }
              if (typeof chunk.usageMetadata.thoughtsTokenCount === 'number') {
                lastThinkingTokens = chunk.usageMetadata.thoughtsTokenCount;
              }
            }

            const candidate = chunk.candidates?.[0];
            if (candidate?.finishReason) {
              finishReason = candidate.finishReason;
              if (BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
                yield {
                  type: 'error',
                  code: 'CONTENT_BLOCKED',
                  message: "I can't help with that request",
                  retryable: false,
                };
                return;
              }
            }

            const parts = candidate?.content?.parts ?? [];
            for (const part of parts) {
              if (part.functionCall && part.functionCall.name) {
                emittedAnyEvent = true;
                emittedToolCall = true;
                yield {
                  type: 'tool_call',
                  id: part.functionCall.id || crypto.randomUUID(),
                  name: part.functionCall.name,
                  args: part.functionCall.args ?? {},
                  ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
                };
              } else if (typeof part.text === 'string' && part.text.length > 0 && !part.thought) {
                emittedAnyEvent = true;
                emittedVisibleText = true;
                yield {
                  type: 'text_delta',
                  text: part.text,
                };
              }
            }
          }
        }

        const totalOutputTokens = lastCandidatesTokens + lastThinkingTokens;

        if (sawUsage) {
          emittedAnyEvent = true;
          yield {
            type: 'usage',
            inputTokens: lastInputTokens,
            outputTokens: totalOutputTokens,
            thinkingTokens: lastThinkingTokens,
          };
        }

        if (finishReason === 'MAX_TOKENS' && !emittedVisibleText && !emittedToolCall) {
          this.logger?.warn(
            {
              provider: this.providerName,
              model: this.model,
              status: 200,
              latencyMs: Date.now() - startedAt,
              inputTokens: lastInputTokens,
              outputTokens: totalOutputTokens,
              thinkingTokens: lastThinkingTokens,
              finishReason,
            },
            'Gemini stream exhausted output budget before emitting visible text',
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
            outputTokens: totalOutputTokens,
            thinkingTokens: lastThinkingTokens,
            finishReason,
          },
          'Gemini stream completed',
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
            'Gemini request timed out',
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
          'Gemini network or stream failure',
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

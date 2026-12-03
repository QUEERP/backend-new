import type { LlmChatMessage, LlmErrorCode, ToolDefinition } from './types';

export const DEFAULT_MAX_TOTAL_INPUT_CHARS = 120_000;
export const MAX_RETRIES_BEFORE_FIRST_EVENT = 2;
export const BASE_BACKOFF_MS = 250;
export const MAX_MALFORMED_CHUNKS = 2;

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function computeRetryDelayMs(
  attempt: number,
  randomImpl: () => number,
  retryAfterSec?: number,
): number {
  if (retryAfterSec !== undefined) {
    return retryAfterSec * 1000;
  }
  const expMs = BASE_BACKOFF_MS * Math.pow(2, attempt);
  const jitterMs = Math.floor(randomImpl() * 100);
  return expMs + jitterMs;
}

export function calculateTotalInputChars(
  messages: LlmChatMessage[],
  tools: ToolDefinition[],
  systemInstruction?: string,
): number {
  let total = systemInstruction ? systemInstruction.length : 0;
  for (const msg of messages) {
    if (msg.content) total += msg.content.length;
    if (msg.toolName) total += msg.toolName.length;
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      total += JSON.stringify(msg.toolCalls).length;
    }
  }
  if (tools.length > 0) {
    total += JSON.stringify(tools).length;
  }
  return total;
}

export function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.ceil(secs) : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
    return Math.max(0, diffSec);
  }
  return undefined;
}

export function mapHttpStatusToError(
  status: number,
  retryAfterHeader: string | null,
  rawErrorText = '',
): {
  code: LlmErrorCode;
  message: string;
  retryable: boolean;
  retryAfter?: number;
  httpStatus: number;
} {
  if (status === 400) {
    const isThinkingRejected = /thinking_?level|thinking_?config|thinking/i.test(rawErrorText);
    return {
      code: 'INTERNAL',
      message: isThinkingRejected
        ? 'The configured thinking level is not supported by this model.'
        : 'Invalid request sent to AI provider.',
      retryable: false,
      httpStatus: status,
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: 'LLM_UNAVAILABLE',
      message: 'AI provider authentication failed. Check server configuration.',
      retryable: false,
      httpStatus: status,
    };
  }
  if (status === 429) {
    const retryAfter = parseRetryAfterSeconds(retryAfterHeader);
    return {
      code: 'RATE_LIMITED',
      message: retryAfter
        ? `AI provider rate limit exceeded. Retry after ${retryAfter} seconds.`
        : 'AI provider rate limit exceeded. Please try again shortly.',
      retryable: true,
      retryAfter,
      httpStatus: status,
    };
  }
  return {
    code: 'LLM_UNAVAILABLE',
    message: 'AI provider is temporarily unavailable. Please try again.',
    retryable: status >= 500 || status === 498,
    httpStatus: status,
  };
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/**
 * Reads SSE `data:` payloads from a fetch ReadableStream body until EOF or `[DONE]`.
 */
export async function* readSseDataPayloads(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');
      } else if (done) {
        buffer += decoder.decode().replace(/\r\n/g, '\n');
      }

      let boundaryIdx = buffer.indexOf('\n\n');
      while (boundaryIdx !== -1 || (done && buffer.trim().length > 0)) {
        const rawBlock = boundaryIdx !== -1 ? buffer.slice(0, boundaryIdx) : buffer;
        buffer = boundaryIdx !== -1 ? buffer.slice(boundaryIdx + 2) : '';

        const dataLines = rawBlock
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart());

        if (dataLines.length > 0) {
          const payload = dataLines.join('\n').trim();
          if (payload === '[DONE]') {
            return;
          }
          if (payload) {
            yield payload;
          }
        }

        boundaryIdx = buffer.indexOf('\n\n');
        if (boundaryIdx === -1 && (!done || buffer.trim().length === 0)) {
          break;
        }
      }

      if (done) {
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

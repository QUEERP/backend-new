import { PassThrough } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import {
  createLlmProvider,
  GroqLlmProvider,
  type LlmChatMessage,
  type LlmStreamEvent,
  type ToolDefinition,
} from '../../src/assistant/llm';
import { fetchAvailableGroqModels } from '../../src/assistant/llm/listModels';

const FAKE_GROQ_KEY = 'gsk_test_key_123';

function sseStreamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function collectEvents(iterable: AsyncIterable<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const ev of iterable) {
    events.push(ev);
  }
  return events;
}

describe('GroqLlmProvider (mocked HTTP, no network)', () => {
  it('assembles streamed text deltas, emits usage & done, puts key only in Authorization header, and sends no tools when empty', async () => {
    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk) => logChunks.push(String(chunk)));
    const logger = pino({ level: 'info' }, logStream);

    let capturedUrl = '';
    let capturedAuth: string | null = null;
    let capturedBody: Record<string, unknown> = {};

    const provider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'llama-3.3-70b-versatile',
      logger,
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedAuth = new Headers(init?.headers).get('authorization');
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;

        return new Response(
          sseStreamFromChunks([
            'data: {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}\n\n',
            'data: {"choices":[{"delta":{"content":"lo!"},"finish_reason":"stop"}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const events = await collectEvents(
      provider.chat([{ role: 'user', content: 'SECRET_PROMPT_TEXT' }], [], {
        systemInstruction: 'You are QueERP assistant.',
        maxOutputTokens: 256,
        temperature: 0.2,
        thinkingLevel: 'low',
      }),
    );

    expect(capturedUrl).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(capturedAuth).toBe(`Bearer ${FAKE_GROQ_KEY}`);
    expect(capturedUrl).not.toContain(FAKE_GROQ_KEY);
    expect(capturedBody.tools).toBeUndefined();
    expect(capturedBody.stream).toBe(true);
    expect(capturedBody.stream_options).toEqual({ include_usage: true });
    expect(capturedBody.reasoning_effort).toBeUndefined();

    expect(events).toEqual([
      { type: 'text_delta', text: 'Hel' },
      { type: 'text_delta', text: 'lo!' },
      { type: 'usage', inputTokens: 12, outputTokens: 4, thinkingTokens: 0 },
      { type: 'done', finishReason: 'stop' },
    ]);

    const logs = logChunks.join('');
    expect(logs).toContain('"inputTokens":12');
    expect(logs).toContain('"outputTokens":4');
    expect(logs).not.toContain('SECRET_PROMPT_TEXT');
    expect(logs).not.toContain('Hello!');
    expect(logs).not.toContain(FAKE_GROQ_KEY);
  });

  it('assembles fragmented streaming tool_call deltas and serializes multi-turn tool responses', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    let callNum = 0;

    const provider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'llama-3.3-70b-versatile',
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        callNum += 1;
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);

        if (callNum === 1) {
          return new Response(
            sseStreamFromChunks([
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_99","type":"function","function":{"name":"get_time","arguments":"{\\"tz\\""}}]},"finish_reason":null}]}\n\n',
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\\"UTC\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
              'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":10}}\n\n',
              'data: [DONE]\n\n',
            ]),
            { status: 200 },
          );
        }

        return new Response(
          sseStreamFromChunks([
            'data: {"choices":[{"delta":{"content":"Current UTC time is noon."},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const tools: ToolDefinition[] = [
      {
        name: 'get_time',
        description: 'Get current time',
        parametersJsonSchema: { type: 'object', properties: { tz: { type: 'string' } } },
      },
    ];
    const history: LlmChatMessage[] = [{ role: 'user', content: 'What time is it?' }];

    const turn1 = await collectEvents(
      provider.chat(history, tools, { maxOutputTokens: 256, temperature: 0 }),
    );
    expect(turn1).toEqual([
      { type: 'tool_call', id: 'call_99', name: 'get_time', args: { tz: 'UTC' } },
      { type: 'usage', inputTokens: 20, outputTokens: 10, thinkingTokens: 0 },
      { type: 'done', finishReason: 'tool_calls' },
    ]);

    history.push(
      {
        role: 'assistant',
        toolCalls: [{ id: 'call_99', name: 'get_time', args: { tz: 'UTC' } }],
      },
      {
        role: 'tool',
        toolCallId: 'call_99',
        toolName: 'get_time',
        content: '{"time":"12:00Z"}',
      },
    );

    const turn2 = await collectEvents(
      provider.chat(history, tools, { maxOutputTokens: 256, temperature: 0 }),
    );
    expect(turn2).toEqual([
      { type: 'text_delta', text: 'Current UTC time is noon.' },
      { type: 'done', finishReason: 'stop' },
    ]);

    const secondMsgs = capturedBodies[1]!.messages as Array<Record<string, unknown>>;
    expect(secondMsgs[1]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_99',
          type: 'function',
          function: { name: 'get_time', arguments: '{"tz":"UTC"}' },
        },
      ],
    });
    expect(secondMsgs[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call_99',
      name: 'get_time',
      content: '{"time":"12:00Z"}',
    });
  });

  it('retries 429 with Retry-After before first event and never retries after text_delta is yielded', async () => {
    const sleepCalls: number[] = [];
    let attempt429 = 0;

    const retryProvider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'llama-3.3-70b-versatile',
      sleepImpl: async (ms) => {
        sleepCalls.push(ms);
      },
      fetchImpl: (async () => {
        attempt429 += 1;
        if (attempt429 === 1) {
          return new Response('rate limit', { status: 429, headers: { 'Retry-After': '2' } });
        }
        return new Response(
          sseStreamFromChunks([
            'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const retried = await collectEvents(
      retryProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 64,
        temperature: 0,
      }),
    );
    expect(attempt429).toBe(2);
    expect(sleepCalls).toEqual([2000]);
    expect(retried[0]).toEqual({ type: 'text_delta', text: 'OK' });

    // Deterministic mid-stream failure after text_delta must NOT retry
    let midCalls = 0;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const midFailProvider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'llama-3.3-70b-versatile',
      sleepImpl: async () => {},
      fetchImpl: (async () => {
        midCalls += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(ctrl) {
              controller = ctrl;
              ctrl.enqueue(
                encoder.encode(
                  'data: {"choices":[{"delta":{"content":"First"},"finish_reason":null}]}\n\n',
                ),
              );
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const iter = midFailProvider
      .chat([{ role: 'user', content: 'hi' }], [], { maxOutputTokens: 64, temperature: 0 })
      [Symbol.asyncIterator]();

    expect((await iter.next()).value).toEqual({ type: 'text_delta', text: 'First' });
    controller.error(new TypeError('Mid-stream reset'));
    expect((await iter.next()).value).toMatchObject({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
      retryable: false,
    });
    expect((await iter.next()).done).toBe(true);
    expect(midCalls).toBe(1);
  });

  it('maps auth errors (without key leak), content_filter, length budget exhaustion, and factory/listModels', async () => {
    const authFailProvider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'llama-3.3-70b-versatile',
      fetchImpl: (async () =>
        new Response(`invalid key ${FAKE_GROQ_KEY}`, { status: 401 })) as unknown as typeof fetch,
    });
    const authEvents = await collectEvents(
      authFailProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 32,
        temperature: 0,
      }),
    );
    expect(authEvents[0]).toMatchObject({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
      httpStatus: 401,
    });
    expect(JSON.stringify(authEvents)).not.toContain(FAKE_GROQ_KEY);

    const filterProvider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'llama-3.3-70b-versatile',
      fetchImpl: (async () =>
        new Response(
          sseStreamFromChunks([
            'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    const filterEvents = await collectEvents(
      filterProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 32,
        temperature: 0,
      }),
    );
    expect(filterEvents).toEqual([
      {
        type: 'error',
        code: 'CONTENT_BLOCKED',
        message: "I can't help with that request",
        retryable: false,
      },
    ]);

    const lengthBudgetProvider = new GroqLlmProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'openai/gpt-oss-20b',
      fetchImpl: (async () =>
        new Response(
          sseStreamFromChunks([
            'data: {"choices":[{"delta":{"reasoning":"thinking..."},"finish_reason":"length"}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":32,"completion_tokens_details":{"reasoning_tokens":32}}}\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    const budgetEvents = await collectEvents(
      lengthBudgetProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 32,
        temperature: 0,
      }),
    );
    expect(budgetEvents).toEqual([
      { type: 'usage', inputTokens: 10, outputTokens: 32, thinkingTokens: 32 },
      {
        type: 'error',
        code: 'INTERNAL',
        message:
          'The answer ran out of its output budget. Please try again or ask a shorter question.',
        retryable: false,
      },
    ]);

    const env = parseAssistantEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      QUEERP_API_URL: 'http://localhost:5002',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/queerp',
      SESSION_SECRET: 's'.repeat(32),
      ENCRYPTION_KEY: 'a'.repeat(64),
      LLM_PROVIDER: 'groq',
      GROQ_API_KEY: FAKE_GROQ_KEY,
      LLM_MODEL: 'llama-3.3-70b-versatile',
    });
    const created = createLlmProvider(env);
    expect(created.providerName).toBe('groq');

    let seenAuth: string | null = null;
    const models = await fetchAvailableGroqModels(FAKE_GROQ_KEY, (async (
      _url: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      seenAuth = new Headers(init?.headers).get('authorization');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'llama-3.3-70b-versatile',
              owned_by: 'Meta',
              active: true,
              context_window: 131072,
              max_completion_tokens: 32768,
            },
            {
              id: 'whisper-large-v3',
              owned_by: 'OpenAI',
              active: true,
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch);
    expect(seenAuth).toBe(`Bearer ${FAKE_GROQ_KEY}`);
    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe('llama-3.3-70b-versatile');
  });
});

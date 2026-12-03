import { PassThrough } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import {
  createLlmProvider,
  GeminiLlmProvider,
  registerLlmProvider,
  type LlmChatMessage,
  type LlmStreamEvent,
  type ToolDefinition,
} from '../../src/assistant/llm';
import { fetchAvailableGeminiModels } from '../../src/assistant/llm/listModels';

const FAKE_KEY = 'TEST-KEY-123';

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

describe('GeminiLlmProvider (mocked HTTP, no network)', () => {
  it('assembles streamed text deltas split mid-event, emits usage & done, puts key only in header, and sends no built-in tools', async () => {
    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (d) => logChunks.push(String(d)));
    const logger = pino({ level: 'info' }, logStream);

    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const rawSse =
      'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n' +
      'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"secret thought"},{"text":"world!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":4}}\n\n';

    // Split arbitrarily mid-JSON and mid-boundary
    const splitChunks = [rawSse.slice(0, 29), rawSse.slice(29, 83), rawSse.slice(83)];

    const provider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      logger,
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(sseStreamFromChunks(splitChunks), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as unknown as typeof fetch,
    });

    const tools: ToolDefinition[] = [
      {
        name: 'get_orders',
        description: 'List orders',
        parametersJsonSchema: { type: 'object', properties: {} },
      },
    ];

    const events = await collectEvents(
      provider.chat([{ role: 'user', content: 'Hi' }], tools, {
        systemInstruction: 'Read-only ERP helper.',
        maxOutputTokens: 256,
        temperature: 0.2,
        thinkingLevel: 'low',
      }),
    );

    expect(capturedUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:streamGenerateContent?alt=sse',
    );
    expect(capturedUrl).not.toContain(FAKE_KEY);
    expect(capturedUrl).not.toContain('key=');
    expect(capturedHeaders['x-goog-api-key']).toBe(FAKE_KEY);

    expect(capturedBody.generationConfig).toEqual({
      maxOutputTokens: 256,
      temperature: 0.2,
      thinkingConfig: { thinkingLevel: 'LOW' },
    });
    expect(capturedBody.systemInstruction).toEqual({
      parts: [{ text: 'Read-only ERP helper.' }],
    });

    const serializedBody = JSON.stringify(capturedBody);
    expect(serializedBody).not.toContain('googleSearch');
    expect(serializedBody).not.toContain('google_search');
    expect(serializedBody).not.toContain('codeExecution');
    expect(serializedBody).not.toContain('urlContext');

    expect(events).toEqual([
      { type: 'text_delta', text: 'Hello ' },
      { type: 'text_delta', text: 'world!' },
      { type: 'usage', inputTokens: 12, outputTokens: 4, thinkingTokens: 0 },
      { type: 'done', finishReason: 'STOP' },
    ]);

    const logs = logChunks.join('');
    expect(logs).not.toContain(FAKE_KEY);
    expect(logs).not.toContain('Hello ');
    expect(logs).not.toContain('Read-only ERP helper');
    expect(JSON.stringify(events)).not.toContain(FAKE_KEY);
  });

  it('parses tool_call with args & thoughtSignature and serializes multi-turn functionResponse', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    let callIdx = 0;

    const provider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        callIdx += 1;
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        const sse =
          callIdx === 1
            ? 'data: {"candidates":[{"content":{"parts":[{"functionCall":{"id":"call-1","name":"get_time","args":{"tz":"UTC"}},"thoughtSignature":"sig-xyz"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5}}\n\n'
            : 'data: {"candidates":[{"content":{"parts":[{"text":"It is 12:00 UTC."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":6}}\n\n';
        return new Response(sseStreamFromChunks([sse]), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as unknown as typeof fetch,
    });

    const tools: ToolDefinition[] = [
      {
        name: 'get_time',
        description: 'Get time',
        parametersJsonSchema: { type: 'object', properties: { tz: { type: 'string' } } },
      },
    ];

    const history: LlmChatMessage[] = [{ role: 'user', content: 'What time is it?' }];
    const turn1 = await collectEvents(
      provider.chat(history, tools, { maxOutputTokens: 128, temperature: 0.1 }),
    );
    expect(turn1).toContainEqual({
      type: 'tool_call',
      id: 'call-1',
      name: 'get_time',
      args: { tz: 'UTC' },
      thoughtSignature: 'sig-xyz',
    });

    history.push(
      {
        role: 'assistant',
        toolCalls: [
          { id: 'call-1', name: 'get_time', args: { tz: 'UTC' }, thoughtSignature: 'sig-xyz' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call-1',
        toolName: 'get_time',
        content: JSON.stringify({ time: '12:00Z' }),
      },
    );

    const turn2 = await collectEvents(
      provider.chat(history, tools, { maxOutputTokens: 128, temperature: 0.1 }),
    );
    expect(turn2).toContainEqual({ type: 'text_delta', text: 'It is 12:00 UTC.' });

    const secondContents = capturedBodies[1]!.contents as Array<Record<string, unknown>>;
    expect(secondContents[1]).toEqual({
      role: 'model',
      parts: [
        {
          functionCall: { id: 'call-1', name: 'get_time', args: { tz: 'UTC' } },
          thoughtSignature: 'sig-xyz',
        },
      ],
    });
    expect(secondContents[2]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: 'call-1',
            name: 'get_time',
            response: { time: '12:00Z' },
          },
        },
      ],
    });
  });

  it('ends stream quietly on external AbortSignal and emits LLM_UNAVAILABLE on timeout', async () => {
    const abortController = new AbortController();
    const abortProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: ((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        })) as unknown as typeof fetch,
    });

    setTimeout(() => abortController.abort(), 10);
    const abortedEvents = await collectEvents(
      abortProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 50,
        temperature: 0,
        signal: abortController.signal,
        timeoutMs: 5000,
      }),
    );
    expect(abortedEvents).toEqual([]);

    const timeoutProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: ((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        })) as unknown as typeof fetch,
    });

    const timeoutEvents = await collectEvents(
      timeoutProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 50,
        temperature: 0,
        timeoutMs: 15,
      }),
    );
    expect(timeoutEvents).toHaveLength(1);
    expect(timeoutEvents[0]).toMatchObject({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
    });
  });

  it('retries up to 2 times with Retry-After on 429, 5xx, and pre-event stream failures', async () => {
    const sleepCalls: number[] = [];
    let attempt429 = 0;

    const retry429Provider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      sleepImpl: async (ms) => {
        sleepCalls.push(ms);
      },
      fetchImpl: (async () => {
        attempt429 += 1;
        if (attempt429 === 1) {
          return new Response('rate limit', { status: 429, headers: { 'Retry-After': '3' } });
        }
        return new Response(
          sseStreamFromChunks([
            'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}]}\n\n',
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const okAfter429 = await collectEvents(
      retry429Provider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(attempt429).toBe(2);
    expect(sleepCalls).toEqual([3000]);
    expect(okAfter429).toContainEqual({ type: 'text_delta', text: 'OK' });

    // Exhausted 5xx retries (1 initial + 2 retries = 3 calls)
    let attempt500 = 0;
    const fail500Provider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      sleepImpl: async () => {},
      randomImpl: () => 0,
      fetchImpl: (async () => {
        attempt500 += 1;
        return new Response('server err', { status: 503 });
      }) as unknown as typeof fetch,
    });
    const events500 = await collectEvents(
      fail500Provider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(attempt500).toBe(3);
    expect(events500[0]).toMatchObject({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
      httpStatus: 503,
    });

    // Stream errors BEFORE any event is yielded (even if thought-only bytes arrived) must still retry up to 2 times
    const preEventSleepCalls: number[] = [];
    let preEventCalls = 0;
    const encoder = new TextEncoder();
    const preEventRetryProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      sleepImpl: async (ms) => {
        preEventSleepCalls.push(ms);
      },
      randomImpl: () => 0,
      fetchImpl: (async () => {
        preEventCalls += 1;
        if (preEventCalls === 1) {
          // Sends thought-only chunk (no caller event yielded yet), then errors stream
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  encoder.encode(
                    'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"thinking"}]}}]}\n\n',
                  ),
                );
                controller.error(new TypeError('Reset before first visible event'));
              },
            }),
            { status: 200 },
          );
        }
        if (preEventCalls === 2) {
          throw new TypeError('Transient network drop before response');
        }
        return new Response(
          sseStreamFromChunks([
            'data: {"candidates":[{"content":{"parts":[{"text":"Recovered"}]},"finishReason":"STOP"}]}\n\n',
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const recoveredEvents = await collectEvents(
      preEventRetryProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(preEventCalls).toBe(3);
    expect(preEventSleepCalls).toHaveLength(2);
    expect(recoveredEvents).toEqual([
      { type: 'text_delta', text: 'Recovered' },
      { type: 'done', finishReason: 'STOP' },
    ]);
  });

  it('never retries after an event has already been yielded to the caller', async () => {
    let midStreamCalls = 0;
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();

    const midFailProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      sleepImpl: async () => {},
      fetchImpl: (async () => {
        midStreamCalls += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              controller.enqueue(
                encoder.encode(
                  'data: {"candidates":[{"content":{"parts":[{"text":"First"}]}}]}\n\n',
                ),
              );
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const iter = midFailProvider
      .chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      })
      [Symbol.asyncIterator]();

    const first = await iter.next();
    expect(first.done).toBe(false);
    expect(first.value).toEqual({ type: 'text_delta', text: 'First' });

    // Only after the caller has received text_delta, fail the underlying stream
    streamController.error(new TypeError('Mid-stream socket drop'));

    const second = await iter.next();
    expect(second.done).toBe(false);
    expect(second.value).toMatchObject({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
      retryable: false,
    });

    const end = await iter.next();
    expect(end.done).toBe(true);
    expect(midStreamCalls).toBe(1);
  });

  it('maps 400, 401/403 (without key leak), 429, safety blocks, malformed chunks, and oversized requests', async () => {
    const makeStatusProvider = (status: number) =>
      new GeminiLlmProvider({
        apiKey: FAKE_KEY,
        model: 'gemini-test-model',
        sleepImpl: async () => {},
        fetchImpl: (async () =>
          new Response(`upstream rejected key ${FAKE_KEY}`, {
            status,
            headers: status === 429 ? { 'Retry-After': '9' } : undefined,
          })) as unknown as typeof fetch,
      });

    const ev400 = await collectEvents(
      makeStatusProvider(400).chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(ev400[0]).toMatchObject({ type: 'error', code: 'INTERNAL' });

    for (const s of [401, 403]) {
      const evAuth = await collectEvents(
        makeStatusProvider(s).chat([{ role: 'user', content: 'hi' }], [], {
          maxOutputTokens: 20,
          temperature: 0,
        }),
      );
      expect(evAuth[0]).toMatchObject({ type: 'error', code: 'LLM_UNAVAILABLE' });
      expect(JSON.stringify(evAuth)).not.toContain(FAKE_KEY);
    }

    const ev429 = await collectEvents(
      makeStatusProvider(429).chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(ev429[0]).toMatchObject({ type: 'error', code: 'RATE_LIMITED', retryAfter: 9 });

    // Safety block
    const safetyProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: (async () =>
        new Response(
          sseStreamFromChunks(['data: {"candidates":[{"finishReason":"SAFETY"}]}\n\n']),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    const safetyEvents = await collectEvents(
      safetyProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(safetyEvents).toEqual([
      {
        type: 'error',
        code: 'CONTENT_BLOCKED',
        message: "I can't help with that request",
        retryable: false,
      },
    ]);

    // 1 malformed chunk skipped safely; 3 consecutive malformed chunks fail stream
    const oneBadChunkProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: (async () =>
        new Response(
          sseStreamFromChunks([
            'data: {broken\n\n',
            'data: {"candidates":[{"content":{"parts":[{"text":"Clean"}]},"finishReason":"STOP"}]}\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    const oneBadEvents = await collectEvents(
      oneBadChunkProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(oneBadEvents).toEqual([
      { type: 'text_delta', text: 'Clean' },
      { type: 'done', finishReason: 'STOP' },
    ]);

    const manyBadChunksProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: (async () =>
        new Response(
          sseStreamFromChunks(['data: {bad1\n\n', 'data: {bad2\n\n', 'data: {bad3\n\n']),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    const manyBadEvents = await collectEvents(
      manyBadChunksProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(manyBadEvents[0]).toMatchObject({ type: 'error', code: 'LLM_UNAVAILABLE' });

    // Oversized request rejected before fetch
    const fetchSpy = vi.fn();
    const oversizeProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      maxTotalInputChars: 20,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const oversizeEvents = await collectEvents(
      oversizeProvider.chat([{ role: 'user', content: 'x'.repeat(25) }], [], {
        maxOutputTokens: 20,
        temperature: 0,
      }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(oversizeEvents[0]).toMatchObject({ type: 'error', code: 'INTERNAL' });
  });

  it('includes thinkingTokens in outputTokens, handles MAX_TOKENS empty reply, omits thinkingConfig when unset, and maps rejected thinking level cleanly', async () => {
    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (d) => logChunks.push(String(d)));
    const logger = pino({ level: 'info' }, logStream);

    let capturedGenConfig: Record<string, unknown> = {};

    const thinkingUsageProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      logger,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const parsedBody = JSON.parse(String(init?.body)) as {
          generationConfig: Record<string, unknown>;
        };
        capturedGenConfig = parsedBody.generationConfig;
        return new Response(
          sseStreamFromChunks([
            'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"internal"},{"text":"Done."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":15,"candidatesTokenCount":5,"thoughtsTokenCount":12}}\n\n',
          ]),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    const usageEvents = await collectEvents(
      thinkingUsageProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 512,
        temperature: 0.2,
      }),
    );
    expect(capturedGenConfig).toEqual({
      maxOutputTokens: 512,
      temperature: 0.2,
    });
    expect(usageEvents).toEqual([
      { type: 'text_delta', text: 'Done.' },
      { type: 'usage', inputTokens: 15, outputTokens: 17, thinkingTokens: 12 },
      { type: 'done', finishReason: 'STOP' },
    ]);

    // MAX_TOKENS with zero visible text yields friendly INTERNAL error instead of empty done
    const maxTokensProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      logger,
      fetchImpl: (async () =>
        new Response(
          sseStreamFromChunks([
            'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"long thinking"}]},"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":0,"thoughtsTokenCount":50}}\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    });

    const maxTokensEvents = await collectEvents(
      maxTokensProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 50,
        temperature: 0.2,
      }),
    );
    expect(maxTokensEvents).toEqual([
      { type: 'usage', inputTokens: 20, outputTokens: 50, thinkingTokens: 50 },
      {
        type: 'error',
        code: 'INTERNAL',
        message:
          'The answer ran out of its output budget. Please try again or ask a shorter question.',
        retryable: false,
      },
    ]);

    // 400 rejecting thinkingLevel maps cleanly without leaking details
    const rejectedLevelProvider = new GeminiLlmProvider({
      apiKey: FAKE_KEY,
      model: 'gemini-test-model',
      fetchImpl: (async () =>
        new Response(`thinkingLevel MINIMAL unsupported for key ${FAKE_KEY}`, {
          status: 400,
        })) as unknown as typeof fetch,
    });
    const rejectedEvents = await collectEvents(
      rejectedLevelProvider.chat([{ role: 'user', content: 'hi' }], [], {
        maxOutputTokens: 50,
        temperature: 0.2,
        thinkingLevel: 'minimal',
      }),
    );
    expect(rejectedEvents).toEqual([
      {
        type: 'error',
        code: 'INTERNAL',
        message: 'The configured thinking level is not supported by this model.',
        retryable: false,
        httpStatus: 400,
      },
    ]);
    expect(JSON.stringify(rejectedEvents)).not.toContain(FAKE_KEY);

    const logs = logChunks.join('');
    expect(logs).toContain('"thinkingTokens":50');
    expect(logs).not.toContain('long thinking');
    expect(logs).not.toContain(FAKE_KEY);
  });

  it('supports createLlmProvider factory & registry and listModels key hygiene', async () => {
    const env = parseAssistantEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      QUEERP_API_URL: 'http://localhost:5002',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/queerp',
      SESSION_SECRET: 's'.repeat(32),
      ENCRYPTION_KEY: 'a'.repeat(64),
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: FAKE_KEY,
      LLM_MODEL: 'gemini-test-model',
    });

    const created = createLlmProvider(env);
    expect(created.providerName).toBe('gemini');

    registerLlmProvider('custom-test', () => ({
      providerName: 'custom-test',
      async *chat() {
        yield { type: 'done', finishReason: 'STOP' };
      },
    }));
    const custom = createLlmProvider({ ...env, LLM_PROVIDER: 'custom-test' as never });
    expect(custom.providerName).toBe('custom-test');

    let modelsHeaderKey: string | null = null;
    let modelsUrl = '';
    const models = await fetchAvailableGeminiModels(FAKE_KEY, (async (
      url: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      modelsUrl = String(url);
      modelsHeaderKey = new Headers(init?.headers).get('x-goog-api-key');
      return new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-test-flash',
              displayName: 'Gemini Test Flash',
              inputTokenLimit: 1_000_000,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/text-embedding-004',
              displayName: 'Embedding',
              supportedGenerationMethods: ['embedContent'],
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch);

    expect(modelsHeaderKey).toBe(FAKE_KEY);
    expect(modelsUrl).not.toContain(FAKE_KEY);
    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe('gemini-test-flash');
  });
});

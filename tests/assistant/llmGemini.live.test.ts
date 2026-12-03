import path from 'node:path';
import dotenv from 'dotenv';
import { describe, expect, it } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import {
  createLlmProvider,
  type LlmChatMessage,
  type LlmStreamEvent,
  type ToolDefinition,
} from '../../src/assistant/llm';

dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

const providerName = (process.env.LLM_PROVIDER || 'gemini').trim().toLowerCase();
const apiKey = process.env.GEMINI_API_KEY?.trim();
const model = process.env.LLM_MODEL?.trim();

const hasLiveLlmConfig = providerName === 'gemini' && Boolean(apiKey && model);
if (!hasLiveLlmConfig) {
  console.info(
    '[llmGemini.live.test] Skipping live Gemini LLM tests: requires LLM_PROVIDER=gemini (or unset), GEMINI_API_KEY, and LLM_MODEL.',
  );
}

const describeLive = hasLiveLlmConfig ? describe : describe.skip;

function buildLiveEnv() {
  return parseAssistantEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    QUEERP_API_URL: process.env.QUEERP_API_URL || 'http://localhost:5002',
    DATABASE_URL: process.env.DATABASE_URL || 'postgresql://unused:unused@localhost:5432/unused',
    SESSION_SECRET:
      process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32
        ? process.env.SESSION_SECRET
        : 's'.repeat(32),
    ENCRYPTION_KEY:
      process.env.ENCRYPTION_KEY && /^[0-9a-fA-F]{64}$/.test(process.env.ENCRYPTION_KEY)
        ? process.env.ENCRYPTION_KEY
        : 'a'.repeat(64),
    LLM_PROVIDER: process.env.LLM_PROVIDER || 'gemini',
    GEMINI_API_KEY: apiKey!,
    LLM_MODEL: model!,
    LLM_TIMEOUT_MS: process.env.LLM_TIMEOUT_MS,
    LLM_MAX_OUTPUT_TOKENS: process.env.LLM_MAX_OUTPUT_TOKENS,
    LLM_TEMPERATURE: process.env.LLM_TEMPERATURE,
    LLM_THINKING_LEVEL: process.env.LLM_THINKING_LEVEL,
  });
}

function assertNoErrorEvent(label: string, events: LlmStreamEvent[]): void {
  const errEvent = events.find(
    (e): e is Extract<LlmStreamEvent, { type: 'error' }> => e.type === 'error',
  );
  if (errEvent) {
    throw new Error(
      `[${label}] stream returned error.code=${errEvent.code}, httpStatus=${errEvent.httpStatus ?? 'none'}, retryable=${errEvent.retryable}, message="${errEvent.message}"`,
    );
  }
}

describeLive('GeminiLlmProvider live API smoke & tool-calling probe', () => {
  it('streams "OK" with maxOutputTokens>=512 and reports usage counts', async () => {
    const env = buildLiveEnv();
    const provider = createLlmProvider(env);
    const startedAt = Date.now();

    const events: LlmStreamEvent[] = [];
    for await (const ev of provider.chat(
      [{ role: 'user', content: 'Reply with the single word OK' }],
      [],
      {
        maxOutputTokens: Math.max(env.LLM_MAX_OUTPUT_TOKENS, 512),
        temperature: 0,
        thinkingLevel: env.LLM_THINKING_LEVEL,
      },
    )) {
      events.push(ev);
    }

    const latencyMs = Date.now() - startedAt;
    assertNoErrorEvent('smoke', events);
    const text = events
      .filter((e): e is Extract<LlmStreamEvent, { type: 'text_delta' }> => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');
    const usage = events.find(
      (e): e is Extract<LlmStreamEvent, { type: 'usage' }> => e.type === 'usage',
    );
    const done = events.find((e) => e.type === 'done');

    console.info(
      `[llmGemini.live.test] smoke latencyMs=${latencyMs}, inputTokens=${usage?.inputTokens ?? 0}, outputTokens=${usage?.outputTokens ?? 0}, thinkingTokens=${usage?.thinkingTokens ?? 0}`,
    );

    expect(text.toUpperCase()).toContain('OK');
    expect(usage?.inputTokens).toBeGreaterThan(0);
    expect(usage?.outputTokens).toBeGreaterThan(0);
    expect(done).toBeDefined();
  }, 45_000);

  it('emits a tool_call for get_time and produces a final text answer after tool result', async () => {
    const env = buildLiveEnv();
    const provider = createLlmProvider(env);
    const startedAt = Date.now();
    const maxOutputTokens = Math.max(env.LLM_MAX_OUTPUT_TOKENS, 1024);

    const tools: ToolDefinition[] = [
      {
        name: 'get_time',
        description: 'Returns the current UTC timestamp.',
        parametersJsonSchema: {
          type: 'object',
          properties: {},
        },
      },
    ];

    const messages: LlmChatMessage[] = [
      {
        role: 'user',
        content: 'Call get_time and tell me the returned timestamp.',
      },
    ];

    const turn1Events: LlmStreamEvent[] = [];
    for await (const ev of provider.chat(messages, tools, {
      maxOutputTokens,
      temperature: 0,
      thinkingLevel: env.LLM_THINKING_LEVEL,
    })) {
      turn1Events.push(ev);
    }

    assertNoErrorEvent('tool-turn1', turn1Events);
    const toolCall = turn1Events.find(
      (e): e is Extract<LlmStreamEvent, { type: 'tool_call' }> => e.type === 'tool_call',
    );
    expect(toolCall).toBeDefined();
    expect(toolCall?.name).toBe('get_time');

    messages.push(
      {
        role: 'assistant',
        toolCalls: [
          {
            id: toolCall!.id,
            name: toolCall!.name,
            args: toolCall!.args,
            thoughtSignature: toolCall!.thoughtSignature,
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: toolCall!.id,
        toolName: 'get_time',
        content: JSON.stringify({ time: '2026-12-01T12:00:00Z' }),
      },
    );

    const turn2Events: LlmStreamEvent[] = [];
    for await (const ev of provider.chat(messages, tools, {
      maxOutputTokens,
      temperature: 0,
      thinkingLevel: env.LLM_THINKING_LEVEL,
    })) {
      turn2Events.push(ev);
    }

    const latencyMs = Date.now() - startedAt;
    assertNoErrorEvent('tool-turn2', turn2Events);
    const finalText = turn2Events
      .filter((e): e is Extract<LlmStreamEvent, { type: 'text_delta' }> => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');
    const turn1Usage = turn1Events.find(
      (e): e is Extract<LlmStreamEvent, { type: 'usage' }> => e.type === 'usage',
    );
    const turn2Usage = turn2Events.find(
      (e): e is Extract<LlmStreamEvent, { type: 'usage' }> => e.type === 'usage',
    );

    console.info(
      `[llmGemini.live.test] tool probe latencyMs=${latencyMs}, turn1(in=${turn1Usage?.inputTokens ?? 0}, out=${turn1Usage?.outputTokens ?? 0}, think=${turn1Usage?.thinkingTokens ?? 0}), turn2(in=${turn2Usage?.inputTokens ?? 0}, out=${turn2Usage?.outputTokens ?? 0}, think=${turn2Usage?.thinkingTokens ?? 0})`,
    );

    expect(finalText.length).toBeGreaterThan(0);
  }, 60_000);
});

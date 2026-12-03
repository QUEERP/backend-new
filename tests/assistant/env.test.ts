import { describe, expect, it } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';

const validEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  QUEERP_API_URL: 'http://localhost:5002',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/queerp',
  SESSION_SECRET: 'a'.repeat(32),
  ENCRYPTION_KEY: 'b'.repeat(64),
  LLM_PROVIDER: 'gemini',
  GEMINI_API_KEY: 'test-key-placeholder',
  LLM_MODEL: 'gemini-test-model',
};

describe('parseAssistantEnv', () => {
  it('parses valid assistant environment variables with LLM defaults', () => {
    const parsed = parseAssistantEnv(validEnv);
    expect(parsed.QUEERP_API_URL).toBe('http://localhost:5002');
    expect(parsed.DATABASE_URL).toBe('postgresql://user:pass@localhost:5432/queerp');
    expect(parsed.LLM_PROVIDER).toBe('gemini');
    expect(parsed.LLM_MODEL).toBe('gemini-test-model');
    expect(parsed.LLM_TIMEOUT_MS).toBe(30000);
    expect(parsed.LLM_MAX_OUTPUT_TOKENS).toBe(2048);
    expect(parsed.LLM_TEMPERATURE).toBe(0.2);
    expect(parsed.LLM_THINKING_LEVEL).toBeUndefined();
  });

  it('parses explicit LLM_TIMEOUT_MS, LLM_MAX_OUTPUT_TOKENS, LLM_TEMPERATURE, and case-insensitive LLM_THINKING_LEVEL', () => {
    const parsed = parseAssistantEnv({
      ...validEnv,
      LLM_TIMEOUT_MS: '45000',
      LLM_MAX_OUTPUT_TOKENS: '4096',
      LLM_TEMPERATURE: '0.7',
      LLM_THINKING_LEVEL: 'LOW',
    });
    expect(parsed.LLM_TIMEOUT_MS).toBe(45000);
    expect(parsed.LLM_MAX_OUTPUT_TOKENS).toBe(4096);
    expect(parsed.LLM_TEMPERATURE).toBe(0.7);
    expect(parsed.LLM_THINKING_LEVEL).toBe('low');
  });

  it('rejects missing or blank LLM_MODEL (no hardcoded default)', () => {
    const withoutModel = { ...validEnv } as Record<string, string | undefined>;
    delete withoutModel.LLM_MODEL;
    expect(() => parseAssistantEnv(withoutModel)).toThrow(/LLM_MODEL/);
    expect(() => parseAssistantEnv({ ...validEnv, LLM_MODEL: '   ' })).toThrow(/LLM_MODEL/);
  });

  it('rejects missing GEMINI_API_KEY when LLM_PROVIDER is gemini', () => {
    const withoutKey = { ...validEnv } as Record<string, string | undefined>;
    delete withoutKey.GEMINI_API_KEY;
    expect(() => parseAssistantEnv(withoutKey)).toThrow(/GEMINI_API_KEY/);
  });

  it('supports LLM_PROVIDER=groq with GROQ_API_KEY and rejects missing GROQ_API_KEY', () => {
    const groqBase = { ...validEnv } as Record<string, string | undefined>;
    delete groqBase.GEMINI_API_KEY;
    groqBase.LLM_PROVIDER = 'groq';
    groqBase.LLM_MODEL = 'llama-3.3-70b-versatile';
    expect(() => parseAssistantEnv(groqBase)).toThrow(/GROQ_API_KEY/);

    const parsed = parseAssistantEnv({
      ...groqBase,
      GROQ_API_KEY: 'test-groq-placeholder',
    });
    expect(parsed.LLM_PROVIDER).toBe('groq');
    expect(parsed.LLM_MODEL).toBe('llama-3.3-70b-versatile');
  });

  it('rejects out-of-range LLM_TEMPERATURE and invalid LLM_THINKING_LEVEL', () => {
    expect(() => parseAssistantEnv({ ...validEnv, LLM_TEMPERATURE: '1.5' })).toThrow(
      /LLM_TEMPERATURE/,
    );
    expect(() => parseAssistantEnv({ ...validEnv, LLM_TEMPERATURE: '-0.1' })).toThrow(
      /LLM_TEMPERATURE/,
    );
    expect(() => parseAssistantEnv({ ...validEnv, LLM_THINKING_LEVEL: 'ultra' })).toThrow(
      /LLM_THINKING_LEVEL/,
    );
  });

  it('rejects invalid ENCRYPTION_KEY format', () => {
    expect(() =>
      parseAssistantEnv({
        ...validEnv,
        ENCRYPTION_KEY: 'short',
      }),
    ).toThrow(/ENCRYPTION_KEY/);
  });

  it('rejects invalid QUEERP_API_URL', () => {
    expect(() =>
      parseAssistantEnv({
        ...validEnv,
        QUEERP_API_URL: 'not-a-url',
      }),
    ).toThrow(/QUEERP_API_URL/);
  });
});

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
  LLM_MODEL: 'gemini-2.5-flash',
};

describe('parseAssistantEnv', () => {
  it('parses valid assistant environment variables', () => {
    const parsed = parseAssistantEnv(validEnv);
    expect(parsed.QUEERP_API_URL).toBe('http://localhost:5002');
    expect(parsed.DATABASE_URL).toBe('postgresql://user:pass@localhost:5432/queerp');
    expect(parsed.LLM_PROVIDER).toBe('gemini');
    expect(parsed.LLM_MODEL).toBe('gemini-2.5-flash');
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

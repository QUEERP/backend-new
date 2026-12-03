import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import { createAssistantRouter } from '../../src/assistant/routes/assistantRouter';

const testEnv = parseAssistantEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  QUEERP_API_URL: 'http://localhost:5002',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/queerp_assistant?schema=assistant',
  SESSION_SECRET: 'a'.repeat(32),
  ENCRYPTION_KEY: 'b'.repeat(64),
  LLM_PROVIDER: 'gemini',
  GEMINI_API_KEY: 'test-key-placeholder',
  LLM_MODEL: 'gemini-2.5-flash',
});

describe('GET /api/assistant/health', () => {
  it('returns 200 with assistant metadata', async () => {
    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: testEnv }));

    const res = await request(app).get('/api/assistant/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.service).toBe('queerp-assistant-api');
    expect(res.body.llmProvider).toBe('gemini');
    expect(res.body.llmModel).toBe('gemini-2.5-flash');
    expect(typeof res.body.timestamp).toBe('string');
  });

  it('returns 404 JSON for unknown assistant routes', async () => {
    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: testEnv }));

    const res = await request(app).get('/api/assistant/unknown-endpoint');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      message: 'Assistant route not found',
    });
  });
});

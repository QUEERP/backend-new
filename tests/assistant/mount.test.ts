import { createRequire } from 'node:module';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const appPath = require.resolve('../../src/app.js');

const ENV_KEYS = [
  'ASSISTANT_ENABLED',
  'QUEERP_API_URL',
  'DATABASE_URL',
  'SESSION_SECRET',
  'ENCRYPTION_KEY',
  'LLM_PROVIDER',
  'GEMINI_API_KEY',
  'LLM_MODEL',
  'LLM_TIMEOUT_MS',
  'LLM_MAX_OUTPUT_TOKENS',
  'LLM_TEMPERATURE',
  'LLM_THINKING_LEVEL',
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) {
  savedEnv[key] = process.env[key];
}

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
}

function loadFreshApp() {
  delete require.cache[appPath];
  return require(appPath);
}

describe('QueERP app.js /api/assistant feature-flag mount', () => {
  afterEach(() => {
    restoreEnv();
    delete require.cache[appPath];
  });

  it('starts QueERP normally and returns 503 when ASSISTANT_ENABLED is unset and assistant env vars are absent', async () => {
    for (const key of ENV_KEYS) {
      delete process.env[key];
    }

    const app = loadFreshApp();
    const rootRes = await request(app).get('/');
    expect(rootRes.status).toBe(200);

    const healthRes = await request(app).get('/api/assistant/health');
    expect(healthRes.status).toBe(503);
    expect(healthRes.body).toEqual({
      success: false,
      message: 'AI Assistant is disabled.',
    });
  }, 45000);

  it('does not crash QueERP and returns 503 when ASSISTANT_ENABLED=true but assistant env vars are missing', async () => {
    for (const key of ENV_KEYS) {
      delete process.env[key];
    }
    process.env.ASSISTANT_ENABLED = 'true';

    const app = loadFreshApp();
    const rootRes = await request(app).get('/');
    expect(rootRes.status).toBe(200);

    const healthRes = await request(app).get('/api/assistant/health');
    expect(healthRes.status).toBe(503);
    expect(healthRes.body.success).toBe(false);
  });

  it('mounts /api/assistant/health when ASSISTANT_ENABLED=true and valid assistant env vars are set', async () => {
    process.env.ASSISTANT_ENABLED = 'true';
    process.env.QUEERP_API_URL = 'http://localhost:5002';
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/queerp';
    process.env.SESSION_SECRET = 'a'.repeat(32);
    process.env.ENCRYPTION_KEY = 'b'.repeat(64);
    process.env.GEMINI_API_KEY = 'test-key-placeholder';
    process.env.LLM_MODEL = 'gemini-2.5-flash';

    const app = loadFreshApp();
    const healthRes = await request(app).get('/api/assistant/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.ok).toBe(true);
    expect(healthRes.body.service).toBe('queerp-assistant-api');
  });
});

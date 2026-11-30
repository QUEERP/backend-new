import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import type {
  AssistantDatabaseClient,
  AssistantSessionRecord,
} from '../../src/assistant/lib/prisma';
import { createAssistantRouter } from '../../src/assistant/routes/assistantRouter';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const apiUrl = process.env.QUEERP_API_URL?.trim();
const testEmail = process.env.TEST_QUEERP_EMAIL?.trim();
const testPassword = process.env.TEST_QUEERP_PASSWORD?.trim();
const targetBusinessName = process.env.TEST_QUEERP_BUSINESS_NAME?.trim() || 'testing';

const hasLiveConfig = Boolean(apiUrl && testEmail && testPassword);
if (!hasLiveConfig) {
  console.info(
    '[authLive.contract.test] Skipping live Step 2C auth test: set QUEERP_API_URL, TEST_QUEERP_EMAIL, and TEST_QUEERP_PASSWORD in backend/.env.',
  );
}

function createMemorySessionDb(): AssistantDatabaseClient {
  const rows = new Map<string, AssistantSessionRecord>();
  return {
    assistantSession: {
      async create({ data }) {
        const now = new Date();
        const rec: AssistantSessionRecord = {
          id: data.id,
          userId: data.userId,
          businessId: data.businessId,
          encryptedToken: data.encryptedToken,
          employeeId: data.employeeId,
          expiresAt: data.expiresAt,
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        rows.set(rec.id, rec);
        return rec;
      },
      async findUnique({ where }) {
        return rows.get(where.id) ?? null;
      },
      async update({ where, data }) {
        const cur = rows.get(where.id)!;
        const next = { ...cur, ...data, updatedAt: new Date() };
        rows.set(next.id, next);
        return next;
      },
      async updateMany({ where, data }) {
        const cur = rows.get(where.id);
        if (!cur || (where.revokedAt === null && cur.revokedAt !== null)) {
          return { count: 0 };
        }
        rows.set(cur.id, { ...cur, ...data, updatedAt: new Date() });
        return { count: 1 };
      },
    },
  };
}

const describeLive = hasLiveConfig ? describe : describe.skip;

describeLive('Step 2C Live Auth + Business Pick + /auth/me (read-only except login)', () => {
  it('logs in as Owner, selects "testing", verifies /auth/me + assistant-context, and logs out', async () => {
    const env = parseAssistantEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      QUEERP_API_URL: apiUrl!,
      DATABASE_URL: process.env.DATABASE_URL || 'postgresql://unused:unused@localhost:5432/unused',
      SESSION_SECRET: 's'.repeat(32),
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-placeholder',
      LLM_MODEL: 'gemini-2.5-flash',
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env, db: createMemorySessionDb() }));
    const agent = request.agent(app);

    const loginRes = await agent
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: testEmail!, password: testPassword! });

    expect(loginRes.status).toBe(200);
    const businesses = loginRes.body.businesses as Array<{ id: string; name: string }>;
    const testingBiz = businesses.find(
      (b) => b.name.toLowerCase() === targetBusinessName.toLowerCase(),
    );
    expect(testingBiz).toBeDefined();

    const switchRes = await agent
      .post('/api/assistant/session/business')
      .set('X-Assistant-Request', '1')
      .send({ businessId: testingBiz!.id });
    expect(switchRes.status).toBe(200);

    const meRes = await agent.get('/api/assistant/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.assistantEnabledForBusiness).toBe(true);
    expect(meRes.body.isOwner).toBe(true);
    expect(meRes.body.allowedModules).toContain('ai_assistant');
    expect(meRes.body.business.subscription.isActive).toBe(true);

    const logoutRes = await agent
      .post('/api/assistant/auth/logout')
      .set('X-Assistant-Request', '1')
      .send({});
    expect(logoutRes.status).toBe(200);

    const afterLogout = await agent.get('/api/assistant/auth/me');
    expect(afterLogout.status).toBe(401);
  }, 60_000);
});

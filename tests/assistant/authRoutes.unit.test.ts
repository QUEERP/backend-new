import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import { decryptToken } from '../../src/assistant/lib/crypto';
import type {
  AssistantDatabaseClient,
  AssistantSessionRecord,
} from '../../src/assistant/lib/prisma';
import { createEntitlementMiddleware } from '../../src/assistant/middleware/entitlementMiddleware';
import { QueerpClient, QueerpClientError } from '../../src/assistant/queerp-client';
import { createAssistantRouter } from '../../src/assistant/routes/assistantRouter';
import { createLoginRateLimiter } from '../../src/assistant/security/rateLimiter';

const ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function makeEnv(nodeEnv: 'test' | 'production' = 'test') {
  return parseAssistantEnv({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: 'silent',
    QUEERP_API_URL: 'http://queerp.local',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/queerp',
    SESSION_SECRET: 's'.repeat(32),
    ENCRYPTION_KEY,
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-key',
    LLM_MODEL: 'gemini-2.5-flash',
  });
}

function makeFakeJwt(expOffsetSec = 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expOffsetSec;
  const payload = Buffer.from(JSON.stringify({ userId: 'u-1', exp })).toString('base64url');
  return `${header}.${payload}.fakesig`;
}

function createInMemoryDb() {
  const rows = new Map<string, AssistantSessionRecord>();
  const db: AssistantDatabaseClient = {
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
        const cur = rows.get(where.id);
        if (!cur) throw new Error('Not found');
        const next: AssistantSessionRecord = { ...cur, ...data, updatedAt: new Date() };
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
  return { db, rows };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Step 2C Auth Routes, Session Security & Middleware', () => {
  it('rejects cross-origin POST without X-Assistant-Request and rejects foreign Origin', async () => {
    const { db } = createInMemoryDb();
    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db }));

    const noHeader = await request(app)
      .post('/api/assistant/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'a@b.com', password: 'pw' });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.code).toBe('CSRF_REJECTED');

    const badOriginWithHeader = await request(app)
      .post('/api/assistant/auth/login')
      .set('Origin', 'https://evil.example')
      .set('X-Assistant-Request', '1')
      .send({ email: 'a@b.com', password: 'pw' });
    expect(badOriginWithHeader.status).toBe(403);
    expect(badOriginWithHeader.body.code).toBe('CSRF_REJECTED');
  });

  it('enforces login rate limiting per IP and per email', async () => {
    const { db } = createInMemoryDb();
    const limiter = createLoginRateLimiter({ maxPerIp: 5, maxPerEmail: 2, windowMs: 60_000 });
    const queerpClient = new QueerpClient({
      baseUrl: 'http://queerp.local',
      maxGetRetries: 0,
      fetchImpl: (async () =>
        jsonResp(
          { success: false, message: 'Invalid credentials' },
          401,
        )) as unknown as typeof fetch,
    });

    const app = express();
    app.use(
      '/api/assistant',
      createAssistantRouter({ env: makeEnv(), db, queerpClient, loginRateLimiter: limiter }),
    );

    await request(app)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'victim@test.com', password: 'bad' });
    await request(app)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'Victim@Test.com', password: 'bad' });

    const thirdSameEmail = await request(app)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'victim@test.com', password: 'bad' });
    expect(thirdSameEmail.status).toBe(429);
    expect(thirdSameEmail.headers['retry-after']).toBeDefined();
  });

  it('creates encrypted AssistantSession + httpOnly SameSite=Lax cookie, never leaks token, and revokes on 401 or logout', async () => {
    const { db, rows } = createInMemoryDb();
    const jwt = makeFakeJwt(1800);
    let contextCalls = 0;
    let simulateUpstream401 = false;
    let allocatedModules = ['sales', 'ai_assistant'];

    const queerpClient = new QueerpClient({
      baseUrl: 'http://queerp.local',
      maxGetRetries: 0,
      fetchImpl: (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.endsWith('/api/auth/login')) {
          return jsonResp({
            success: true,
            token: jwt,
            employeeId: 'emp-7',
            activeBusinessId: 'biz-1',
            businesses: [{ id: 'bu-1', userId: 'u-1', businessId: 'biz-1', roleId: 'r-1' }],
            user: { id: 'u-1', name: 'Owner', email: 'owner@test.com', role: 'USER' },
          });
        }
        if (u.endsWith('/api/business/')) {
          return jsonResp({
            success: true,
            user: { id: 'u-1', name: 'Owner', email: 'owner@test.com' },
            ownedBusinesses: [
              { id: 'biz-1', name: 'Testing Biz', isActive: true, allocatedModules },
              { id: 'biz-2', name: 'Second Biz', isActive: true, allocatedModules: ['sales'] },
            ],
            memberBusinesses: [],
          });
        }
        if (u.includes('/assistant-context')) {
          contextCalls += 1;
          if (simulateUpstream401) {
            return jsonResp({ success: false, message: 'Token expired' }, 401);
          }
          const bizId = u.includes('biz-2') ? 'biz-2' : 'biz-1';
          return jsonResp({
            success: true,
            data: {
              business: {
                id: bizId,
                name: bizId === 'biz-2' ? 'Second Biz' : 'Testing Biz',
                ownerId: 'u-1',
                isActive: true,
                allocatedModules: bizId === 'biz-2' ? ['sales'] : allocatedModules,
              },
              subscription: { status: 'ACTIVE', expiresAt: '2026-12-31T00:00:00Z', isActive: true },
              user: {
                id: 'u-1',
                isOwner: true,
                role: { id: 'r-1', name: 'Admin' },
                permissions: [],
              },
            },
          });
        }
        if (u.endsWith('/api/auth/me')) {
          return jsonResp({
            success: true,
            data: { id: 'u-1', name: 'Owner', email: 'owner@test.com', role: 'USER' },
          });
        }
        return jsonResp({ success: false, message: 'Not found' }, 404);
      }) as unknown as typeof fetch,
    });

    const prodApp = express();
    prodApp.use(
      '/api/assistant',
      createAssistantRouter({ env: makeEnv('production'), db, queerpClient }),
    );
    const prodLoginRes = await request(prodApp)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'owner@test.com', password: 'super-secret-password' });
    expect(prodLoginRes.status).toBe(200);
    const prodCookie = prodLoginRes.headers['set-cookie']?.[0] ?? '';
    expect(prodCookie).toContain('HttpOnly');
    expect(prodCookie).toContain('SameSite=Lax');
    expect(prodCookie).toContain('Secure');
    expect(prodCookie).toContain('Path=/api/assistant');
    expect(prodCookie).not.toContain(jwt);

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv('test'), db, queerpClient }));

    const agent = request.agent(app);
    const loginRes = await agent
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'owner@test.com', password: 'super-secret-password' });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.assistantEnabledForBusiness).toBe(true);
    expect(JSON.stringify(loginRes.body)).not.toContain(jwt);
    expect(JSON.stringify(loginRes.body)).not.toContain('super-secret-password');

    const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/api/assistant');
    expect(setCookie).not.toContain(jwt);

    expect(rows.size).toBe(2);
    const stored = Array.from(rows.values())[1]!;
    expect(stored.encryptedToken).not.toContain(jwt);
    expect(decryptToken(stored.encryptedToken, ENCRYPTION_KEY)).toBe(jwt);
    expect(stored.employeeId).toBe('emp-7');
    expect(stored.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 1805 * 1000);

    // Every GET /auth/me calls assistant-context fresh (entitlement never cached)
    const me1 = await agent.get('/api/assistant/auth/me');
    expect(me1.status).toBe(200);
    expect(me1.body).toEqual({
      assistantEnabledForBusiness: true,
      isOwner: true,
      user: {
        id: 'u-1',
        name: 'Owner',
        email: 'owner@test.com',
        role: { id: 'r-1', name: 'Admin' },
        hasEmployeeProfile: true,
      },
      business: {
        id: 'biz-1',
        name: 'Testing Biz',
        isActive: true,
        subscription: { status: 'ACTIVE', expiresAt: '2026-12-31T00:00:00Z', isActive: true },
      },
      allowedModules: ['sales', 'ai_assistant'],
    });

    // Switch to business without ai_assistant reflects assistantEnabledForBusiness: false
    const sw = await agent
      .post('/api/assistant/session/business')
      .set('X-Assistant-Request', '1')
      .send({ businessId: 'biz-2' });
    expect(sw.status).toBe(200);
    expect(sw.body.assistantEnabledForBusiness).toBe(false);

    // Removing ai_assistant upstream reflects immediately on next /auth/me
    allocatedModules = ['sales'];
    const callsBefore = contextCalls;
    const me2 = await agent.get('/api/assistant/auth/me');
    expect(me2.status).toBe(200);
    expect(me2.body.assistantEnabledForBusiness).toBe(false);
    expect(contextCalls).toBeGreaterThan(callsBefore);

    // 401 mid-session revokes session row
    simulateUpstream401 = true;
    const me401 = await agent.get('/api/assistant/auth/me');
    expect(me401.status).toBe(401);
    expect(rows.get(stored.id)?.revokedAt).not.toBeNull();
  });

  it('handles 403 assistant-context (subscription inactive), zero-permission user, Layer 1 entitlement guard, and logout', async () => {
    const { db, rows } = createInMemoryDb();
    const jwt = makeFakeJwt(3600);
    let contextStatus = 200;
    const allocatedModules = ['sales', 'ai_assistant'];

    const queerpClient = new QueerpClient({
      baseUrl: 'http://queerp.local',
      maxGetRetries: 0,
      fetchImpl: (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.endsWith('/api/auth/login')) {
          return jsonResp({
            success: true,
            token: jwt,
            employeeId: null,
            activeBusinessId: 'biz-1',
            businesses: [{ id: 'bu-1', userId: 'u-2', businessId: 'biz-1', roleId: 'r-2' }],
            user: { id: 'u-2', name: 'Member', email: 'member@test.com', role: 'USER' },
          });
        }
        if (u.endsWith('/api/business/')) {
          return jsonResp({
            success: true,
            user: { id: 'u-2', name: 'Member', email: 'member@test.com' },
            ownedBusinesses: [],
            memberBusinesses: [
              {
                role: { id: 'r-2', name: 'Viewer' },
                business: { id: 'biz-1', name: 'Testing Biz', isActive: true, allocatedModules },
              },
            ],
          });
        }
        if (u.includes('/assistant-context')) {
          if (contextStatus === 403) {
            return jsonResp({ success: false, message: 'Subscription inactive' }, 403);
          }
          return jsonResp({
            success: true,
            data: {
              business: {
                id: 'biz-1',
                name: 'Testing Biz',
                ownerId: 'owner-1',
                isActive: true,
                allocatedModules,
              },
              subscription: { status: 'ACTIVE', expiresAt: null, isActive: true },
              user: {
                id: 'u-2',
                isOwner: false,
                role: { id: 'r-2', name: 'Viewer' },
                permissions: [],
              },
            },
          });
        }
        if (u.endsWith('/api/auth/me')) {
          return jsonResp({
            success: true,
            data: { id: 'u-2', name: 'Member', email: 'member@test.com', role: 'USER' },
          });
        }
        return jsonResp({ success: false, message: 'Not found' }, 404);
      }) as unknown as typeof fetch,
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));

    const agent = request.agent(app);
    await agent
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'member@test.com', password: 'pw' });

    const meZero = await agent.get('/api/assistant/auth/me');
    expect(meZero.status).toBe(200);
    expect(meZero.body.isOwner).toBe(false);

    // 403 from QueERP assistant-context -> friendly unavailable message
    contextStatus = 403;
    const me403 = await agent.get('/api/assistant/auth/me');
    expect(me403.status).toBe(403);
    expect(me403.body.message).toBe('AI Assistant is not available for this user or business');

    // Layer 1 entitlement guard standalone check
    const guard = createEntitlementMiddleware();
    const resMock = {
      statusCode: 200,
      payload: null as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.payload = body;
        return this;
      },
    };
    const nextSpy = vi.fn();
    await guard(
      {
        assistantContext: {
          business: {
            id: 'b',
            name: 'B',
            ownerId: 'o',
            isActive: true,
            allocatedModules: ['sales'],
          },
          subscription: { status: 'ACTIVE', expiresAt: null, isActive: true },
          user: { id: 'u', isOwner: false, role: null, permissions: [] },
        },
      } as unknown as express.Request,
      resMock as unknown as express.Response,
      nextSpy,
    );
    expect(resMock.statusCode).toBe(403);
    expect(nextSpy).not.toHaveBeenCalled();

    // Logout revokes session
    const logoutRes = await agent
      .post('/api/assistant/auth/logout')
      .set('X-Assistant-Request', '1')
      .send({});
    expect(logoutRes.status).toBe(200);
    const sid = Array.from(rows.keys())[0]!;
    expect(rows.get(sid)?.revokedAt).not.toBeNull();
  });

  it('returns QueerpClientError status 403 for inactive user at login', async () => {
    const { db } = createInMemoryDb();
    const queerpClient = {
      login: vi.fn(async () => {
        throw new QueerpClientError({
          status: 403,
          code: 'FORBIDDEN',
          message: 'Account is inactive',
        });
      }),
    } as unknown as QueerpClient;

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));

    const res = await request(app)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'inactive@test.com', password: 'pw' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('USER_INACTIVE');
  });
});

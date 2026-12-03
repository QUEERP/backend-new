import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  assertCanUse,
  buildPermissionMirror,
  PermissionDeniedError,
} from '../../src/assistant/auth/permissionMirror';
import { ASSISTANT_SESSION_COOKIE_NAME } from '../../src/assistant/auth/cookies';
import { parseAssistantEnv } from '../../src/assistant/config/env';
import { encryptToken } from '../../src/assistant/lib/crypto';
import type {
  AssistantDatabaseClient,
  AssistantSessionRecord,
} from '../../src/assistant/lib/prisma';
import {
  ASSISTANT_UNAVAILABLE_MESSAGE,
  createAssistantAuthMiddleware,
} from '../../src/assistant/middleware/authMiddleware';
import { createEntitlementMiddleware } from '../../src/assistant/middleware/entitlementMiddleware';
import { QueerpClient } from '../../src/assistant/queerp-client';
import { createAssistantRouter } from '../../src/assistant/routes/assistantRouter';

const ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function makeEnv() {
  return parseAssistantEnv({
    NODE_ENV: 'test',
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

function makeFakeJwt(expOffsetSec: number): string {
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
        if (!cur) throw new Error('Session not found');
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

describe('F03-06 Auth error states, expiry, entitlement & zero-permission checks', () => {
  it('a) login with invalid credentials returns 401 INVALID_CREDENTIALS and creates no session or cookie', async () => {
    const { db, rows } = createInMemoryDb();
    const secretPassword = 'wrong-secret-password-123';
    const queerpClient = new QueerpClient({
      baseUrl: 'http://queerp.local',
      maxGetRetries: 0,
      fetchImpl: (async () =>
        jsonResp(
          { success: false, message: 'Invalid email or password' },
          401,
        )) as unknown as typeof fetch,
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));

    const res = await request(app)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'owner@test.com', password: secretPassword });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.message).toBe('Invalid email or password');
    expect(rows.size).toBe(0);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(secretPassword);
  });

  it('b) login whose QueERP token is already expired is rejected with a clear message and stores no session', async () => {
    const { db, rows } = createInMemoryDb();
    const expiredJwt = makeFakeJwt(-600);
    const password = 'valid-password-999';

    const queerpClient = new QueerpClient({
      baseUrl: 'http://queerp.local',
      maxGetRetries: 0,
      fetchImpl: (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.endsWith('/api/auth/login')) {
          return jsonResp({
            success: true,
            token: expiredJwt,
            employeeId: null,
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
              {
                id: 'biz-1',
                name: 'Testing Biz',
                isActive: true,
                allocatedModules: ['ai_assistant'],
              },
            ],
            memberBusinesses: [],
          });
        }
        return jsonResp({ success: false, message: 'Not found' }, 404);
      }) as unknown as typeof fetch,
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));

    const res = await request(app)
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'owner@test.com', password });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('SESSION_EXPIRED');
    expect(res.body.message).toMatch(/already expired/i);
    expect(rows.size).toBe(0);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(expiredJwt);
    expect(JSON.stringify(res.body)).not.toContain(password);
  });

  it('c) stored session whose expiresAt has passed is revoked on load and returns 401', async () => {
    const { db, rows } = createInMemoryDb();
    const jwt = makeFakeJwt(3600);
    const sid = 'expired-stored-session-id';
    const pastDate = new Date(Date.now() - 60_000);

    rows.set(sid, {
      id: sid,
      userId: 'u-1',
      businessId: 'biz-1',
      encryptedToken: encryptToken(jwt, ENCRYPTION_KEY),
      employeeId: null,
      expiresAt: pastDate,
      revokedAt: null,
      createdAt: new Date(Date.now() - 120_000),
      updatedAt: new Date(Date.now() - 120_000),
    });

    const fetchSpy = vi.fn();
    const queerpClient = new QueerpClient({
      baseUrl: 'http://queerp.local',
      maxGetRetries: 0,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));

    const res = await request(app)
      .get('/api/assistant/auth/me')
      .set('Cookie', `${ASSISTANT_SESSION_COOKIE_NAME}=${sid}`);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('SESSION_EXPIRED');
    expect(rows.get(sid)?.revokedAt).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain(jwt);
  });

  it('d) inactive business (business.isActive false) gives 403 with a clear message from entitlement middleware', async () => {
    const guard = createEntitlementMiddleware();
    const resMock = {
      statusCode: 200,
      payload: null as Record<string, unknown> | null,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: Record<string, unknown>) {
        this.payload = body;
        return this;
      },
    };
    const nextSpy = vi.fn();

    await guard(
      {
        assistantContext: {
          business: {
            id: 'biz-inactive',
            name: 'Inactive Co',
            ownerId: 'u-1',
            isActive: false,
            allocatedModules: ['sales', 'ai_assistant'],
          },
          subscription: { status: 'ACTIVE', expiresAt: null, isActive: true },
          user: { id: 'u-1', isOwner: true, role: null, permissions: [] },
        },
      } as unknown as express.Request,
      resMock as unknown as express.Response,
      nextSpy,
    );

    expect(resMock.statusCode).toBe(403);
    expect(resMock.payload?.code).toBe('BUSINESS_INACTIVE');
    expect(resMock.payload?.message).toBe('Business is inactive.');
    expect(nextSpy).not.toHaveBeenCalled();
  });

  it('e) subscription not ACTIVE gives 403 SUBSCRIPTION_INACTIVE and 403 "Subscription inactive" from QueERP maps consistently', async () => {
    // 1. Entitlement middleware when subscription.isActive is false
    const guard = createEntitlementMiddleware();
    const resMock = {
      statusCode: 200,
      payload: null as Record<string, unknown> | null,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: Record<string, unknown>) {
        this.payload = body;
        return this;
      },
    };
    const nextSpy = vi.fn();

    await guard(
      {
        assistantContext: {
          business: {
            id: 'biz-1',
            name: 'Testing Biz',
            ownerId: 'u-1',
            isActive: true,
            allocatedModules: ['sales', 'ai_assistant'],
          },
          subscription: { status: 'EXPIRED', expiresAt: '2025-01-01T00:00:00Z', isActive: false },
          user: { id: 'u-1', isOwner: true, role: null, permissions: [] },
        },
      } as unknown as express.Request,
      resMock as unknown as express.Response,
      nextSpy,
    );

    expect(resMock.statusCode).toBe(403);
    expect(resMock.payload?.code).toBe('SUBSCRIPTION_INACTIVE');
    expect(resMock.payload?.message).toBe('Business subscription is not active.');
    expect(nextSpy).not.toHaveBeenCalled();

    // 2. QueERP returning 403 "Subscription inactive" on assistant-context -> friendly unavailable message on /auth/me & /session/business,
    //    and SUBSCRIPTION_INACTIVE on /auth/login
    const { db } = createInMemoryDb();
    const jwt = makeFakeJwt(3600);
    const password = 'owner-secret-password';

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
            businesses: [{ id: 'bu-1', userId: 'u-1', businessId: 'biz-1', roleId: 'r-1' }],
            user: { id: 'u-1', name: 'Owner', email: 'owner@test.com', role: 'USER' },
          });
        }
        if (u.endsWith('/api/business/')) {
          return jsonResp({
            success: true,
            user: { id: 'u-1', name: 'Owner', email: 'owner@test.com' },
            ownedBusinesses: [
              {
                id: 'biz-1',
                name: 'Testing Biz',
                isActive: true,
                allocatedModules: ['ai_assistant'],
              },
            ],
            memberBusinesses: [],
          });
        }
        if (u.includes('/assistant-context')) {
          return jsonResp({ success: false, message: 'Subscription inactive' }, 403);
        }
        return jsonResp({ success: false, message: 'Not found' }, 404);
      }) as unknown as typeof fetch,
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));
    const agent = request.agent(app);

    const loginRes = await agent
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'owner@test.com', password });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.assistantEnabledForBusiness).toBe(false);
    expect(loginRes.body.reasonCode).toBe('SUBSCRIPTION_INACTIVE');
    expect(loginRes.body.reasonMessage).toBe('Subscription inactive');
    expect(JSON.stringify(loginRes.body)).not.toContain(jwt);
    expect(JSON.stringify(loginRes.body)).not.toContain(password);

    const meRes = await agent.get('/api/assistant/auth/me');
    expect(meRes.status).toBe(403);
    expect(meRes.body.code).toBe('ASSISTANT_UNAVAILABLE');
    expect(meRes.body.message).toBe(ASSISTANT_UNAVAILABLE_MESSAGE);

    const switchRes = await agent
      .post('/api/assistant/session/business')
      .set('X-Assistant-Request', '1')
      .send({ businessId: 'biz-1' });
    expect(switchRes.status).toBe(403);
    expect(switchRes.body.code).toBe('ASSISTANT_UNAVAILABLE');
    expect(switchRes.body.message).toBe(ASSISTANT_UNAVAILABLE_MESSAGE);
  });

  it('f) zero-permission user gets 200 on /auth/me, and assertCanUse denies tool access with 403 "You need Customer:read"', async () => {
    const { db } = createInMemoryDb();
    const jwt = makeFakeJwt(3600);
    const password = 'zero-perm-password';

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
            businesses: [{ id: 'bu-1', userId: 'u-zero', businessId: 'biz-1', roleId: 'r-view' }],
            user: { id: 'u-zero', name: 'Zero User', email: 'zero@test.com', role: 'USER' },
          });
        }
        if (u.endsWith('/api/business/')) {
          return jsonResp({
            success: true,
            user: { id: 'u-zero', name: 'Zero User', email: 'zero@test.com' },
            ownedBusinesses: [],
            memberBusinesses: [
              {
                role: { id: 'r-view', name: 'Member' },
                business: {
                  id: 'biz-1',
                  name: 'Testing Biz',
                  isActive: true,
                  allocatedModules: ['sales', 'ai_assistant'],
                },
              },
            ],
          });
        }
        if (u.includes('/assistant-context')) {
          return jsonResp({
            success: true,
            data: {
              business: {
                id: 'biz-1',
                name: 'Testing Biz',
                ownerId: 'owner-1',
                isActive: true,
                allocatedModules: ['sales', 'ai_assistant'],
              },
              subscription: { status: 'ACTIVE', expiresAt: null, isActive: true },
              user: {
                id: 'u-zero',
                isOwner: false,
                role: { id: 'r-view', name: 'Member' },
                permissions: [],
              },
            },
          });
        }
        if (u.endsWith('/api/auth/me')) {
          return jsonResp({
            success: true,
            data: { id: 'u-zero', name: 'Zero User', email: 'zero@test.com', role: 'USER' },
          });
        }
        return jsonResp({ success: false, message: 'Not found' }, 404);
      }) as unknown as typeof fetch,
    });

    const app = express();
    app.use('/api/assistant', createAssistantRouter({ env: makeEnv(), db, queerpClient }));
    const agent = request.agent(app);

    const loginRes = await agent
      .post('/api/assistant/auth/login')
      .set('X-Assistant-Request', '1')
      .send({ email: 'zero@test.com', password });
    expect(loginRes.status).toBe(200);
    expect(JSON.stringify(loginRes.body)).not.toContain(jwt);
    expect(JSON.stringify(loginRes.body)).not.toContain(password);

    const meRes = await agent.get('/api/assistant/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.isOwner).toBe(false);
    expect(JSON.stringify(meRes.body)).not.toContain(jwt);

    const mirror = buildPermissionMirror({
      business: {
        id: 'biz-1',
        name: 'Testing Biz',
        ownerId: 'owner-1',
        isActive: true,
        allocatedModules: ['sales', 'ai_assistant'],
      },
      subscription: { status: 'ACTIVE', expiresAt: null, isActive: true },
      user: {
        id: 'u-zero',
        isOwner: false,
        role: { id: 'r-view', name: 'Member' },
        permissions: [],
      },
    });

    let thrown: unknown;
    try {
      assertCanUse(mirror, 'Customer', 'read');
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(PermissionDeniedError);
    const permErr = thrown as PermissionDeniedError;
    expect(permErr.status).toBe(403);
    expect(permErr.code).toBe('PERMISSION_DENIED');
    expect(permErr.message).toBe('You need Customer:read');
    expect(permErr.message).not.toContain(jwt);
    expect(permErr.message).not.toContain(password);

    // Also verify Express error-handling mapping on a middleware-guarded tool route
    const authMw = createAssistantAuthMiddleware({
      sessionService: {
        loadActiveSession: async () => ({
          id: 's-zero',
          userId: 'u-zero',
          businessId: 'biz-1',
          employeeId: null,
          expiresAt: new Date(Date.now() + 60_000),
          decryptedToken: jwt,
        }),
      } as never,
      queerpClient,
      permissionCache: { resolve: () => mirror } as never,
      nodeEnv: 'test',
    });

    const toolApp = express();
    toolApp.use(express.json());
    toolApp.use((req, _res, next) => {
      req.cookies = { [ASSISTANT_SESSION_COOKIE_NAME]: 's-zero' };
      next();
    });
    toolApp.get('/tool-check', authMw, (req, res) => {
      assertCanUse(req.permissionMirror!, 'Customer', 'read');
      res.json({ ok: true });
    });
    toolApp.use(
      (
        err: Error & { status?: number },
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(err.status ?? 500).json({ success: false, message: err.message });
      },
    );

    const toolRes = await request(toolApp).get('/tool-check');
    expect(toolRes.status).toBe(403);
    expect(toolRes.body.message).toBe('You need Customer:read');
    expect(JSON.stringify(toolRes.body)).not.toContain(jwt);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { QueerpClient, QueerpClientError } from '../../src/assistant/queerp-client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('QueerpClient (unit)', () => {
  it('only exposes login() as a POST endpoint and exposes read-only GET methods otherwise', () => {
    const protoMethods = Object.getOwnPropertyNames(QueerpClient.prototype).filter(
      (name) => name !== 'constructor' && !name.startsWith('execute') && !name.startsWith('send'),
    );
    const forbiddenWritePrefixes = [
      'create',
      'update',
      'delete',
      'post',
      'put',
      'patch',
      'approve',
      'reject',
      'record',
      'convert',
    ];
    for (const method of protoMethods) {
      if (method === 'login') continue;
      for (const prefix of forbiddenWritePrefixes) {
        expect(method.toLowerCase().startsWith(prefix)).toBe(false);
      }
    }
  });

  it('sends Authorization Bearer token and x-business-id header on business-scoped GET calls', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(String(input)).toBe('http://queerp.local/api/purchase/vendors?page=1&limit=5');
      expect(init?.method).toBe('GET');
      expect(headers['Authorization']).toBe('Bearer user-jwt-token');
      expect(headers['x-business-id']).toBe('biz-123');
      return jsonResponse({
        success: true,
        vendors: [{ id: 'v1', name: 'Acme Supply', extraServerField: 'tolerated' }],
        total: 1,
        page: 1,
        limit: 5,
        totalPages: 1,
      });
    });

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local/',
      fetchImpl: fetchMock as unknown as typeof fetch,
      retryDelayMs: 0,
    });

    const result = await client.listVendors(
      { token: 'user-jwt-token', businessId: 'biz-123' },
      { page: 1, limit: 5 },
    );

    expect(result.vendors).toHaveLength(1);
    expect(result.vendors[0]?.name).toBe('Acme Supply');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries transient 503 failures on GET requests up to maxGetRetries', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls < 3) {
        return jsonResponse({ success: false, message: 'Service Unavailable' }, 503);
      }
      return jsonResponse({
        success: true,
        warehouses: [{ id: 'w1', name: 'Main Warehouse', isActive: true }],
      });
    });

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxGetRetries: 2,
      retryDelayMs: 0,
    });

    const res = await client.listWarehouses({ token: 'jwt', businessId: 'biz-1' });
    expect(res.warehouses[0]?.name).toBe('Main Warehouse');
    expect(calls).toBe(3);
  });

  it('NEVER retries POST /api/auth/login even on 503', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ success: false, message: 'Temporary server error' }, 503),
    );

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxGetRetries: 2,
      retryDelayMs: 0,
    });

    await expect(
      client.login({ email: 'user@example.com', password: 'secret' }),
    ).rejects.toMatchObject({
      name: 'QueerpClientError',
      status: 503,
      code: 'SERVER_ERROR',
      retryable: false,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [422, 'VALIDATION_ERROR'],
    [500, 'SERVER_ERROR'],
  ] as const)(
    'normalizes HTTP %i to error code %s without retrying non-5xx',
    async (status, expectedCode) => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ success: false, message: `Error ${status}` }, status),
      );

      const client = new QueerpClient({
        baseUrl: 'http://queerp.local',
        fetchImpl: fetchMock as unknown as typeof fetch,
        maxGetRetries: status >= 500 ? 0 : 2,
        retryDelayMs: 0,
      });

      try {
        await client.getMe('bad-token');
        expect.unreachable('Expected QueerpClientError');
      } catch (err) {
        expect(err).toBeInstanceOf(QueerpClientError);
        const qErr = err as QueerpClientError;
        expect(qErr.status).toBe(status);
        expect(qErr.code).toBe(expectedCode);
        expect(qErr.message).toBe(`Error ${status}`);
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('aborts and returns TIMEOUT when request exceeds timeoutMs', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    });

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local',
      fetchImpl: fetchMock as unknown as typeof fetch,
      timeoutMs: 15,
      maxGetRetries: 0,
    });

    await expect(client.getMe('jwt')).rejects.toMatchObject({
      name: 'QueerpClientError',
      status: 504,
      code: 'TIMEOUT',
    });
  });

  it('throws SCHEMA_MISMATCH when response payload breaks the Zod schema and logs endpoint + fieldPaths only', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { success: true, data: { unexpectedShape: true, secretEmail: 'pii@test.com' } },
        200,
      ),
    );
    const loggerMock = {
      error: vi.fn(),
      warn: vi.fn(),
    };

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxGetRetries: 0,
      logger: loggerMock as unknown as NonNullable<
        ConstructorParameters<typeof QueerpClient>[0]['logger']
      >,
    });

    await expect(client.listInvoices({ token: 'jwt', businessId: 'biz-1' })).rejects.toMatchObject({
      name: 'QueerpClientError',
      code: 'SCHEMA_MISMATCH',
      details: { endpoint: '/api/invoices', fieldPaths: ['data'] },
    });

    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    const loggedMeta = loggerMock.error.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(loggedMeta).toEqual({
      method: 'GET',
      endpoint: '/api/invoices',
      fieldPaths: ['data'],
    });
    expect(JSON.stringify(loggedMeta)).not.toContain('pii@test.com');
  });

  it('parses login response including top-level employeeId and wrapped successResponse endpoints', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse({
          success: true,
          token: 'signed-jwt',
          employeeId: 'emp-42',
          activeBusinessId: 'biz-1',
          businesses: [{ id: 'bu-1', userId: 'u-1', businessId: 'biz-1', roleId: 'r-1' }],
          user: { id: 'u-1', name: 'Tester', email: 't@example.com', role: 'USER' },
        });
      }
      if (url.endsWith('/api/salesorder')) {
        return jsonResponse({
          success: true,
          message: 'Sales Orders fetched successfully',
          data: [{ id: 'so-1', orderNumber: 'SO-001', status: 'CONFIRMED', grandTotal: '250.00' }],
        });
      }
      return jsonResponse({ success: false, message: 'Unexpected URL' }, 404);
    });

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxGetRetries: 0,
    });

    const login = await client.login({ email: 't@example.com', password: 'pw' });
    expect(login.employeeId).toBe('emp-42');

    const orders = await client.listSalesOrders({ token: login.token, businessId: 'biz-1' });
    expect(orders.data[0]?.orderNumber).toBe('SO-001');
  });

  it('uses /api/user-management for getBusinessUsers and handles nested user/role and null maxUsers', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(String(input)).toBe('http://queerp.local/api/user-management?excludeAdmins=true');
      expect(headers['x-business-id']).toBe('biz-1');
      return jsonResponse({
        success: true,
        message: 'Users fetched successfully',
        data: [
          {
            id: 'bu-1',
            userId: 'u-1',
            businessId: 'biz-1',
            roleId: 'r-1',
            isActive: true,
            createdAt: '2026-11-01T00:00:00.000Z',
            user: { id: 'u-1', name: 'Alex', email: 'alex@example.com' },
            role: { id: 'r-1', name: 'Viewer', businessId: 'biz-1' },
            userPermissions: [],
          },
        ],
        meta: {
          planName: 'Unlimited',
          maxUsers: null,
          currentUsersCount: 1,
          canAddMore: true,
        },
      });
    });

    const client = new QueerpClient({
      baseUrl: 'http://queerp.local',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxGetRetries: 0,
    });

    const res = await client.getBusinessUsers(
      { token: 'jwt', businessId: 'biz-1' },
      { excludeAdmins: true },
    );
    expect(res.data[0]?.user.email).toBe('alex@example.com');
    expect(res.data[0]?.role?.name).toBe('Viewer');
    expect(res.meta?.maxUsers).toBeNull();
  });
});

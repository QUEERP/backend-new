import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAssistantPrisma,
  hasAssistantTables,
  type AssistantDatabaseClient,
} from '../../src/assistant/lib/prisma';
import { AssistantSessionService } from '../../src/assistant/auth/sessionService';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const databaseUrl = process.env.DATABASE_URL?.trim();
const encryptionKey =
  process.env.ENCRYPTION_KEY?.trim() ||
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

let db: AssistantDatabaseClient | null = null;
let tablesReady = false;

if (databaseUrl) {
  db = createAssistantPrisma(databaseUrl);
  tablesReady = await hasAssistantTables(db);
}

if (!tablesReady) {
  console.info(
    '[authSession.integration.test] Skipping assistant_sessions DB integration tests: assistant_sessions table does not exist yet (apply prisma/assistant_tables.sql first).',
  );
  if (db?.$disconnect) {
    await db.$disconnect();
  }
}

const describeDb = tablesReady ? describe : describe.skip;

describeDb('AssistantSession Prisma integration (real assistant_sessions table)', () => {
  let service: AssistantSessionService;

  beforeAll(() => {
    service = new AssistantSessionService(db!, encryptionKey);
  });

  afterAll(async () => {
    if (db?.$disconnect) {
      await db.$disconnect();
    }
  });

  it('persists, loads/decrypts, updates businessId, and revokes an AssistantSession row', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString('base64url');
    const fakeJwt = `${header}.${payload}.sig`;
    const userId = `it-user-${crypto.randomUUID()}`;

    const created = await service.createSession({
      userId,
      businessId: 'it-biz-1',
      token: fakeJwt,
      employeeId: null,
    });

    expect(created.encryptedToken).not.toContain(fakeJwt);

    const loaded = await service.loadActiveSession(created.id);
    expect(loaded?.decryptedToken).toBe(fakeJwt);

    await service.updateBusiness(created.id, 'it-biz-2');
    const updated = await service.loadActiveSession(created.id);
    expect(updated?.businessId).toBe('it-biz-2');

    await service.revokeSession(created.id);
    const revoked = await service.loadActiveSession(created.id);
    expect(revoked).toBeNull();
  });
});

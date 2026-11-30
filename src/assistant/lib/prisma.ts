import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

export interface AssistantSessionRecord {
  id: string;
  userId: string;
  businessId: string;
  encryptedToken: string;
  employeeId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AssistantSessionDelegate {
  create(args: {
    data: {
      id: string;
      userId: string;
      businessId: string;
      encryptedToken: string;
      employeeId: string | null;
      expiresAt: Date;
    };
  }): Promise<AssistantSessionRecord>;
  findUnique(args: { where: { id: string } }): Promise<AssistantSessionRecord | null>;
  update(args: {
    where: { id: string };
    data: Partial<
      Pick<AssistantSessionRecord, 'businessId' | 'revokedAt' | 'encryptedToken' | 'expiresAt'>
    >;
  }): Promise<AssistantSessionRecord>;
  updateMany(args: {
    where: { id: string; revokedAt?: null };
    data: Partial<Pick<AssistantSessionRecord, 'revokedAt'>>;
  }): Promise<{ count: number }>;
}

/**
 * Minimal structural interface for assistant DB access (allows clean in-memory mocking in tests).
 */
export interface AssistantDatabaseClient {
  assistantSession: AssistantSessionDelegate;
  $queryRawUnsafe?<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $disconnect?(): Promise<void>;
}

function shouldUseSsl(connectionString: string): boolean {
  if (/sslmode=disable/i.test(connectionString)) {
    return false;
  }
  return !/localhost|127\.0\.0\.1/i.test(connectionString) || /sslmode=/i.test(connectionString);
}

/**
 * Creates a standalone PrismaClient for the assistant module without importing from the rest of backend/src.
 */
export function createAssistantPrisma(databaseUrl: string): AssistantDatabaseClient {
  const pool = new Pool({
    connectionString: databaseUrl,
    ...(shouldUseSsl(databaseUrl) ? { ssl: { rejectUnauthorized: false } } : {}),
    max: 5,
  });

  const adapter = new PrismaPg(pool);
  return new PrismaClient({ adapter }) as unknown as AssistantDatabaseClient;
}

/**
 * Checks whether the `assistant_sessions` table exists in Postgres without throwing if absent.
 */
export async function hasAssistantTables(db: AssistantDatabaseClient): Promise<boolean> {
  if (!db.$queryRawUnsafe) {
    return false;
  }
  try {
    const rows = await db.$queryRawUnsafe<Array<{ reg: string | null }>>(
      "SELECT to_regclass('public.assistant_sessions')::text AS reg",
    );
    return Boolean(rows[0]?.reg);
  } catch {
    return false;
  }
}

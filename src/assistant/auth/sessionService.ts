import crypto from 'node:crypto';
import { decryptToken, encryptToken } from '../lib/crypto';
import type { AssistantDatabaseClient, AssistantSessionRecord } from '../lib/prisma';

const DEFAULT_FALLBACK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class ExpiredUpstreamTokenError extends Error {
  public readonly status = 401;
  public readonly code = 'SESSION_EXPIRED';

  constructor(message = 'Upstream QueERP token is already expired') {
    super(message);
    this.name = 'ExpiredUpstreamTokenError';
  }
}

export interface ActiveAssistantSession {
  id: string;
  userId: string;
  businessId: string;
  employeeId: string | null;
  expiresAt: Date;
  decryptedToken: string;
}

/**
 * Extracts `exp` (in ms) from an unverified JWT payload so the assistant session
 * lifetime never exceeds the upstream QueERP JWT lifetime (max 7d fallback per jwtUtils.js).
 */
export function resolveSessionExpiryFromJwt(token: string, nowMs = Date.now()): Date {
  const maxDefaultExpiryMs = nowMs + DEFAULT_FALLBACK_TTL_MS;
  const segments = token.split('.');
  if (segments.length === 3 && segments[1]) {
    try {
      const payloadJson = Buffer.from(segments[1], 'base64url').toString('utf8');
      const parsed = JSON.parse(payloadJson) as { exp?: unknown };
      if (typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)) {
        const jwtExpiryMs = parsed.exp * 1000;
        return new Date(Math.min(jwtExpiryMs, maxDefaultExpiryMs));
      }
    } catch {
      // Fall back to default max TTL if token payload cannot be decoded
    }
  }
  return new Date(maxDefaultExpiryMs);
}

export class AssistantSessionService {
  private readonly db: AssistantDatabaseClient;
  private readonly encryptionKeyHex: string;

  constructor(db: AssistantDatabaseClient, encryptionKeyHex: string) {
    this.db = db;
    this.encryptionKeyHex = encryptionKeyHex;
  }

  async createSession(params: {
    userId: string;
    businessId: string;
    token: string;
    employeeId: string | null;
    nowMs?: number;
  }): Promise<AssistantSessionRecord> {
    const nowMs = params.nowMs ?? Date.now();
    const expiresAt = resolveSessionExpiryFromJwt(params.token, nowMs);
    if (expiresAt.getTime() <= nowMs) {
      throw new ExpiredUpstreamTokenError();
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    const encryptedToken = encryptToken(params.token, this.encryptionKeyHex);

    return this.db.assistantSession.create({
      data: {
        id: sessionId,
        userId: params.userId,
        businessId: params.businessId,
        encryptedToken,
        employeeId: params.employeeId,
        expiresAt,
      },
    });
  }

  async loadActiveSession(
    sessionId: string,
    nowMs = Date.now(),
  ): Promise<ActiveAssistantSession | null> {
    if (!sessionId || typeof sessionId !== 'string') {
      return null;
    }

    const record = await this.db.assistantSession.findUnique({ where: { id: sessionId } });
    if (!record) {
      return null;
    }
    if (record.revokedAt !== null) {
      return null;
    }
    if (record.expiresAt.getTime() <= nowMs) {
      await this.revokeSession(record.id);
      return null;
    }

    try {
      const decryptedToken = decryptToken(record.encryptedToken, this.encryptionKeyHex);
      return {
        id: record.id,
        userId: record.userId,
        businessId: record.businessId,
        employeeId: record.employeeId,
        expiresAt: record.expiresAt,
        decryptedToken,
      };
    } catch {
      await this.revokeSession(record.id);
      return null;
    }
  }

  async updateBusiness(sessionId: string, businessId: string): Promise<AssistantSessionRecord> {
    return this.db.assistantSession.update({
      where: { id: sessionId },
      data: { businessId },
    });
  }

  async revokeSession(sessionId: string): Promise<void> {
    if (!sessionId) return;
    await this.db.assistantSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

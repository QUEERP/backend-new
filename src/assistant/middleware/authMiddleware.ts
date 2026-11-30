import type { NextFunction, Request, Response } from 'express';
import { ASSISTANT_SESSION_COOKIE_NAME, clearSessionCookie } from '../auth/cookies';
import {
  PermissionMirrorCache,
  type AssistantContextData,
  type PermissionMirror,
} from '../auth/permissionMirror';
import type { AssistantSessionService } from '../auth/sessionService';
import { QueerpClientError, type QueerpClient } from '../queerp-client';

/**
 * Decrypted QueERP JWT tokens stay strictly inside this module-private WeakMap keyed by Request,
 * so they can never leak into req serialization, logs, or model context.
 */
const requestTokenStore = new WeakMap<Request, string>();

export function getRequestQueerpToken(req: Request): string | undefined {
  return requestTokenStore.get(req);
}

export interface AssistantRequestSession {
  id: string;
  userId: string;
  businessId: string;
  employeeId: string | null;
  expiresAt: Date;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      assistantSession?: AssistantRequestSession;
      assistantContext?: AssistantContextData;
      permissionMirror?: PermissionMirror;
    }
  }
}

export interface AssistantAuthMiddlewareDeps {
  sessionService: AssistantSessionService;
  queerpClient: QueerpClient;
  permissionCache: PermissionMirrorCache;
  nodeEnv: 'development' | 'test' | 'production';
}

export const ASSISTANT_UNAVAILABLE_MESSAGE =
  'AI Assistant is not available for this user or business';

async function loadSessionIntoRequest(
  req: Request,
  res: Response,
  deps: Pick<AssistantAuthMiddlewareDeps, 'sessionService' | 'nodeEnv'>,
): Promise<boolean> {
  const cookieId = req.cookies?.[ASSISTANT_SESSION_COOKIE_NAME] as string | undefined;
  if (!cookieId) {
    res.status(401).json({
      success: false,
      code: 'SESSION_REQUIRED',
      message: 'Authentication required. Please sign in.',
    });
    return false;
  }

  const active = await deps.sessionService.loadActiveSession(cookieId);
  if (!active) {
    clearSessionCookie(res, deps.nodeEnv);
    res.status(401).json({
      success: false,
      code: 'SESSION_EXPIRED',
      message: 'Session expired. Please sign in again.',
    });
    return false;
  }

  requestTokenStore.set(req, active.decryptedToken);
  req.assistantSession = {
    id: active.id,
    userId: active.userId,
    businessId: active.businessId,
    employeeId: active.employeeId,
    expiresAt: active.expiresAt,
  };
  return true;
}

/**
 * Loads the session cookie + decrypts the stored QueERP JWT without calling business-scoped assistant-context.
 * Used for business-agnostic session endpoints (`/businesses`, `/session/business`).
 */
export function createSessionCookieMiddleware(
  deps: Pick<AssistantAuthMiddlewareDeps, 'sessionService' | 'nodeEnv'>,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ok = await loadSessionIntoRequest(req, res, deps);
      if (ok) {
        next();
      }
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Full request authentication middleware in exact required order:
 * 1. Read httpOnly session cookie
 * 2. Load AssistantSession row and decrypt QueERP JWT in memory
 * 3. Call GET /api/business/:id/assistant-context fresh on EVERY request (entitlement never cached)
 * 4. 401 revokes session; 403 returns friendly unavailable message; build PermissionMirror
 */
export function createAssistantAuthMiddleware(deps: AssistantAuthMiddlewareDeps) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ok = await loadSessionIntoRequest(req, res, deps);
      if (!ok || !req.assistantSession) {
        return;
      }

      const token = getRequestQueerpToken(req);
      if (!token) {
        res.status(401).json({
          success: false,
          code: 'SESSION_REQUIRED',
          message: 'Authentication required. Please sign in.',
        });
        return;
      }

      const contextRes = await deps.queerpClient.getAssistantContext({
        token,
        businessId: req.assistantSession.businessId,
      });

      req.assistantContext = contextRes.data;
      req.permissionMirror = deps.permissionCache.resolve(contextRes.data);
      next();
    } catch (err) {
      if (err instanceof QueerpClientError && err.status === 401 && req.assistantSession) {
        await deps.sessionService.revokeSession(req.assistantSession.id);
        deps.permissionCache.invalidate(
          req.assistantSession.userId,
          req.assistantSession.businessId,
        );
        clearSessionCookie(res, deps.nodeEnv);
        res.status(401).json({
          success: false,
          code: 'SESSION_EXPIRED',
          message: 'Session expired. Please sign in again.',
        });
        return;
      }

      if (err instanceof QueerpClientError && err.status === 403) {
        res.status(403).json({
          success: false,
          code: 'ASSISTANT_UNAVAILABLE',
          message: ASSISTANT_UNAVAILABLE_MESSAGE,
        });
        return;
      }

      next(err);
    }
  };
}

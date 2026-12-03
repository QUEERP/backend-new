import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import {
  ASSISTANT_SESSION_COOKIE_NAME,
  clearSessionCookie,
  setSessionCookie,
} from '../auth/cookies';
import type { AssistantContextData, PermissionMirrorCache } from '../auth/permissionMirror';
import { ExpiredUpstreamTokenError, type AssistantSessionService } from '../auth/sessionService';
import {
  ASSISTANT_UNAVAILABLE_MESSAGE,
  createAssistantAuthMiddleware,
  createSessionCookieMiddleware,
  getRequestQueerpToken,
} from '../middleware/authMiddleware';
import { isBusinessAssistantEnabled } from '../middleware/entitlementMiddleware';
import { QueerpClientError, type MyBusinessesResponse, type QueerpClient } from '../queerp-client';

const loginRequestSchema = z.object({
  email: z.string().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
  businessId: z.string().min(1).optional(),
  preferredBusinessId: z.string().min(1).optional(),
});

const switchBusinessSchema = z.object({
  businessId: z.string().min(1, 'businessId is required'),
});

export interface AssistantAuthRouterDeps {
  queerpClient: QueerpClient;
  sessionService: AssistantSessionService;
  permissionCache: PermissionMirrorCache;
  nodeEnv: 'development' | 'test' | 'production';
  csrfMiddleware: RequestHandler;
  loginRateLimiter: RequestHandler;
}

interface NormalizedBusinessOption {
  id: string;
  name: string;
  isActive: boolean;
  allocatedModules: string[];
  isOwner: boolean;
  roleName: string | null;
}

function normalizeUserBusinesses(
  data: MyBusinessesResponse,
  userId: string,
): NormalizedBusinessOption[] {
  const seen = new Map<string, NormalizedBusinessOption>();

  for (const b of data.ownedBusinesses) {
    seen.set(b.id, {
      id: b.id,
      name: b.name,
      isActive: b.isActive ?? true,
      allocatedModules: Array.isArray(b.allocatedModules) ? b.allocatedModules : [],
      isOwner: b.ownerId ? b.ownerId === userId : true,
      roleName: 'Owner',
    });
  }

  for (const m of data.memberBusinesses) {
    if (!seen.has(m.business.id)) {
      seen.set(m.business.id, {
        id: m.business.id,
        name: m.business.name,
        isActive: m.business.isActive ?? true,
        allocatedModules: Array.isArray(m.business.allocatedModules)
          ? m.business.allocatedModules
          : [],
        isOwner: false,
        roleName: m.role?.name ?? null,
      });
    }
  }

  return Array.from(seen.values());
}

function formatMePayload(
  ctx: AssistantContextData,
  userMeta: { name?: string | null; email?: string | null; employeeId: string | null },
) {
  const isOwner = Boolean(ctx.user.isOwner || ctx.business.ownerId === ctx.user.id);
  const assistantEnabledForBusiness = isBusinessAssistantEnabled(ctx);

  return {
    assistantEnabledForBusiness,
    isOwner,
    user: {
      id: ctx.user.id,
      name: userMeta.name ?? null,
      email: userMeta.email ?? null,
      role: ctx.user.role,
      hasEmployeeProfile: Boolean(userMeta.employeeId),
    },
    business: {
      id: ctx.business.id,
      name: ctx.business.name,
      isActive: ctx.business.isActive,
      subscription: {
        status: ctx.subscription.status ?? null,
        expiresAt: ctx.subscription.expiresAt ?? null,
        isActive: ctx.subscription.isActive,
      },
    },
    allowedModules: ctx.business.allocatedModules,
  };
}

export function createAssistantAuthRouter(deps: AssistantAuthRouterDeps): Router {
  const router = Router();
  const requireCookieOnly = createSessionCookieMiddleware({
    sessionService: deps.sessionService,
    nodeEnv: deps.nodeEnv,
  });
  const requireAuth = createAssistantAuthMiddleware({
    sessionService: deps.sessionService,
    queerpClient: deps.queerpClient,
    permissionCache: deps.permissionCache,
    nodeEnv: deps.nodeEnv,
  });

  router.post(
    '/auth/login',
    deps.csrfMiddleware,
    deps.loginRateLimiter,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = loginRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid login payload',
          });
          return;
        }

        const { email, password, businessId, preferredBusinessId } = parsed.data;
        let loginRes;
        try {
          loginRes = await deps.queerpClient.login({ email, password });
        } catch (err) {
          if (err instanceof QueerpClientError && (err.status === 401 || err.status === 403)) {
            res.status(err.status).json({
              success: false,
              code: err.status === 403 ? 'USER_INACTIVE' : 'INVALID_CREDENTIALS',
              message: err.message,
            });
            return;
          }
          throw err;
        }

        const userBusinessesRes = await deps.queerpClient.listMyBusinesses(loginRes.token);
        const businesses = normalizeUserBusinesses(userBusinessesRes, loginRes.user.id);
        if (businesses.length === 0) {
          res.status(403).json({
            success: false,
            code: 'NO_BUSINESS',
            message: 'No active business found for this account.',
          });
          return;
        }

        const candidateIds = [businessId, preferredBusinessId, loginRes.activeBusinessId].filter(
          (id): id is string => Boolean(id),
        );
        const matchedBusiness =
          candidateIds.map((id) => businesses.find((b) => b.id === id)).find(Boolean) ??
          businesses[0]!;

        if (businessId && matchedBusiness.id !== businessId) {
          res.status(403).json({
            success: false,
            code: 'FORBIDDEN_BUSINESS',
            message: 'You do not have access to the requested business.',
          });
          return;
        }

        const employeeId = loginRes.employeeId ?? loginRes.user.employeeId ?? null;
        let sessionRecord;
        try {
          sessionRecord = await deps.sessionService.createSession({
            userId: loginRes.user.id,
            businessId: matchedBusiness.id,
            token: loginRes.token,
            employeeId,
          });
        } catch (err) {
          if (err instanceof ExpiredUpstreamTokenError) {
            res.status(401).json({
              success: false,
              code: err.code,
              message: err.message,
            });
            return;
          }
          throw err;
        }

        const maxAgeMs = Math.max(0, sessionRecord.expiresAt.getTime() - Date.now());
        setSessionCookie(res, sessionRecord.id, { nodeEnv: deps.nodeEnv, maxAgeMs });

        let ctxData: AssistantContextData | null = null;
        let unavailabilityCode: string | null = null;
        let unavailabilityMessage: string | null = null;

        try {
          const ctxRes = await deps.queerpClient.getAssistantContext({
            token: loginRes.token,
            businessId: matchedBusiness.id,
          });
          ctxData = ctxRes.data;
        } catch (err) {
          if (err instanceof QueerpClientError && err.status === 403) {
            unavailabilityCode = /subscription/i.test(err.message)
              ? 'SUBSCRIPTION_INACTIVE'
              : /business/i.test(err.message)
                ? 'BUSINESS_INACTIVE'
                : 'ASSISTANT_UNAVAILABLE';
            unavailabilityMessage = err.message;
          } else {
            throw err;
          }
        }

        if (ctxData) {
          const me = formatMePayload(ctxData, {
            name: loginRes.user.name,
            email: loginRes.user.email,
            employeeId,
          });
          res.status(200).json({
            success: true,
            ...me,
            businesses,
            ...(me.assistantEnabledForBusiness
              ? {}
              : {
                  reasonCode: !ctxData.business.isActive
                    ? 'BUSINESS_INACTIVE'
                    : !ctxData.subscription.isActive
                      ? 'SUBSCRIPTION_INACTIVE'
                      : 'ASSISTANT_NOT_ENABLED',
                }),
          });
          return;
        }

        res.status(200).json({
          success: true,
          assistantEnabledForBusiness: false,
          isOwner: matchedBusiness.isOwner,
          user: {
            id: loginRes.user.id,
            name: loginRes.user.name ?? null,
            email: loginRes.user.email,
            role: matchedBusiness.roleName ? { id: '', name: matchedBusiness.roleName } : null,
            hasEmployeeProfile: Boolean(employeeId),
          },
          business: {
            id: matchedBusiness.id,
            name: matchedBusiness.name,
            isActive: matchedBusiness.isActive,
            subscription: {
              status: null,
              expiresAt: null,
              isActive: false,
            },
          },
          allowedModules: matchedBusiness.allocatedModules,
          businesses,
          reasonCode: unavailabilityCode ?? 'ASSISTANT_UNAVAILABLE',
          reasonMessage: unavailabilityMessage ?? ASSISTANT_UNAVAILABLE_MESSAGE,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  async function handleUpstream401(
    res: Response,
    session: { id: string; userId: string; businessId: string },
  ): Promise<void> {
    await deps.sessionService.revokeSession(session.id);
    deps.permissionCache.invalidate(session.userId, session.businessId);
    clearSessionCookie(res, deps.nodeEnv);
    res.status(401).json({
      success: false,
      code: 'SESSION_EXPIRED',
      message: 'Session expired. Please sign in again.',
    });
  }

  async function fetchUserProfileOrHandle401(
    res: Response,
    token: string,
    session: { id: string; userId: string; businessId: string },
  ): Promise<{ name: string | null; email: string } | null> {
    try {
      const meRes = await deps.queerpClient.getMe(token);
      return { name: meRes.data.name ?? null, email: meRes.data.email };
    } catch (err) {
      if (err instanceof QueerpClientError && err.status === 401) {
        await handleUpstream401(res, session);
        return null;
      }
      throw err;
    }
  }

  router.get('/auth/me', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = req.assistantContext!;
      const session = req.assistantSession!;
      const token = getRequestQueerpToken(req)!;

      const profile = await fetchUserProfileOrHandle401(res, token, session);
      if (!profile) {
        return;
      }

      res.status(200).json(
        formatMePayload(ctx, {
          name: profile.name,
          email: profile.email,
          employeeId: session.employeeId,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/businesses',
    requireCookieOnly,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const token = getRequestQueerpToken(req)!;
        const session = req.assistantSession!;
        try {
          const listRes = await deps.queerpClient.listMyBusinesses(token);
          const businesses = normalizeUserBusinesses(listRes, session.userId);
          res.status(200).json({
            success: true,
            activeBusinessId: session.businessId,
            businesses,
          });
        } catch (err) {
          if (err instanceof QueerpClientError && err.status === 401) {
            await handleUpstream401(res, session);
            return;
          }
          throw err;
        }
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/session/business',
    deps.csrfMiddleware,
    requireCookieOnly,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = switchBusinessSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'businessId is required',
          });
          return;
        }

        const { businessId } = parsed.data;
        const token = getRequestQueerpToken(req)!;
        const session = req.assistantSession!;

        let listRes: MyBusinessesResponse;
        try {
          listRes = await deps.queerpClient.listMyBusinesses(token);
        } catch (err) {
          if (err instanceof QueerpClientError && err.status === 401) {
            await handleUpstream401(res, session);
            return;
          }
          throw err;
        }

        const businesses = normalizeUserBusinesses(listRes, session.userId);
        const target = businesses.find((b) => b.id === businessId);
        if (!target) {
          res.status(403).json({
            success: false,
            code: 'FORBIDDEN_BUSINESS',
            message: 'You do not have access to this business.',
          });
          return;
        }

        let ctxData: AssistantContextData;
        try {
          const ctxRes = await deps.queerpClient.getAssistantContext({ token, businessId });
          ctxData = ctxRes.data;
        } catch (err) {
          if (err instanceof QueerpClientError && err.status === 401) {
            await handleUpstream401(res, session);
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
          throw err;
        }

        await deps.sessionService.updateBusiness(session.id, businessId);
        deps.permissionCache.invalidate(session.userId);

        const profile = await fetchUserProfileOrHandle401(res, token, session);
        if (!profile) {
          return;
        }
        res.status(200).json({
          success: true,
          ...formatMePayload(ctxData, {
            name: profile.name,
            email: profile.email,
            employeeId: session.employeeId,
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/auth/logout',
    deps.csrfMiddleware,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const cookieId = req.cookies?.[ASSISTANT_SESSION_COOKIE_NAME] as string | undefined;
        if (cookieId) {
          const existing = await deps.sessionService.loadActiveSession(cookieId);
          if (existing) {
            deps.permissionCache.invalidate(existing.userId);
          }
          await deps.sessionService.revokeSession(cookieId);
        }
        clearSessionCookie(res, deps.nodeEnv);
        res.status(200).json({ success: true });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

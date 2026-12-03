import cookieParser from 'cookie-parser';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
  type Router,
} from 'express';
import { pinoHttp } from 'pino-http';
import { PermissionMirrorCache } from '../auth/permissionMirror';
import { AssistantSessionService } from '../auth/sessionService';
import type { AssistantEnv } from '../config/env';
import { createAssistantLogger } from '../lib/logger';
import { createAssistantPrisma, type AssistantDatabaseClient } from '../lib/prisma';
import { QueerpClient } from '../queerp-client';
import { createAssistantCsrfMiddleware } from '../security/csrf';
import { createLoginRateLimiter } from '../security/rateLimiter';
import { createAssistantAuthRouter } from './authRoutes';

export interface AssistantRouterOptions {
  env: AssistantEnv;
  db?: AssistantDatabaseClient;
  queerpClient?: QueerpClient;
  permissionCache?: PermissionMirrorCache;
  allowedOrigins?: string[];
  loginRateLimiter?: RequestHandler;
}

/**
 * Builds the Express 5 router for /api/assistant endpoints.
 */
export function createAssistantRouter(options: AssistantRouterOptions): Router {
  const { env } = options;
  const router = express.Router();
  const logger = createAssistantLogger(env.LOG_LEVEL, env.NODE_ENV);
  const db = options.db ?? createAssistantPrisma(env.DATABASE_URL);
  const queerpClient =
    options.queerpClient ??
    new QueerpClient({
      baseUrl: env.QUEERP_API_URL,
      logger,
    });
  const sessionService = new AssistantSessionService(db, env.ENCRYPTION_KEY);
  const permissionCache = options.permissionCache ?? new PermissionMirrorCache();
  const csrfMiddleware = createAssistantCsrfMiddleware({
    allowedOrigins: options.allowedOrigins,
  });
  const loginRateLimiter = options.loginRateLimiter ?? createLoginRateLimiter();

  router.use(express.json());
  router.use(cookieParser());
  router.use(pinoHttp({ logger }));

  router.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      service: 'queerp-assistant-api',
      environment: env.NODE_ENV,
      llmProvider: env.LLM_PROVIDER,
      llmModel: env.LLM_MODEL,
      timestamp: new Date().toISOString(),
    });
  });

  router.use(
    createAssistantAuthRouter({
      queerpClient,
      sessionService,
      permissionCache,
      nodeEnv: env.NODE_ENV,
      csrfMiddleware,
      loginRateLimiter,
    }),
  );

  router.use((_req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      message: 'Assistant route not found',
    });
  });

  router.use(
    (err: Error & { status?: number }, req: Request, res: Response, _next: NextFunction) => {
      req.log?.error({ err }, 'Unhandled assistant error');
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      res.status(status).json({
        success: false,
        message: status === 500 ? 'Internal server error' : err.message,
      });
    },
  );

  return router;
}

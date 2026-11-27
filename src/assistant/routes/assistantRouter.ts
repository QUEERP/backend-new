import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { pinoHttp } from 'pino-http';
import type { AssistantEnv } from '../config/env';
import { createAssistantLogger } from '../lib/logger';

export interface AssistantRouterOptions {
  env: AssistantEnv;
}

/**
 * Builds the Express 5 router for /api/assistant endpoints.
 */
export function createAssistantRouter({ env }: AssistantRouterOptions): Router {
  const router = express.Router();
  const logger = createAssistantLogger(env.LOG_LEVEL, env.NODE_ENV);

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

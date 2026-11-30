import type { NextFunction, Request, Response } from 'express';

export const ASSISTANT_CSRF_HEADER = 'x-assistant-request';
export const ASSISTANT_CSRF_HEADER_VALUE = '1';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface CsrfOptions {
  allowedOrigins?: string[];
}

function normalizeOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

function buildAllowedOrigins(req: Request, configuredOrigins: string[]): Set<string> {
  const allowed = new Set<string>();
  for (const entry of configuredOrigins) {
    const normalized = normalizeOrigin(entry);
    if (normalized) {
      allowed.add(normalized);
    }
  }

  const hostHeader = req.get('x-forwarded-host') || req.get('host');
  if (hostHeader) {
    const proto =
      (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0]?.trim() || 'http';
    const hostOrigin = normalizeOrigin(`${proto}://${hostHeader.trim()}`);
    if (hostOrigin) {
      allowed.add(hostOrigin);
    }
  }

  return allowed;
}

/**
 * Enforces CSRF protection on all state-changing assistant requests:
 * 1. Requires `X-Assistant-Request: 1` custom header.
 * 2. Validates `Origin` (or `Referer` origin when `Origin` is absent) against the allowed Origin/Host list.
 */
export function createAssistantCsrfMiddleware(options: CsrfOptions = {}) {
  const baseOrigins: string[] = [...(options.allowedOrigins ?? [])];
  if (process.env.FRONTEND_URL) {
    baseOrigins.push(process.env.FRONTEND_URL);
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const customHeader = req.get(ASSISTANT_CSRF_HEADER);
    if (customHeader !== ASSISTANT_CSRF_HEADER_VALUE) {
      res.status(403).json({
        success: false,
        code: 'CSRF_REJECTED',
        message: 'Missing required assistant request header',
      });
      return;
    }

    const allowedOrigins = buildAllowedOrigins(req, baseOrigins);
    const originHeader = req.get('origin');
    const refererHeader = req.get('referer');

    if (originHeader !== undefined) {
      const normalizedOrigin = normalizeOrigin(originHeader);
      if (!normalizedOrigin || !allowedOrigins.has(normalizedOrigin)) {
        res.status(403).json({
          success: false,
          code: 'CSRF_REJECTED',
          message: 'Cross-origin request rejected',
        });
        return;
      }
    } else if (refererHeader !== undefined) {
      const normalizedReferer = normalizeOrigin(refererHeader);
      if (!normalizedReferer || !allowedOrigins.has(normalizedReferer)) {
        res.status(403).json({
          success: false,
          code: 'CSRF_REJECTED',
          message: 'Cross-origin referer rejected',
        });
        return;
      }
    }

    next();
  };
}

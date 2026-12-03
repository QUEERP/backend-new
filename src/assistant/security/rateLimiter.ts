import type { NextFunction, Request, Response } from 'express';

export interface LoginRateLimiterOptions {
  windowMs?: number;
  maxPerIp?: number;
  maxPerEmail?: number;
  nowFn?: () => number;
}

interface CounterBucket {
  count: number;
  resetAtMs: number;
}

function consumeBucket(
  store: Map<string, CounterBucket>,
  key: string,
  limit: number,
  windowMs: number,
  now: number,
): { allowed: boolean; retryAfterSec: number } {
  const existing = store.get(key);
  if (!existing || existing.resetAtMs <= now) {
    store.set(key, { count: 1, resetAtMs: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * In-memory fixed-window rate limiter enforcing separate quotas per client IP and per normalized email.
 */
export function createLoginRateLimiter(options: LoginRateLimiterOptions = {}) {
  const windowMs = options.windowMs ?? 15 * 60_000;
  const maxPerIp = options.maxPerIp ?? 20;
  const maxPerEmail = options.maxPerEmail ?? 10;
  const nowFn = options.nowFn ?? (() => Date.now());

  const ipBuckets = new Map<string, CounterBucket>();
  const emailBuckets = new Map<string, CounterBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = nowFn();
    const rawIp =
      (typeof req.ip === 'string' && req.ip) || req.socket?.remoteAddress || 'unknown-ip';
    const ipKey = rawIp.trim().toLowerCase();

    const ipCheck = consumeBucket(ipBuckets, ipKey, maxPerIp, windowMs, now);
    if (!ipCheck.allowed) {
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        message: 'Too many login attempts from this IP. Please try again later.',
      });
      return;
    }

    const rawEmail =
      req.body &&
      typeof req.body === 'object' &&
      typeof (req.body as { email?: unknown }).email === 'string'
        ? (req.body as { email: string }).email.trim().toLowerCase()
        : '';

    if (rawEmail) {
      const emailCheck = consumeBucket(emailBuckets, rawEmail, maxPerEmail, windowMs, now);
      if (!emailCheck.allowed) {
        res.setHeader('Retry-After', String(emailCheck.retryAfterSec));
        res.status(429).json({
          success: false,
          code: 'RATE_LIMITED',
          message: 'Too many login attempts for this account. Please try again later.',
        });
        return;
      }
    }

    next();
  };
}

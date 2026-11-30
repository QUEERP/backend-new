import type { CookieOptions, Response } from 'express';

export const ASSISTANT_SESSION_COOKIE_NAME = 'queerp_assistant_sid';

export interface AssistantCookieConfig {
  nodeEnv: 'development' | 'test' | 'production';
  maxAgeMs: number;
}

/**
 * Builds cookie flags for the opaque httpOnly assistant session cookie.
 * Never embeds JWTs or user PII in the cookie value or options.
 */
export function buildSessionCookieOptions({
  nodeEnv,
  maxAgeMs,
}: AssistantCookieConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: nodeEnv === 'production',
    path: '/api/assistant',
    maxAge: Math.max(0, maxAgeMs),
  };
}

export function setSessionCookie(
  res: Response,
  sessionId: string,
  config: AssistantCookieConfig,
): void {
  res.cookie(ASSISTANT_SESSION_COOKIE_NAME, sessionId, buildSessionCookieOptions(config));
}

export function clearSessionCookie(
  res: Response,
  nodeEnv: 'development' | 'test' | 'production',
): void {
  const opts = buildSessionCookieOptions({ nodeEnv, maxAgeMs: 0 });
  delete opts.maxAge;
  res.clearCookie(ASSISTANT_SESSION_COOKIE_NAME, opts);
}

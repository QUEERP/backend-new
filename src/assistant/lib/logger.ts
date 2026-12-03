import pino, { type Logger } from 'pino';

/**
 * Creates a pino logger with redaction for credentials, cookies, tokens, and API keys.
 */
export function createAssistantLogger(level = 'info', nodeEnv = 'development'): Logger {
  return pino({
    level: nodeEnv === 'test' ? 'silent' : level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.token',
        '*.apiKey',
        '*.password',
        '*.secret',
      ],
      censor: '[REDACTED]',
    },
    ...(nodeEnv === 'development'
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              translateTime: 'SYS:standard',
            },
          },
        }
      : {}),
  });
}

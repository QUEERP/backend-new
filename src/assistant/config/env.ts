import { z } from 'zod';

const assistantEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  QUEERP_API_URL: z.string().url('QUEERP_API_URL must be a valid URL'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),
  LLM_PROVIDER: z.enum(['gemini']).default('gemini'),
  GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required'),
  LLM_MODEL: z.string().min(1).default('gemini-2.5-flash'),
});

export type AssistantEnv = z.infer<typeof assistantEnvSchema>;

/**
 * Parses and validates assistant environment configuration without exposing secrets.
 */
export function parseAssistantEnv(
  rawEnv: Record<string, string | undefined> = process.env,
): AssistantEnv {
  const parsed = assistantEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid assistant environment configuration: ${issues}`);
  }
  return parsed.data;
}

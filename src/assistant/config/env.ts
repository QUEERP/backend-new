import { z } from 'zod';

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const normalizeThinkingLevel = (val: unknown) => {
  if (typeof val !== 'string') return emptyToUndefined(val);
  const trimmed = val.trim().toLowerCase();
  return trimmed === '' ? undefined : trimmed;
};

export const LLM_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type LlmThinkingLevel = (typeof LLM_THINKING_LEVELS)[number];

const assistantEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    QUEERP_API_URL: z.string().url('QUEERP_API_URL must be a valid URL'),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
    ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),
    LLM_PROVIDER: z.enum(['gemini', 'groq']).default('gemini'),
    GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    GROQ_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    LLM_MODEL: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1, 'LLM_MODEL is required when assistant is enabled'),
    ),
    LLM_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number()
        .int('LLM_TIMEOUT_MS must be an integer')
        .positive('LLM_TIMEOUT_MS must be greater than 0')
        .default(30000),
    ),
    LLM_MAX_OUTPUT_TOKENS: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number()
        .int('LLM_MAX_OUTPUT_TOKENS must be an integer')
        .positive('LLM_MAX_OUTPUT_TOKENS must be greater than 0')
        .default(2048),
    ),
    LLM_TEMPERATURE: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number()
        .min(0, 'LLM_TEMPERATURE must be between 0 and 1')
        .max(1, 'LLM_TEMPERATURE must be between 0 and 1')
        .default(0.2),
    ),
    LLM_THINKING_LEVEL: z.preprocess(
      normalizeThinkingLevel,
      z.enum(LLM_THINKING_LEVELS).optional(),
    ),
  })
  .superRefine((data, ctx) => {
    if (data.LLM_PROVIDER === 'gemini' && !data.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY is required when LLM_PROVIDER is gemini',
      });
    }
    if (data.LLM_PROVIDER === 'groq' && !data.GROQ_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GROQ_API_KEY'],
        message: 'GROQ_API_KEY is required when LLM_PROVIDER is groq',
      });
    }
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

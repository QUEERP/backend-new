import type { Logger } from 'pino';
import type { AssistantEnv } from '../config/env';
import { GeminiLlmProvider } from './gemini';
import { GroqLlmProvider } from './groq';
import type { LlmProvider } from './provider';

export type LlmProviderBuilder = (env: AssistantEnv, logger?: Logger) => LlmProvider;

const providerRegistry = new Map<string, LlmProviderBuilder>([
  [
    'gemini',
    (env, logger) =>
      new GeminiLlmProvider({
        apiKey: env.GEMINI_API_KEY!,
        model: env.LLM_MODEL,
        defaultTimeoutMs: env.LLM_TIMEOUT_MS,
        logger,
      }),
  ],
  [
    'groq',
    (env, logger) =>
      new GroqLlmProvider({
        apiKey: env.GROQ_API_KEY!,
        model: env.LLM_MODEL,
        defaultTimeoutMs: env.LLM_TIMEOUT_MS,
        logger,
      }),
  ],
]);

export function registerLlmProvider(name: string, builder: LlmProviderBuilder): void {
  providerRegistry.set(name, builder);
}

export function createLlmProvider(env: AssistantEnv, logger?: Logger): LlmProvider {
  const builder = providerRegistry.get(env.LLM_PROVIDER);
  if (!builder) {
    throw new Error(`Unsupported LLM_PROVIDER: ${env.LLM_PROVIDER}`);
  }
  return builder(env, logger);
}

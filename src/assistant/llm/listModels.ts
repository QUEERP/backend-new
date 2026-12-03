import path from 'node:path';
import dotenv from 'dotenv';

interface GeminiModelItem {
  name?: string;
  displayName?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
}

interface GeminiModelsListResponse {
  models?: GeminiModelItem[];
  nextPageToken?: string;
}

interface GroqModelItem {
  id?: string;
  owned_by?: string;
  active?: boolean;
  context_window?: number;
  max_completion_tokens?: number;
}

interface GroqModelsListResponse {
  data?: GroqModelItem[];
}

export interface DiscoveredModel {
  id: string;
  displayName: string;
  inputTokenLimit: number | null;
  outputTokenLimit: number | null;
  supportsStreamingContent: boolean;
  supportsFunctionCallingFlag: boolean | 'unlisted';
}

export async function fetchAvailableGeminiModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  baseUrl = 'https://generativelanguage.googleapis.com',
): Promise<DiscoveredModel[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('GEMINI_API_KEY is missing.');
  }

  const collected: GeminiModelItem[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${baseUrl.replace(/\/$/, '')}/v1beta/models`);
    url.searchParams.set('pageSize', '100');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const res = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        'x-goog-api-key': cleanKey,
        Accept: 'application/json',
      },
    });

    if (res.status === 401 || res.status === 403) {
      throw new Error('GEMINI_API_KEY was rejected by the Gemini API (HTTP 401/403).');
    }
    if (!res.ok) {
      throw new Error(`Failed to list Gemini models (HTTP ${res.status}).`);
    }

    const data = (await res.json()) as GeminiModelsListResponse;
    if (Array.isArray(data.models)) {
      collected.push(...data.models);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return collected
    .filter((m) => {
      const methods = Array.isArray(m.supportedGenerationMethods)
        ? m.supportedGenerationMethods
        : [];
      const canGenerate =
        methods.includes('generateContent') || methods.includes('streamGenerateContent');
      if (!canGenerate) {
        return false;
      }
      const id = (m.name ?? '').replace(/^models\//, '').toLowerCase();
      // Exclude embedding/imagen/veo/aqa/tts/robotics non-chat models if tagged generateContent
      if (
        id.includes('embedding') ||
        id.includes('imagen') ||
        id.includes('veo') ||
        id.includes('aqa') ||
        id.includes('tts')
      ) {
        return false;
      }
      return true;
    })
    .map((m) => {
      const methods = Array.isArray(m.supportedGenerationMethods)
        ? m.supportedGenerationMethods
        : [];
      const hasFnFlag = methods.some((method) => /function|tool/i.test(method));
      return {
        id: (m.name ?? '').replace(/^models\//, ''),
        displayName: m.displayName ?? '',
        inputTokenLimit: typeof m.inputTokenLimit === 'number' ? m.inputTokenLimit : null,
        outputTokenLimit: typeof m.outputTokenLimit === 'number' ? m.outputTokenLimit : null,
        supportsStreamingContent:
          methods.includes('generateContent') || methods.includes('streamGenerateContent'),
        supportsFunctionCallingFlag: hasFnFlag ? true : 'unlisted',
      };
    });
}

export async function fetchAvailableGroqModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  baseUrl = 'https://api.groq.com/openai/v1',
): Promise<DiscoveredModel[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('GROQ_API_KEY is missing.');
  }

  const url = `${baseUrl.replace(/\/$/, '')}/models`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cleanKey}`,
      Accept: 'application/json',
    },
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error('GROQ_API_KEY was rejected by the Groq API (HTTP 401/403).');
  }
  if (!res.ok) {
    throw new Error(`Failed to list Groq models (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as GroqModelsListResponse;
  const items = Array.isArray(data.data) ? data.data : [];

  return items
    .filter((m) => {
      if (m.active === false) return false;
      const id = (m.id ?? '').toLowerCase();
      if (!id) return false;
      // Exclude speech-to-text, text-to-speech, and prompt-guard classifier models
      if (id.includes('whisper') || id.includes('tts') || id.includes('prompt-guard')) {
        return false;
      }
      return true;
    })
    .map((m) => ({
      id: m.id ?? '',
      displayName: m.owned_by ? `${m.id} (${m.owned_by})` : (m.id ?? ''),
      inputTokenLimit: typeof m.context_window === 'number' ? m.context_window : null,
      outputTokenLimit:
        typeof m.max_completion_tokens === 'number' ? m.max_completion_tokens : null,
      supportsStreamingContent: true,
      supportsFunctionCallingFlag: 'unlisted' as const,
    }));
}

async function main(): Promise<void> {
  dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
  const provider = (process.env.LLM_PROVIDER || 'gemini').trim().toLowerCase();

  if (provider === 'groq') {
    if (!process.env.GROQ_API_KEY) {
      dotenv.config({ quiet: true });
    }
    const groqKey = process.env.GROQ_API_KEY?.trim();
    if (!groqKey) {
      console.error('Error: GROQ_API_KEY is not set in process.env or backend/.env.');
      process.exit(1);
    }
    try {
      const models = await fetchAvailableGroqModels(groqKey);
      if (models.length === 0) {
        console.log('No active Groq chat models were returned.');
        return;
      }
      console.log('Available active Groq chat models:');
      for (const model of models) {
        console.log(
          `- ${model.id} | inputLimit=${model.inputTokenLimit ?? 'unknown'} | outputLimit=${model.outputTokenLimit ?? 'unknown'}`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to query Groq models endpoint.';
      console.error(`Error: ${message}`);
      process.exit(1);
    }
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    dotenv.config({ quiet: true });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('Error: GEMINI_API_KEY is not set in process.env or backend/.env.');
    process.exit(1);
  }

  try {
    const models = await fetchAvailableGeminiModels(apiKey);
    if (models.length === 0) {
      console.log('No Gemini models supporting streaming content generation were returned.');
      return;
    }

    console.log(
      'Available Gemini models supporting generateContent/streamGenerateContent (note: /v1beta/models does not return a separate functionCalling flag; function calling is supported on Gemini 2.5+/3+/4+ chat models):',
    );
    for (const model of models) {
      console.log(
        `- ${model.id} | inputLimit=${model.inputTokenLimit ?? 'unknown'} | outputLimit=${model.outputTokenLimit ?? 'unknown'} | fnFlag=${model.supportsFunctionCallingFlag}`,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to query Gemini models endpoint.';
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}

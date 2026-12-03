# QueERP AI Assistant — LLM Adapter Specification (`src/assistant/llm/`)

## 1. Provider-Neutral Interface

- `LlmProvider` ([provider.ts](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/assistant/llm/provider.ts)):
  ```ts
  interface LlmProvider {
    readonly providerName: string;
    chat(
      messages: LlmChatMessage[],
      tools: ToolDefinition[],
      options: LlmChatOptions,
    ): AsyncIterable<LlmStreamEvent>;
  }
  ```
- `createLlmProvider(env, logger?)` ([factory.ts](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/assistant/llm/factory.ts)) resolves the active provider from a registry (`registerLlmProvider` allows adding another provider without modifying callers).

### Stream Event Types ([types.ts](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/assistant/llm/types.ts))

| Event | Fields | Description |
| --- | --- | --- |
| `text_delta` | `{ text: string }` | Incremental user-visible assistant text delta (internal thought summaries are excluded). |
| `tool_call` | `{ id: string, name: string, args: Record<string, unknown>, thoughtSignature?: string }` | Model-requested function invocation (preserves `thoughtSignature` for thinking models). |
| `usage` | `{ inputTokens: number, outputTokens: number, thinkingTokens: number }` | Token counts from provider `usageMetadata` (`outputTokens = candidatesTokenCount + thoughtsTokenCount`). |
| `done` | `{ finishReason: string }` | Stream completed cleanly. |
| `error` | `{ code: LlmErrorCode, message: string, retryable: boolean, retryAfter?: number }` | Terminal mapped error event. |

---

## 2. Chosen Google API & Rationale

We use **`POST /v1beta/models/{model}:streamGenerateContent?alt=sse`** over Node's built-in `fetch` rather than the newer `/v1beta/interactions` API:

1. **Stateless server-owned history**: `streamGenerateContent?alt=sse` keeps all conversation history inside QueERP Postgres (`assistant_conversations` / `assistant_messages`) rather than storing server-side session state (`previous_interaction_id`) on Google's servers, preserving strict business/user isolation and deletion semantics.
2. **Verified streaming + function calling**: Supports `systemInstruction`, multi-turn `contents`, `tools: [{ functionDeclarations }]` with `parametersJsonSchema`, `generationConfig` (`maxOutputTokens`, `temperature`, `thinkingConfig.thinkingLevel`), SSE deltas, `functionCall` + `thoughtSignature` round-tripping, `usageMetadata`, and `finishReason`.
3. **No built-in tools**: Only our explicit QueERP read-only `functionDeclarations` are sent; `googleSearch` grounding, code execution, and URL context tools are never attached.

### Thinking / Reasoning Setting (`LLM_THINKING_LEVEL`)

- Exposed as optional `LLM_THINKING_LEVEL` (unset by default; default `LLM_MAX_OUTPUT_TOKENS` is `2048`).
- Official Gemini docs allow: `minimal`, `low`, `medium`, `high`, `xhigh` (sent as uppercase enum `MINIMAL | LOW | MEDIUM | HIGH | XHIGH` in `generationConfig.thinkingConfig.thinkingLevel` only when configured; note individual models such as `gemini-4-hydrogen` support `LOW | MEDIUM | HIGH | XHIGH` and reject `MINIMAL`).
- **Output token budget**: `maxOutputTokens` (`LLM_MAX_OUTPUT_TOKENS`) covers **both** internal thinking tokens (`thoughtsTokenCount`) and the visible reply (`candidatesTokenCount`). If a stream terminates with `finishReason: MAX_TOKENS` before any visible text or tool call is emitted, the adapter emits a non-retryable `INTERNAL` error (`"The answer ran out of its output budget. Please try again or ask a shorter question."`) instead of a silent empty reply.
- Higher thinking levels consume additional output/thinking tokens and increase latency.

---

## 3. Error Mapping & Retry Rules

### Error Mapping (`chat-api-contract.md` Codes)

| Upstream Condition | Mapped `code` | Friendly Message |
| --- | --- | --- |
| HTTP `400` / oversized input | `INTERNAL` | `"Invalid request sent to AI provider."` / `"Conversation input exceeds maximum allowed size."` |
| HTTP `401` / `403` | `LLM_UNAVAILABLE` | `"AI provider authentication failed. Check server configuration."` *(never reveals key)* |
| HTTP `429` | `RATE_LIMITED` | Rate limit message with `retryAfter` (from `Retry-After` header) |
| Timeout / network / `5xx` / repeated malformed SSE chunks | `LLM_UNAVAILABLE` | `"AI provider request timed out."` / `"AI provider is temporarily unavailable. Please try again."` |
| `promptFeedback.blockReason` or safety/policy `finishReason` | `CONTENT_BLOCKED` | `"I can't help with that request"` |

### Retry & Cancellation Rules

- Retries occur **only before any stream event (`text_delta` / `tool_call` / `usage`) has been emitted**.
- Retryable conditions: HTTP `429`, HTTP `5xx`, or network failure (`TypeError`), at most **2 retries** (3 total attempts) with exponential backoff + jitter; `Retry-After` is honoured on `429`.
- **Never** retries after any token or tool call has been emitted.
- Honours `options.signal` and `options.timeoutMs` via `AbortController`: an external `options.signal` abort ends the stream quietly with **no** `error` event; a timeout emits `LLM_UNAVAILABLE`.
- Malformed SSE JSON chunks: 1–2 isolated malformed chunks are skipped safely; repeated consecutive malformed chunks fail the stream with `LLM_UNAVAILABLE`.

---

## 4. Security Rules & Data Sent to the LLM Provider

- **API Key Hygiene**: `GEMINI_API_KEY` (via `x-goog-api-key` header) and `GROQ_API_KEY` (via `Authorization: Bearer ...` header) are read exclusively on the backend from `process.env`, sent only in request headers (never in URLs or query strings), and never included in logs, errors, SSE events, or HTTP responses.
- **No Sensitive Leakage**: Prompts, tool results, and model replies are never logged; only metadata counts (`provider`, `model`, `status`, `latencyMs`, `inputTokens`, `outputTokens`, `finishReason`) are logged.

### Data Sent to the LLM Provider

**Sent (strictly scoped to the current user turn & business-authorized tools):**
1. System prompt (`systemInstruction`)
2. Conversation messages (`user`, `assistant`, and `tool` `functionResponse` turns)
3. Tool definitions (`functionDeclarations` with `name`, `description`, `parametersJsonSchema`)
4. Generation parameters (`maxOutputTokens`, `temperature`, optional `thinkingLevel`)

**Never Sent:**
- API keys (`GEMINI_API_KEY` / `GROQ_API_KEY`) in body or URL
- Browser cookies (`queerp_assistant_sid`) or CSRF headers
- QueERP JWT tokens, user passwords, `SESSION_SECRET`, `ENCRYPTION_KEY`, or `DATABASE_URL`
- Server-side session IDs or internal audit/DB records outside authorized QueERP tool outputs

### Data Handling (Google Gemini API Policy)

Source: `https://ai.google.dev/gemini-api/docs/pricing` (checked `2026-12-01`)

| Tier | `gemini-4-hydrogen` Availability & Rate (per 1M tokens) | Used to Improve Google Products |
| --- | --- | --- |
| **Free Tier** | Yes (`$0`, rate-limited) | **Yes** — prompts and responses may be used by Google to improve products; do **not** use a Free-tier API key with live/sensitive ERP data. |
| **Paid Tier** | Yes (`$1.50` input / `$7.50` output, thinking tokens included) | **No** — data is not used to improve Google products. |

---

## 5. Groq Provider Adapter (`LLM_PROVIDER=groq`)

For testing or fallback behind the same `LlmProvider` interface, `GroqLlmProvider` ([groq.ts](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/assistant/llm/groq.ts)) uses Groq's OpenAI-compatible SSE endpoint **`POST /openai/v1/chat/completions`** with `stream: true` and `stream_options: { include_usage: true }`:

- Auth: `Authorization: Bearer <GROQ_API_KEY>` in request headers only.
- Incremental `delta.tool_calls` fragments are assembled by index and emitted as normalized `tool_call` events once arguments complete cleanly.
- `content_filter` finishes map to `CONTENT_BLOCKED`; `length` finishes with zero visible text or tool calls emit the budget-exhausted `INTERNAL` error.
- Set `LLM_PROVIDER=groq`, `GROQ_API_KEY`, and `LLM_MODEL` in `backend/.env` (`npm run assistant:llm:models` lists active Groq chat models when `LLM_PROVIDER=groq`).



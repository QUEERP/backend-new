# QueERP AI Assistant — Chat & Conversations API Contract

All endpoints are mounted under `/api/assistant`. Every request from the browser must send:

- `credentials: 'include'` (carries the `httpOnly` `queerp_assistant_sid` cookie)
- Header `X-Assistant-Request: 1` (CSRF protection; required on all state-changing requests and sent on all assistant requests)

All authenticated chat/conversation endpoints enforce:
1. Valid server session + fresh QueERP `assistant-context` check
2. Layer 1 business/subscription/module entitlement (`ai_assistant` allocated, business & subscription active)
3. Layer 2 per-user `AssistantAccess` check
4. Business isolation (`session.businessId` + `session.userId`)

---

## 1. Stream Chat Reply

`POST /api/assistant/chat/stream`

### Request Body (`application/json`)

```json
{
  "conversationId": "optional-uuid",
  "clientMessageId": "required-uuid",
  "message": "1 to 4000 characters"
}
```

- `clientMessageId`: Client-generated UUID used for idempotency. A repeated `clientMessageId` within the same conversation must **not** create a duplicate user message or duplicate assistant turn.
- `message`: Required string, trimmed length `1..4000`.

### Pre-Stream Error Responses (JSON)

```json
{
  "success": false,
  "code": "ERROR_CODE",
  "message": "Human-readable message",
  "retryAfter": 30
}
```

| HTTP Status | `code` | Meaning |
| --- | --- | --- |
| `401` | `UNAUTHENTICATED` *(or `SESSION_REQUIRED` / `SESSION_EXPIRED`)* | Missing or expired assistant session; UI returns to login card with session-expired notice. |
| `403` | `ASSISTANT_NOT_ENABLED` | Business inactive, subscription inactive, or `ai_assistant` not allocated. |
| `403` | `NO_ACCESS` | User's `AssistantAccess` is disabled for this business. |
| `400` | `MESSAGE_TOO_LONG` | Message exceeds 4000 characters (or invalid/empty message). |
| `429` | `RATE_LIMITED` | Per-user/business rate limit exceeded; includes `retryAfter` (seconds). |
| `422` *(or SSE `error`)* | `CONTENT_BLOCKED` | Provider safety or content block; UI displays `"I can't help with that request"`. |
| `503` | `LLM_UNAVAILABLE` | Upstream LLM provider unavailable. |
| `500` | `INTERNAL` | Unexpected server error. |

### Streaming Response (`200 OK`, `Content-Type: text/event-stream; charset=utf-8`)

Server-Sent Events (`event: <type>\ndata: <JSON>\n\n`):

| Event | Payload | Description |
| --- | --- | --- |
| `meta` | `{ "conversationId": "string", "messageId": "string" }` | Emitted once at start with resolved conversation ID and assistant message ID. |
| `tool_start` | `{ "toolName": "string", "label": "string" }` | Emitted when a read-only tool starts (e.g. `"Looking up purchase orders..."`). |
| `tool_result` | `{ "toolName": "string", "ok": true, "display"?: "string" }` | Emitted when the tool completes (`ok: true` or `false`). |
| `token` | `{ "text": "string" }` | Incremental assistant text delta. |
| `done` | `{ "messageId": "string", "usage"?: { "inputTokens"?: number, "outputTokens"?: number } }` | Terminal success event after final assistant message is persisted. |
| `error` | `{ "code": "ERROR_CODE", "message": "string", "retryAfter"?: number }` | Terminal mid-stream error event. |

---

## 2. Conversations CRUD

### List Conversations

`GET /api/assistant/conversations`

Response (`200 OK`):

```json
{
  "success": true,
  "conversations": [
    {
      "id": "conv-1",
      "title": "Overdue invoices this month",
      "updatedAt": "2026-11-30T06:00:00.000Z"
    }
  ]
}
```

Ordered by `updatedAt` descending (newest first), scoped to `(session.userId, session.businessId)`.

### Get Conversation Detail

`GET /api/assistant/conversations/:id`

Response (`200 OK`):

```json
{
  "success": true,
  "conversation": {
    "id": "conv-1",
    "title": "Overdue invoices this month",
    "updatedAt": "2026-11-30T06:00:00.000Z",
    "messages": [
      {
        "id": "msg-1",
        "clientMessageId": "uuid",
        "role": "user",
        "content": "Show overdue invoices",
        "createdAt": "2026-11-30T05:59:50.000Z"
      },
      {
        "id": "msg-2",
        "role": "assistant",
        "content": "Here are the open invoices...",
        "createdAt": "2026-11-30T06:00:00.000Z",
        "toolCalls": [
          {
            "id": "tc-1",
            "toolName": "list_invoices",
            "label": "Checking invoices...",
            "status": "done",
            "display": "Found 3 invoices"
          }
        ]
      }
    ]
  }
}
```

### Rename Conversation

`PATCH /api/assistant/conversations/:id`

Request body: `{ "title": "New title" }`

Response (`200 OK`):

```json
{
  "success": true,
  "conversation": {
    "id": "conv-1",
    "title": "New title",
    "updatedAt": "2026-11-30T06:05:00.000Z"
  }
}
```

### Delete Conversation

`DELETE /api/assistant/conversations/:id`

Response (`200 OK`):

```json
{
  "success": true
}
```


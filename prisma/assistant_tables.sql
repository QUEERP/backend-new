-- CreateTable
CREATE TABLE "assistant_sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "encrypted_token" TEXT NOT NULL,
    "employee_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_conversations" (
    "id" TEXT NOT NULL,
    "session_id" TEXT,
    "user_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "title" TEXT,
    "active_module" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_tool_calls" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "message_id" TEXT,
    "tool_name" TEXT NOT NULL,
    "module_key" TEXT NOT NULL,
    "arguments" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "result_summary" JSONB,
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_tool_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_access" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "granted_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_access_audit" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "target_user_id" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_access_audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assistant_sessions_user_id_idx" ON "assistant_sessions"("user_id");

-- CreateIndex
CREATE INDEX "assistant_sessions_business_id_idx" ON "assistant_sessions"("business_id");

-- CreateIndex
CREATE INDEX "assistant_sessions_user_id_business_id_idx" ON "assistant_sessions"("user_id", "business_id");

-- CreateIndex
CREATE INDEX "assistant_conversations_business_id_user_id_idx" ON "assistant_conversations"("business_id", "user_id");

-- CreateIndex
CREATE INDEX "assistant_conversations_session_id_idx" ON "assistant_conversations"("session_id");

-- CreateIndex
CREATE INDEX "assistant_messages_conversation_id_created_at_idx" ON "assistant_messages"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "assistant_tool_calls_conversation_id_idx" ON "assistant_tool_calls"("conversation_id");

-- CreateIndex
CREATE INDEX "assistant_tool_calls_message_id_idx" ON "assistant_tool_calls"("message_id");

-- CreateIndex
CREATE INDEX "assistant_tool_calls_tool_name_idx" ON "assistant_tool_calls"("tool_name");

-- CreateIndex
CREATE INDEX "assistant_access_business_id_idx" ON "assistant_access"("business_id");

-- CreateIndex
CREATE INDEX "assistant_access_user_id_idx" ON "assistant_access"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_access_business_id_user_id_key" ON "assistant_access"("business_id", "user_id");

-- CreateIndex
CREATE INDEX "assistant_access_audit_business_id_created_at_idx" ON "assistant_access_audit"("business_id", "created_at");

-- CreateIndex
CREATE INDEX "assistant_access_audit_target_user_id_idx" ON "assistant_access_audit"("target_user_id");

-- AddForeignKey
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "assistant_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_tool_calls" ADD CONSTRAINT "assistant_tool_calls_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_tool_calls" ADD CONSTRAINT "assistant_tool_calls_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "assistant_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

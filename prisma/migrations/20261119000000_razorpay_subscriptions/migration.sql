-- CreateTable
CREATE TABLE IF NOT EXISTS "billing_plans" (
    "id" TEXT NOT NULL,
    "plan_key" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "razorpay_plan_id" TEXT NOT NULL,
    "interval" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "environment" TEXT NOT NULL DEFAULT 'test',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_plans_plan_key_currency_environment_key" UNIQUE ("plan_key", "currency", "environment")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "business_subscriptions" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "plan_key" TEXT NOT NULL,
    "razorpay_subscription_id" TEXT,
    "razorpay_plan_id" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" TEXT NOT NULL DEFAULT 'created',
    "trial_end_at" TIMESTAMP(3),
    "current_period_start" TIMESTAMP(3),
    "current_period_end" TIMESTAMP(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "business_subscriptions_razorpay_subscription_id_key" UNIQUE ("razorpay_subscription_id"),
    CONSTRAINT "business_subscriptions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "business_subscriptions_business_id_idx" ON "business_subscriptions"("business_id");
CREATE INDEX IF NOT EXISTS "business_subscriptions_status_idx" ON "business_subscriptions"("status");

-- CreateTable
CREATE TABLE IF NOT EXISTS "subscription_payments" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "razorpay_payment_id" TEXT NOT NULL,
    "razorpay_subscription_id" TEXT,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "fee_minor" INTEGER,
    "tax_minor" INTEGER,
    "status" TEXT NOT NULL,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_payments_razorpay_payment_id_key" UNIQUE ("razorpay_payment_id"),
    CONSTRAINT "subscription_payments_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "subscription_payments_razorpay_subscription_id_fkey" FOREIGN KEY ("razorpay_subscription_id") REFERENCES "business_subscriptions"("razorpay_subscription_id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "subscription_payments_business_id_idx" ON "subscription_payments"("business_id");
CREATE INDEX IF NOT EXISTS "subscription_payments_razorpay_subscription_id_idx" ON "subscription_payments"("razorpay_subscription_id");

-- CreateTable
CREATE TABLE IF NOT EXISTS "webhook_events" (
    "event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("event_id")
);

-- AlterTable
ALTER TABLE "businesses"
    ADD COLUMN IF NOT EXISTS "billing_email" TEXT,
    ADD COLUMN IF NOT EXISTS "billing_phone" TEXT,
    ADD COLUMN IF NOT EXISTS "billing_address" TEXT,
    ADD COLUMN IF NOT EXISTS "billing_tax_id" TEXT,
    ADD COLUMN IF NOT EXISTS "free_trial_used" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "free_trial_used_at" TIMESTAMP(3);


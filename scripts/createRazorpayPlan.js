/**
 * Script to create a Razorpay subscription plan and register it in billing_plans table.
 *
 * Usage:
 *   node scripts/createRazorpayPlan.js [planKey] [currency] [amountMinor] [planName]
 *
 * Example:
 *   node scripts/createRazorpayPlan.js growth USD 700 "Growth Plan"
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env"), override: true });

const prisma = require("../src/config/prisma");
const RazorpayService = require("../src/services/razorpayService");
const { toMajorUnits } = require("../src/config/currency");

async function main() {
  const args = process.argv.slice(2);
  const planKey = (args[0] || "growth").toLowerCase();
  const currency = (args[1] || "USD").toUpperCase();
  const amountMinor = parseInt(args[2] || "700", 10);
  const planName = args[3] || (planKey === "growth" ? "Growth Plan" : `${planKey} Plan`);

  if (!RazorpayService.isConfigured()) {
    console.error("ERROR: Razorpay API keys (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET) are not set in backend/.env.");
    process.exit(1);
  }

  const environment = RazorpayService.getEnvironment();
  console.log(`Connecting to Razorpay in [${environment.toUpperCase()}] mode...`);
  console.log(`Target: planKey=${planKey}, currency=${currency}, amountMinor=${amountMinor} ($${toMajorUnits(amountMinor, currency)})`);

  // Check if already registered in billing_plans
  const existing = await prisma.billingPlan.findUnique({
    where: {
      planKey_currency_environment: {
        planKey,
        currency,
        environment,
      },
    },
  });

  if (existing) {
    console.log(`\nA billing plan already exists in database for (${planKey}, ${currency}, ${environment}):`);
    console.log(`- Database ID: ${existing.id}`);
    console.log(`- Razorpay Plan ID: ${existing.razorpayPlanId}`);
    console.log(`- Amount Minor: ${existing.amountMinor}`);
    console.log(`- Interval: ${existing.interval}`);
    console.log(`- Is Active: ${existing.isActive}`);
    return existing;
  }

  // Create plan in Razorpay
  console.log(`Creating recurring plan on Razorpay...`);
  const rzpPlan = await RazorpayService.createPlan({
    period: "monthly",
    interval: 1,
    item: {
      name: planName,
      amount: amountMinor,
      currency,
      description: `${planName} - Recurring Monthly Subscription`,
    },
  });

  console.log(`Razorpay Plan created successfully!`);
  console.log(`- Razorpay Plan ID: ${rzpPlan.id}`);

  // Insert into billing_plans
  const created = await prisma.billingPlan.create({
    data: {
      planKey,
      currency,
      amountMinor,
      razorpayPlanId: rzpPlan.id,
      interval: "monthly",
      isActive: true,
      environment,
    },
  });

  console.log(`\nSuccessfully saved to billing_plans table:`);
  console.log(`- Record ID: ${created.id}`);
  console.log(`- Plan Key: ${created.planKey}`);
  console.log(`- Currency: ${created.currency}`);
  console.log(`- Amount Minor: ${created.amountMinor}`);
  console.log(`- Razorpay Plan ID: ${created.razorpayPlanId}`);
  console.log(`- Environment: ${created.environment}`);

  return created;
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    const errorDetails = err?.error?.description || err?.description || err?.message || JSON.stringify(err);
    console.error("Failed to create plan:", errorDetails);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

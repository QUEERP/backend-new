/**
 * Subscription Plan User Limits
 * 
 * Rules:
 * - Growth ($7 / 7-Day Free Trial): Max 5 users (1 Admin + 4 team members)
 * - Free (90-Day Free Trial): Max 3 users (1 Admin + 2 team members)
 * - Enterprise: Unlimited users (Infinity)
 */

function getPlanUserLimit(planName) {
  if (!planName) return 5;
  const plan = String(planName).toLowerCase().trim();

  // Enterprise / Custom: Unlimited
  if (
    plan.includes("enterprise") ||
    plan.includes("custom") ||
    plan.includes("unlimited")
  ) {
    return Infinity;
  }

  // 90-Day Free trial ($0): Up to 3 Users
  if (
    plan.includes("90-day") ||
    plan.includes("90 day") ||
    (plan.includes("free") && !plan.includes("growth") && !plan.includes("7"))
  ) {
    return 3;
  }

  // Growth Plan ($7 / month, 7-Day Free Trial, Growth, etc.): 1-5 Users
  if (
    plan.includes("growth") ||
    plan.includes("7") ||
    plan.includes("premium") ||
    plan.includes("standard")
  ) {
    return 5;
  }

  // Default fallback: 5 users
  return 5;
}

module.exports = {
  getPlanUserLimit,
};


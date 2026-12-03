const prisma = require("../config/prisma");
const RazorpayService = require("../services/razorpayService");
const SubscriptionService = require("../services/subscriptionService");
const { toMinorUnits, DEFAULT_BILLING_CURRENCY } = require("../config/currency");

/**
 * Verify whether caller is owner or admin of the target business.
 */
async function checkIsOwnerOrAdmin(businessId, userId, userRole) {
  if (userId === "subscription-admin" || userRole === "SUPER_ADMIN") {
    return true;
  }

  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { ownerId: true },
  });
  if (!business) return false;

  // Primary check: creator/owner
  if (business.ownerId === userId) return true;

  // Secondary check: membership role
  const membership = await prisma.businessUser.findFirst({
    where: { businessId, userId, isActive: true },
    include: { role: true },
  });

  const roleName = String(membership?.role?.name || "").trim().toLowerCase();
  return roleName === "owner" || roleName === "admin" || roleName === "super_admin";
}

/**
 * Get Razorpay public config and pricing (USD strictly).
 */
exports.getConfig = async (req, res) => {
  try {
    const isConfigured = RazorpayService.isConfigured();
    const keyId = RazorpayService.getKeyId();
    const currency = DEFAULT_BILLING_CURRENCY; // USD
    const growthAmount = 7; // $7.00 USD

    return res.json({
      success: true,
      data: {
        isConfigured,
        keyId,
        currency,
        growthAmount,
        currencySymbol: "$",
      },
    });
  } catch (error) {
    console.error("getConfig error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Get available plans for a business (public or restricted to business allocation)
 */
exports.getAvailablePlans = async (req, res) => {
  try {
    const { businessId } = req.query;
    const data = await SubscriptionService.getAvailablePlansForBusiness(businessId);
    return res.json({ success: true, data });
  } catch (error) {
    console.error("getAvailablePlans error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Create a Razorpay order for subscription (e.g. Growth $7 USD, or custom allocated tier).
 * Strictly Owner/Admin only. Amount and currency are decided by server from SubscriptionTier.
 */
exports.createSubscriptionOrder = async (req, res) => {
  try {
    const { businessId, billingDetails, planKey: reqPlanKey } = req.body;
    const userId = req.user.userId;
    const userRole = req.user.role;

    if (!businessId) {
      return res.status(400).json({ success: false, message: "businessId is required." });
    }

    const isAuthorized = await checkIsOwnerOrAdmin(businessId, userId, userRole);
    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Only the business Owner or Admin can initiate subscription payments.",
      });
    }

    const business = await prisma.business.findUnique({
      where: { id: businessId },
      include: {
        settings: true,
        owner: { select: { id: true, name: true, email: true } },
      },
    });

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found." });
    }

    if (!RazorpayService.isConfigured()) {
      return res.status(400).json({
        success: false,
        message: "Razorpay API credentials are not configured on the server. Please verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in backend/.env.",
      });
    }

    // Determine target plan
    const planKey = (reqPlanKey || "growth").trim().toLowerCase();

    // Check if business has allocation restriction
    if (Array.isArray(business.allocatedPlans) && business.allocatedPlans.length > 0) {
      if (!business.allocatedPlans.includes(planKey)) {
        return res.status(403).json({
          success: false,
          message: `The plan '${planKey}' is not allocated to this business.`,
        });
      }
    }

    // Find tier in subscription_tiers
    const tier = await prisma.subscriptionTier.findUnique({
      where: { planKey },
    });

    if (!tier || !tier.isActive) {
      return res.status(400).json({
        success: false,
        message: `Subscription plan '${planKey}' is not active or available.`,
      });
    }

    // Save billing details to business record
    if (billingDetails) {
      await prisma.business.update({
        where: { id: businessId },
        data: {
          legalName: billingDetails.name || business.settings?.companyName || business.legalName || business.name,
          billingEmail: billingDetails.email || business.settings?.email || business.billingEmail,
          billingPhone: billingDetails.phone || business.settings?.phone || business.billingPhone,
          billingAddress: billingDetails.address || business.settings?.address || business.billingAddress,
          billingTaxId: billingDetails.taxId || business.settings?.trn || business.billingTaxId,
        },
      });
    }

    // Server-enforced amount and currency
    const currency = tier.currency || "USD";
    const amountMinor = tier.amountMinor > 0 ? tier.amountMinor : Math.round(Number(tier.priceUsd) * 100);
    const displayAmount = Number(tier.priceUsd);

    if (amountMinor <= 0) {
      return res.status(400).json({
        success: false,
        message: `Plan '${tier.name}' has zero price. Please activate it directly without payment.`,
      });
    }

    const receipt = `sub_${planKey.slice(0, 4)}_${businessId.slice(0, 6)}_${Date.now()}`.slice(0, 40);

    const contactName =
      billingDetails?.name?.trim() ||
      business.settings?.companyName?.trim() ||
      business.owner?.name?.trim() ||
      req.user.name ||
      business.name;

    const contactEmail =
      billingDetails?.email?.trim() ||
      business.settings?.email?.trim() ||
      business.billingEmail?.trim() ||
      business.owner?.email?.trim() ||
      req.user.email ||
      "";

    const contactPhone =
      billingDetails?.phone?.trim() ||
      business.settings?.phone?.trim() ||
      business.billingPhone?.trim() ||
      "";

    const order = await RazorpayService.createOrder({
      amount: amountMinor,
      currency,
      receipt,
      notes: {
        businessId,
        businessName: business.name,
        planKey,
        planName: tier.name,
        durationDays: String(tier.durationDays || 30),
        maxUsers: String(tier.maxUsers || 5),
        duration: `${tier.durationDays || 30} Days`,
        userId,
        contactName,
        contactEmail,
      },
    });

    return res.json({
      success: true,
      data: {
        orderId: order.id,
        amount: order.amount,
        displayAmount,
        currency: order.currency,
        currencySymbol: "$",
        keyId: RazorpayService.getKeyId(),
        businessName: business.name,
        planKey: tier.planKey,
        planName: tier.name,
        durationText: `${tier.durationDays || 30} Days ($${displayAmount} USD)`,
        prefill: {
          name: contactName,
          email: contactEmail,
          contact: contactPhone,
        },
      },
    });
  } catch (error) {
    console.error("createSubscriptionOrder error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Verify Razorpay payment signature and activate subscription.
 * Saves payment record in subscription_payments and updates business_subscriptions.
 */
exports.verifySubscriptionPayment = async (req, res) => {
  try {
    const {
      businessId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      planKey: directPlanKey,
    } = req.body;
    const userId = req.user.userId;
    const userRole = req.user.role;

    if (!businessId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        success: false,
        message: "Missing payment verification parameters (orderId, paymentId, signature).",
      });
    }

    const isAuthorized = await checkIsOwnerOrAdmin(businessId, userId, userRole);
    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Only the business Owner or Admin can verify subscription payments.",
      });
    }

    // Cryptographic signature check with timing-safe comparison
    const isValid = RazorpayService.verifySignature({
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    });

    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: "Payment verification failed. Cryptographic signature mismatch.",
      });
    }

    // Attempt to read order notes for dynamic tier information
    let planKey = directPlanKey || "growth";
    let orderNotes = null;
    try {
      const rzpOrder = await RazorpayService.getOrder(razorpay_order_id);
      if (rzpOrder?.notes?.planKey) {
        planKey = rzpOrder.notes.planKey;
      }
      orderNotes = rzpOrder?.notes;
    } catch (e) {
      // Keep planKey from direct or default
    }

    // Fetch tier
    const tier = await prisma.subscriptionTier.findUnique({
      where: { planKey },
    });

    const durationDays = tier?.durationDays || 30;
    const planName = tier?.name || "Growth Plan";
    const amountMinor = tier?.amountMinor || 700;
    const currency = tier?.currency || "USD";

    // Record payment in subscription_payments table
    await prisma.subscriptionPayment.upsert({
      where: { razorpayPaymentId: razorpay_payment_id },
      update: {
        status: "paid",
        paidAt: new Date(),
      },
      create: {
        businessId,
        razorpayPaymentId: razorpay_payment_id,
        amountMinor,
        currency,
        status: "paid",
        paidAt: new Date(),
      },
    });

    // Check existing subscription to extend seamlessly
    const now = new Date();
    const existingSub = await prisma.subscription.findUnique({
      where: { businessId },
    });

    const baseDate = (existingSub?.expiresAt && new Date(existingSub.expiresAt) > now)
      ? new Date(existingSub.expiresAt)
      : new Date(now);

    const expiresAt = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

    // Mark previous free trial rows in business_subscriptions as completed
    await prisma.businessSubscription.updateMany({
      where: {
        businessId,
        planKey: "free_trial",
        status: { in: ["trialing", "active"] },
      },
      data: { status: "completed" },
    });

    // Save / update subscription in business_subscriptions
    await prisma.businessSubscription.create({
      data: {
        businessId,
        planKey,
        currency,
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: expiresAt,
        cancelAtPeriodEnd: false,
      },
    });

    // Activate in SubscriptionService (legacy sync + business.isActive = true)
    const subscription = await SubscriptionService.activateSubscription(businessId, {
      durationDays,
      planName: `${planName} ($${(amountMinor / 100).toFixed(2)})`,
      notes: `Active ${planName}. Razorpay Payment ID: ${razorpay_payment_id}, Order ID: ${razorpay_order_id}`,
    });

    return res.json({
      success: true,
      message: `Payment confirmed! Your business ${planName} is now active for ${durationDays} days.`,
      data: {
        subscription,
        businessId,
        paymentId: razorpay_payment_id,
        planKey,
        planName,
      },
    });
  } catch (error) {
    console.error("verifySubscriptionPayment error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Activate Free Trial on Growth Plan or custom trial tier (no payment upfront).
 */
exports.activateGrowthTrial = async (req, res) => {
  try {
    const { businessId, planKey: reqPlanKey } = req.body;
    const userId = req.user.userId;
    const userRole = req.user.role;

    if (!businessId) {
      return res.status(400).json({ success: false, message: "businessId is required." });
    }

    const isAuthorized = await checkIsOwnerOrAdmin(businessId, userId, userRole);
    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Only the business Owner or Admin can activate the trial.",
      });
    }

    const planKey = (reqPlanKey || "growth").trim().toLowerCase();

    // Verify allocation if business is restricted
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { allocatedPlans: true },
    });
    if (business && Array.isArray(business.allocatedPlans) && business.allocatedPlans.length > 0) {
      if (!business.allocatedPlans.includes(planKey)) {
        return res.status(403).json({
          success: false,
          message: `The plan '${planKey}' is not allocated to this business.`,
        });
      }
    }

    const tier = await prisma.subscriptionTier.findUnique({ where: { planKey } });
    const trialDays = tier?.trialDays || 7;
    const planName = tier?.name || "Growth Plan";

    const now = new Date();
    const trialEndAt = new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000);

    // Check if business has already active trial on this plan
    const existingSub = await prisma.businessSubscription.findFirst({
      where: {
        businessId,
        planKey,
        status: { in: ["trialing", "active"] },
      },
    });

    if (existingSub) {
      return res.status(400).json({
        success: false,
        message: `This business already has an active ${planName} or trial.`,
      });
    }

    // Mark previous free trial rows as completed
    await prisma.businessSubscription.updateMany({
      where: {
        businessId,
        planKey: "free_trial",
        status: { in: ["trialing", "active"] },
      },
      data: { status: "completed" },
    });

    // Create trial in business_subscriptions
    await prisma.businessSubscription.create({
      data: {
        businessId,
        planKey,
        currency: "USD",
        status: "trialing",
        trialEndAt,
        currentPeriodStart: now,
        currentPeriodEnd: trialEndAt,
      },
    });

    const subscription = await SubscriptionService.activateSubscription(businessId, {
      durationDays: trialDays,
      planName: `${planName} (${trialDays}-Day Trial)`,
      notes: `${planName} ${trialDays}-Day Free Trial activated.`,
    });

    return res.json({
      success: true,
      message: `${planName} ${trialDays}-Day Free Trial activated successfully!`,
      data: {
        subscription,
        businessId,
        trialEndAt,
      },
    });
  } catch (error) {
    console.error("activateGrowthTrial error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Activate 90-Day Free Trial ($0, up to 3 users, no payment required).
 */
exports.activateFreeTrial = async (req, res) => {
  try {
    const { businessId } = req.body;
    const userId = req.user.userId;
    const userRole = req.user.role;

    if (!businessId) {
      return res.status(400).json({ success: false, message: "businessId is required." });
    }

    const isAuthorized = await checkIsOwnerOrAdmin(businessId, userId, userRole);
    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Only the business Owner or Admin can activate the Free Trial.",
      });
    }

    const business = await prisma.business.findUnique({
      where: { id: businessId },
    });

    if (!business) {
      return res.status(404).json({ success: false, message: "Business not found." });
    }

    if (business.freeTrialUsed) {
      return res.status(400).json({
        success: false,
        message: "The 90-day Free Trial has already been used for this business.",
      });
    }

    const now = new Date();
    const trialEndAt = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000); // 90 days

    // Mark free_trial_used on business
    await prisma.business.update({
      where: { id: businessId },
      data: {
        freeTrialUsed: true,
        freeTrialUsedAt: now,
      },
    });

    // Record in business_subscriptions
    await prisma.businessSubscription.create({
      data: {
        businessId,
        planKey: "free_trial",
        currency: "USD",
        status: "trialing",
        trialEndAt,
        currentPeriodStart: now,
        currentPeriodEnd: trialEndAt,
      },
    });

    const subscription = await SubscriptionService.activateSubscription(businessId, {
      durationDays: 90,
      planName: "Free Trial (90-Day)",
      notes: "Free Trial activated directly from subscription page (90 Days, Up to 3 users).",
    });

    return res.json({
      success: true,
      message: "Free Trial (90-Day) activated successfully!",
      data: {
        subscription,
        businessId,
        trialEndAt,
      },
    });
  } catch (error) {
    console.error("activateFreeTrial error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

const prisma = require("../config/prisma");

//////////////////////////////////////////////////////
// SUBSCRIPTION SERVICE LAYER
//////////////////////////////////////////////////////

class SubscriptionService {
  /**
   * Get subscription details for a business
   * @param {string} businessId - Business ID
   * @returns {Promise<Object>} Subscription details
   */
  static async getSubscription(businessId) {
    let subscription = await prisma.subscription.findUnique({
      where: { businessId },
      include: {
        business: {
          select: { ownerId: true },
        },
      },
    });

    if (!subscription) {
      throw new Error("Subscription not found for this business");
    }

    if (subscription.business?.ownerId) {
      const { syncUserTrialStatus } = require("./trialSyncService");
      await syncUserTrialStatus(subscription.business.ownerId);
      subscription = await prisma.subscription.findUnique({
        where: { businessId },
      });
    }

    // Calculate remaining days
    const now = new Date();
    const expiresAt = new Date(subscription.expiresAt);
    const remainingDays = Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24));

    return {
      ...subscription,
      remainingDays: Math.max(0, remainingDays),
      isActive: subscription.status === "ACTIVE" && expiresAt > now,
    };
  }

  /**
   * Activate subscription for a business
   * @param {string} businessId - Business ID
   * @param {Object} options - Activation options
   * @returns {Promise<Object>} Updated subscription
   */
  static async activateSubscription(businessId, options = {}) {
    const { durationMonths, durationDays, planName, notes } = options;
    
    const existingSub = await prisma.subscription.findUnique({
      where: { businessId },
    });

    const now = new Date();
    // If currently active and unexpired, extend from current expiry date; otherwise start from now
    const baseDate = (existingSub?.expiresAt && new Date(existingSub.expiresAt) > now)
      ? new Date(existingSub.expiresAt)
      : new Date(now);

    let expiresAt = new Date(baseDate);

    if (durationDays !== undefined && durationDays !== null && Number(durationDays) > 0) {
      expiresAt = new Date(baseDate.getTime() + Number(durationDays) * 24 * 60 * 60 * 1000);
    } else if (durationMonths !== undefined && durationMonths !== null && Number(durationMonths) > 0) {
      expiresAt.setMonth(expiresAt.getMonth() + Number(durationMonths));
    } else {
      // Default to 1 month (30 days)
      expiresAt = new Date(baseDate.getTime() + 30 * 24 * 60 * 60 * 1000);
    }

    const subscription = await prisma.subscription.upsert({
      where: { businessId },
      update: {
        status: "ACTIVE",
        startDate: existingSub?.startDate || now,
        expiresAt,
        planName: planName || "Standard",
        notes: notes || null,
      },
      create: {
        businessId,
        status: "ACTIVE",
        startDate: now,
        expiresAt,
        planName: planName || "Standard",
        notes: notes || null,
      },
    });

    // Sync business isActive status and trial flag
    const lowerPlan = String(planName || "").toLowerCase();
    let planKey = "growth";
    let isTrial = false;

    if (lowerPlan.includes("90") || (lowerPlan.includes("free") && !lowerPlan.includes("growth"))) {
      planKey = "free_trial";
      isTrial = true;
    } else if (lowerPlan.includes("growth") || lowerPlan.includes("7")) {
      planKey = "growth";
      isTrial = lowerPlan.includes("trial");
    } else if (lowerPlan.includes("custom") || lowerPlan.includes("enterprise")) {
      planKey = "custom";
      isTrial = false;
    }

    if (planKey === "free_trial") {
      await prisma.business.update({
        where: { id: businessId },
        data: {
          isActive: true,
          freeTrialUsed: true,
          freeTrialUsedAt: now,
        },
      });
    } else {
      await prisma.business.update({
        where: { id: businessId },
        data: { isActive: true },
      });
    }

    // Sync business_subscriptions
    const latestBizSub = await prisma.businessSubscription.findFirst({
      where: { businessId },
      orderBy: { createdAt: "desc" },
    });

    if (latestBizSub) {
      await prisma.businessSubscription.update({
        where: { id: latestBizSub.id },
        data: {
          planKey,
          status: isTrial ? "trialing" : "active",
          currentPeriodStart: now,
          currentPeriodEnd: expiresAt,
          trialEndAt: isTrial ? expiresAt : null,
        },
      });
    } else {
      await prisma.businessSubscription.create({
        data: {
          businessId,
          planKey,
          currency: "USD",
          status: isTrial ? "trialing" : "active",
          currentPeriodStart: now,
          currentPeriodEnd: expiresAt,
          trialEndAt: isTrial ? expiresAt : null,
        },
      });
    }

    return subscription;
  }

  /**
   * Extend subscription for a business
   * @param {string} businessId - Business ID
   * @param {Object} options - Extension options
   * @returns {Promise<Object>} Updated subscription
   */
  static async extendSubscription(businessId, options = {}) {
    const { durationMonths, durationDays, planName, notes } = options;
    
    const currentSubscription = await prisma.subscription.findUnique({
      where: { businessId },
    });

    if (!currentSubscription) {
      throw new Error("Subscription not found for this business");
    }

    const now = new Date();
    let baseDate;

    // If subscription is active and not expired, extend from current expiry
    // If expired, inactive, or has no expiry, extend starting from current date
    if (
      currentSubscription.status === "ACTIVE" &&
      currentSubscription.expiresAt &&
      new Date(currentSubscription.expiresAt) > now
    ) {
      baseDate = new Date(currentSubscription.expiresAt);
    } else {
      baseDate = now;
    }

    let newExpiresAt = new Date(baseDate);
    if (durationDays !== undefined && durationDays !== null && Number(durationDays) > 0) {
      newExpiresAt = new Date(baseDate.getTime() + Number(durationDays) * 24 * 60 * 60 * 1000);
    } else if (durationMonths !== undefined && durationMonths !== null && Number(durationMonths) > 0) {
      newExpiresAt.setMonth(newExpiresAt.getMonth() + Number(durationMonths));
    } else {
      newExpiresAt.setMonth(newExpiresAt.getMonth() + 1);
    }

    const updatedSubscription = await prisma.subscription.update({
      where: { businessId },
      data: {
        status: "ACTIVE",
        startDate: currentSubscription.startDate || now,
        expiresAt: newExpiresAt,
        planName: planName || currentSubscription.planName || "Standard",
        notes: notes !== undefined ? notes : currentSubscription.notes,
      },
    });

    // Ensure business is active
    await prisma.business.update({
      where: { id: businessId },
      data: { isActive: true },
    });

    return updatedSubscription;
  }

  /**
   * Deactivate subscription for a business
   * @param {string} businessId - Business ID
   * @returns {Promise<Object>} Updated subscription
   */
  static async deactivateSubscription(businessId) {
    const subscription = await prisma.subscription.update({
      where: { businessId },
      data: {
        status: "INACTIVE",
      },
    });

    // Deactivate business
    await prisma.business.update({
      where: { id: businessId },
      data: { isActive: false },
    });

    return subscription;
  }

  /**
   * Update subscription plan and details for a business
   * @param {string} businessId - Business ID
   * @param {Object} options - Plan update options
   * @returns {Promise<Object>} Updated subscription
   */
  static async updatePlan(businessId, options = {}) {
    const { planName, notes, expiresAt, status } = options;

    const currentSubscription = await prisma.subscription.findUnique({
      where: { businessId },
    });

    if (!currentSubscription) {
      throw new Error("Subscription not found for this business");
    }

    const updateData = {};
    if (planName) updateData.planName = planName;
    if (notes !== undefined) updateData.notes = notes;
    if (expiresAt !== undefined) {
      updateData.expiresAt = expiresAt ? new Date(expiresAt) : null;
    }
    if (status) {
      updateData.status = status;
      if (status === "ACTIVE") {
        await prisma.business.update({
          where: { id: businessId },
          data: { isActive: true },
        });
      }
    }

    const updatedSubscription = await prisma.subscription.update({
      where: { businessId },
      data: updateData,
    });

    return updatedSubscription;
  }

  /**
   * Check if business has active subscription
   * @param {string} businessId - Business ID
   * @returns {Promise<boolean>} True if subscription is active
   */
  static async isSubscriptionActive(businessId) {
    try {
      const subscription = await prisma.subscription.findUnique({
        where: { businessId },
        include: {
          business: {
            select: { ownerId: true },
          },
        },
      });

      if (!subscription) {
        return false;
      }

      if (subscription.business?.ownerId) {
        const { syncUserTrialStatus } = require("./trialSyncService");
        await syncUserTrialStatus(subscription.business.ownerId);
      }

      // Reload fresh subscription state
      const freshSub = await prisma.subscription.findUnique({
        where: { businessId },
      });

      if (!freshSub) {
        return false;
      }

      const now = new Date();
      const expiresAt = freshSub.expiresAt ? new Date(freshSub.expiresAt) : null;
      
      return freshSub.status === "ACTIVE" && Boolean(expiresAt && expiresAt > now);
    } catch (error) {
      console.error("Error checking subscription:", error);
      return false;
    }
  }

  /**
   * Get all subscriptions (admin only)
   * @param {Object} filters - Filter options
   * @returns {Promise<Array>} Array of subscriptions
   */
  static async getAllSubscriptions(filters = {}) {
    const { status, page = 1, limit = 100 } = filters;
    
    const where = status ? { status } : {};
    
    const subscriptions = await prisma.subscription.findMany({
      where,
      include: {
        business: {
          select: {
            id: true,
            name: true,
            legalName: true,
            countryCode: true,
            currencyCode: true,
            isActive: true,
            createdAt: true,
            owner: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
            _count: {
              select: {
                users: true,
                invoices: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    });

    // Add computed fields
    const now = new Date();
    return subscriptions.map(sub => {
      const expiresAt = sub.expiresAt ? new Date(sub.expiresAt) : null;
      const remainingDays = expiresAt ? Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24)) : null;
      const isTermActive = sub.status === "ACTIVE" && Boolean(expiresAt && expiresAt > now);
      return {
        ...sub,
        remainingDays: remainingDays !== null ? Math.max(0, remainingDays) : null,
        isActive: isTermActive,
      };
    });
  }

  /**
   * Get subscription statistics for super admin dashboard
   * @returns {Promise<Object>} Statistics summary
   */
  static async getSubscriptionStats() {
    const now = new Date();
    const in7Days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const [
      totalBusinesses,
      activeBusinesses,
      totalSubscriptions,
      allSubscriptions,
    ] = await Promise.all([
      prisma.business.count(),
      prisma.business.count({ where: { isActive: true } }),
      prisma.subscription.count(),
      prisma.subscription.findMany({
        select: {
          id: true,
          status: true,
          expiresAt: true,
          planName: true,
        },
      }),
    ]);

    let activeCount = 0;
    let expiredCount = 0;
    let inactiveCount = 0;
    let expiringSoonCount = 0;
    const planBreakdown = {};

    for (const sub of allSubscriptions) {
      const plan = sub.planName || "Default";
      planBreakdown[plan] = (planBreakdown[plan] || 0) + 1;

      const expiresAt = sub.expiresAt ? new Date(sub.expiresAt) : null;
      const isDateValid = Boolean(expiresAt && expiresAt > now);

      if (sub.status === "ACTIVE" && isDateValid) {
        activeCount++;
        if (expiresAt && expiresAt <= in7Days) {
          expiringSoonCount++;
        }
      } else if (sub.status === "EXPIRED" || (sub.status === "ACTIVE" && expiresAt && expiresAt <= now)) {
        expiredCount++;
      } else {
        inactiveCount++;
      }
    }

    return {
      totalBusinesses,
      activeBusinesses,
      totalSubscriptions,
      activeSubscriptions: activeCount,
      expiredSubscriptions: expiredCount,
      inactiveSubscriptions: inactiveCount,
      expiringSoon: expiringSoonCount,
      statusBreakdown: {
        ACTIVE: activeCount,
        EXPIRED: expiredCount,
        INACTIVE: inactiveCount,
      },
      planBreakdown,
    };
  }

  /**
   * Get all registered businesses with tenant & subscription info
   * @param {Object} filters - Filter options
   * @returns {Promise<Object>} Businesses list with pagination
   */
  static async getAllBusinesses(filters = {}) {
    const { search, isActive, page = 1, limit = 100 } = filters;
    const where = {};

    if (isActive !== undefined && isActive !== null && isActive !== "") {
      where.isActive = isActive === true || isActive === "true";
    }

    if (search && search.trim()) {
      const term = search.trim();
      where.OR = [
        { name: { contains: term, mode: "insensitive" } },
        { legalName: { contains: term, mode: "insensitive" } },
        { owner: { email: { contains: term, mode: "insensitive" } } },
        { owner: { name: { contains: term, mode: "insensitive" } } },
      ];
    }

    const [total, businesses] = await Promise.all([
      prisma.business.count({ where }),
      prisma.business.findMany({
        where,
        include: {
          subscription: true,
          owner: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
          _count: {
            select: {
              users: true,
              invoices: true,
              bills: true,
              customers: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const now = new Date();
    const formatted = businesses.map((biz) => {
      let subInfo = null;
      if (biz.subscription) {
        const expiresAt = biz.subscription.expiresAt ? new Date(biz.subscription.expiresAt) : null;
        const remainingDays = expiresAt ? Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24)) : null;
        subInfo = {
          ...biz.subscription,
          remainingDays: remainingDays !== null ? Math.max(0, remainingDays) : null,
          isActuallyActive: biz.subscription.status === "ACTIVE" && Boolean(expiresAt && expiresAt > now),
        };
      }
      return {
        ...biz,
        subscription: subInfo,
      };
    });

    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      businesses: formatted,
    };
  }

  /**
   * Toggle business active status
   * @param {string} businessId - Business ID
   * @returns {Promise<Object>} Updated business
   */
  static async toggleBusinessStatus(businessId) {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business) {
      throw new Error("Business not found");
    }

    const nextState = !business.isActive;
    const updated = await prisma.business.update({
      where: { id: businessId },
      data: { isActive: nextState },
    });

    return updated;
  }

  /**
   * Allocate ERP functional modules to a business
   * @param {string} businessId - Business ID
   * @param {string[]} modules - Array of module keys
   * @returns {Promise<Object>} Updated business
   */
  static async allocateModules(businessId, modules) {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business) {
      throw new Error("Business not found");
    }

    const updated = await prisma.business.update({
      where: { id: businessId },
      data: {
        allocatedModules: Array.isArray(modules) ? modules : [],
      },
    });

    return updated;
  }

  /**
   * Get all platform users across all tenants
   * @param {Object} filters
   * @returns {Promise<Object>}
   */
  static async getAllUsers(filters = {}) {
    const { search, isActive, page = 1, limit = 100 } = filters;
    const where = {};

    if (isActive !== undefined && isActive !== null && isActive !== "") {
      where.isActive = isActive === true || isActive === "true";
    }

    if (search && search.trim()) {
      const term = search.trim();
      where.OR = [
        { name: { contains: term, mode: "insensitive" } },
        { email: { contains: term, mode: "insensitive" } },
      ];
    }

    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          isActive: true,
          createdAt: true,
          memberships: {
            include: {
              business: { select: { id: true, name: true } },
              role: { select: { id: true, name: true } },
            },
          },
          businessesOwned: {
            select: {
              id: true,
              name: true,
              isActive: true,
              subscription: {
                select: {
                  id: true,
                  planName: true,
                  status: true,
                  startDate: true,
                  expiresAt: true,
                  notes: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      users,
    };
  }

  /**
   * Toggle user active status
   * @param {string} userId
   * @returns {Promise<Object>}
   */
  static async toggleUserStatus(userId) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new Error("User not found");
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { isActive: !user.isActive },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
      },
    });

    return updated;
  }

  /**
   * Create a platform user
   * @param {Object} data
   * @returns {Promise<Object>}
   */
  static async createUser(data) {
    const bcrypt = require("bcryptjs");
    const { name, email, password, role = "USER" } = data;

    if (!name || !email || !password) {
      throw new Error("Name, email, and password are required");
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new Error("User with this email already exists");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        name,
        email,
        password: hashedPassword,
        role,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    return user;
  }

  /**
   * Get all system permissions grouped by module
   * @returns {Promise<Array>}
   */
  static async getAllPermissions() {
    const permissions = await prisma.permission.findMany({
      include: {
        module: {
          select: { id: true, name: true },
        },
      },
      orderBy: [{ moduleId: "asc" }, { action: "asc" }],
    });

    // Group by module
    const grouped = {};
    for (const p of permissions) {
      const modName = p.module?.name || "General";
      if (!grouped[modName]) {
        grouped[modName] = {
          moduleId: p.moduleId,
          moduleName: modName,
          permissions: [],
        };
      }
      grouped[modName].permissions.push({
        id: p.id,
        action: p.action,
      });
    }

    return Object.values(grouped);
  }

  /**
   * Send a deadline notice email to the business owner
   */
  static async sendDeadlineNotice(businessId) {
    const { sendSubscriptionDeadlineEmail } = require("../utils/mailer");
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      include: {
        subscription: true,
        owner: { select: { name: true, email: true } },
      },
    });

    if (!business) {
      throw new Error("Business not found");
    }

    if (!business.owner || !business.owner.email) {
      throw new Error("Business owner email not found");
    }

    const sub = business.subscription;
    const now = new Date();
    const expiresAt = sub?.expiresAt ? new Date(sub.expiresAt) : null;
    const daysRemaining = expiresAt ? Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24)) : 0;
    const isExpired = sub?.status === "EXPIRED" || Boolean(expiresAt && expiresAt <= now);

    const result = await sendSubscriptionDeadlineEmail(business.owner.email, business.owner.name, business.name, expiresAt, Math.max(0, daysRemaining), isExpired, business.id);

    return {
      success: true,
      email: business.owner.email,
      businessName: business.name,
      daysRemaining: Math.max(0, daysRemaining),
      isExpired,
      messageId: result?.messageId,
    };
  }

  /**
   * Check and notify all subscriptions that are nearing deadline or expired
   */
  static async checkAndNotifyExpiringSubscriptions() {
    const { sendSubscriptionDeadlineEmail } = require("../utils/mailer");
    const now = new Date();
    const in7Days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const subscriptions = await prisma.subscription.findMany({
      where: {
        status: "ACTIVE",
        expiresAt: {
          lte: in7Days,
        },
      },
      include: {
        business: {
          include: {
            owner: { select: { name: true, email: true } },
          },
        },
      },
    });

    const results = [];
    for (const sub of subscriptions) {
      if (!sub.business?.owner?.email) continue;
      const expiresAt = sub.expiresAt ? new Date(sub.expiresAt) : null;
      const daysRemaining = expiresAt ? Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24)) : 0;
      const isExpired = daysRemaining <= 0;

      try {
        const mailRes = await sendSubscriptionDeadlineEmail(sub.business.owner.email, sub.business.owner.name, sub.business.name, expiresAt, Math.max(0, daysRemaining), isExpired, sub.business.id);
        results.push({
          businessId: sub.businessId,
          email: sub.business.owner.email,
          success: true,
          messageId: mailRes?.messageId,
        });
      } catch (err) {
        results.push({
          businessId: sub.businessId,
          email: sub.business.owner.email,
          success: false,
          error: err.message,
        });
      }
    }

    return {
      totalEvaluated: subscriptions.length,
      sentCount: results.filter(r => r.success).length,
      results,
    };
  }

  /**
   * Allocate subscription plans to a business.
   * If plans is empty array, it resets to default (public plans visible).
   * @param {string} businessId
   * @param {string[]} planKeys
   */
  static async allocatePlans(businessId, planKeys) {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business) {
      throw new Error("Business not found");
    }

    const updated = await prisma.business.update({
      where: { id: businessId },
      data: {
        allocatedPlans: Array.isArray(planKeys) ? planKeys : [],
      },
    });

    return updated;
  }

  /**
   * Get all subscription tiers with allocation telemetry.
   */
  static async getAllTiers() {
    const tiers = await prisma.subscriptionTier.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    const businesses = await prisma.business.findMany({
      select: {
        id: true,
        name: true,
        legalName: true,
        isActive: true,
        allocatedPlans: true,
      },
      orderBy: { name: "asc" },
    });

    const tiersWithAllocation = tiers.map((tier) => {
      const allocatedBiz = businesses.filter(
        (b) => Array.isArray(b.allocatedPlans) && b.allocatedPlans.includes(tier.planKey)
      );
      return {
        ...tier,
        priceUsd: Number(tier.priceUsd),
        allocatedBusinesses: allocatedBiz.map((b) => ({
          id: b.id,
          name: b.name,
          legalName: b.legalName,
          isActive: b.isActive,
        })),
        allocatedCount: allocatedBiz.length,
      };
    });

    return {
      tiers: tiersWithAllocation,
      total: tiers.length,
      allBusinesses: businesses.map((b) => ({
        id: b.id,
        name: b.name,
        legalName: b.legalName,
        isActive: b.isActive,
        allocatedPlans: b.allocatedPlans || [],
      })),
    };
  }

  /**
   * Create a new subscription tier
   */
  static async createTier(data) {
    const {
      name,
      planKey: rawPlanKey,
      tagline,
      priceUsd = 0,
      interval = "month",
      durationDays = 30,
      trialDays = 0,
      maxUsers = 5,
      features = [],
      isActive = true,
      isPublic = true,
      sortOrder = 0,
      allocatedBusinessIds = [],
    } = data;

    if (!name || !name.trim()) {
      throw new Error("Tier name is required");
    }

    const cleanName = name.trim();
    const planKey = (rawPlanKey && rawPlanKey.trim())
      ? rawPlanKey.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_")
      : cleanName.toLowerCase().replace(/[^a-z0-9_]/g, "_");

    const existing = await prisma.subscriptionTier.findUnique({
      where: { planKey },
    });
    if (existing) {
      throw new Error(`Plan key '${planKey}' already exists. Please choose a different unique key.`);
    }

    const parsedPrice = parseFloat(priceUsd) || 0;
    const amountMinor = Math.round(parsedPrice * 100);

    const parsedFeatures = Array.isArray(features)
      ? features.map((f) => String(f).trim()).filter(Boolean)
      : typeof features === "string"
      ? features.split("\n").map((f) => f.trim()).filter(Boolean)
      : [];

    const tier = await prisma.subscriptionTier.create({
      data: {
        name: cleanName,
        planKey,
        tagline: tagline ? tagline.trim() : null,
        priceUsd: parsedPrice,
        amountMinor,
        currency: "USD",
        interval,
        durationDays: parseInt(durationDays) || 30,
        trialDays: parseInt(trialDays) || 0,
        maxUsers: parseInt(maxUsers) || 5,
        features: parsedFeatures,
        isActive: Boolean(isActive),
        isPublic: Boolean(isPublic),
        sortOrder: parseInt(sortOrder) || 0,
      },
    });

    if (Array.isArray(allocatedBusinessIds) && allocatedBusinessIds.length > 0) {
      await SubscriptionService.allocateTierToBusinesses(tier.id, allocatedBusinessIds);
    }

    return tier;
  }

  /**
   * Update an existing subscription tier
   */
  static async updateTier(id, data) {
    const tier = await prisma.subscriptionTier.findUnique({ where: { id } });
    if (!tier) {
      throw new Error("Subscription tier not found");
    }

    const updateData = {};
    if (data.name !== undefined) updateData.name = data.name.trim();
    if (data.tagline !== undefined) updateData.tagline = data.tagline ? data.tagline.trim() : null;
    if (data.priceUsd !== undefined) {
      const parsedPrice = parseFloat(data.priceUsd) || 0;
      updateData.priceUsd = parsedPrice;
      updateData.amountMinor = Math.round(parsedPrice * 100);
    }
    if (data.interval !== undefined) updateData.interval = data.interval;
    if (data.durationDays !== undefined) updateData.durationDays = parseInt(data.durationDays) || 30;
    if (data.trialDays !== undefined) updateData.trialDays = parseInt(data.trialDays) || 0;
    if (data.maxUsers !== undefined) updateData.maxUsers = parseInt(data.maxUsers) || 5;
    if (data.features !== undefined) {
      updateData.features = Array.isArray(data.features)
        ? data.features.map((f) => String(f).trim()).filter(Boolean)
        : typeof data.features === "string"
        ? data.features.split("\n").map((f) => f.trim()).filter(Boolean)
        : [];
    }
    if (data.isActive !== undefined) updateData.isActive = Boolean(data.isActive);
    if (data.isPublic !== undefined) updateData.isPublic = Boolean(data.isPublic);
    if (data.sortOrder !== undefined) updateData.sortOrder = parseInt(data.sortOrder) || 0;

    const updated = await prisma.subscriptionTier.update({
      where: { id },
      data: updateData,
    });

    if (Array.isArray(data.allocatedBusinessIds)) {
      await SubscriptionService.allocateTierToBusinesses(id, data.allocatedBusinessIds);
    }

    return updated;
  }

  /**
   * Delete or deactivate subscription tier
   */
  static async deleteTier(id) {
    const tier = await prisma.subscriptionTier.findUnique({ where: { id } });
    if (!tier) {
      throw new Error("Subscription tier not found");
    }

    if (["free_trial", "growth"].includes(tier.planKey)) {
      throw new Error(`System core tier '${tier.name}' cannot be deleted. You can mark it inactive if needed.`);
    }

    // Clean up allocated_plans on businesses that have this tier
    const businessesWithTier = await prisma.business.findMany({
      where: { allocatedPlans: { has: tier.planKey } },
      select: { id: true, allocatedPlans: true },
    });

    for (const b of businessesWithTier) {
      const filtered = b.allocatedPlans.filter((k) => k !== tier.planKey);
      await prisma.business.update({
        where: { id: b.id },
        data: { allocatedPlans: filtered },
      });
    }

    return await prisma.subscriptionTier.delete({ where: { id } });
  }

  /**
   * Allocate a specific tier to a list of businesses (and unallocate from those not in the list)
   */
  static async allocateTierToBusinesses(tierId, businessIds) {
    const tier = await prisma.subscriptionTier.findUnique({ where: { id: tierId } });
    if (!tier) {
      throw new Error("Subscription tier not found");
    }

    const targetSet = new Set(Array.isArray(businessIds) ? businessIds : []);
    const allBusinesses = await prisma.business.findMany({
      select: { id: true, allocatedPlans: true },
    });

    for (const b of allBusinesses) {
      const currentPlans = Array.isArray(b.allocatedPlans) ? [...b.allocatedPlans] : [];
      const hasPlan = currentPlans.includes(tier.planKey);
      const shouldHave = targetSet.has(b.id);

      if (shouldHave && !hasPlan) {
        currentPlans.push(tier.planKey);
        await prisma.business.update({
          where: { id: b.id },
          data: { allocatedPlans: currentPlans },
        });
      } else if (!shouldHave && hasPlan) {
        const filtered = currentPlans.filter((k) => k !== tier.planKey);
        await prisma.business.update({
          where: { id: b.id },
          data: { allocatedPlans: filtered },
        });
      }
    }

    return { success: true, tierKey: tier.planKey, allocatedCount: targetSet.size };
  }

  /**
   * Get available subscription tiers for a business.
   * If business has allocatedPlans > 0, ONLY those allocated plans are returned.
   * If allocatedPlans is empty, all active public plans are returned.
   */
  /**
   * Get available subscription tiers for a specific business.
   *
   * Business Rules:
   * 1. By default, every user/business sees the 3 standard packages:
   *    - Free Trial (90-Day Exploration, $0)
   *    - Growth Plan ($7 USD monthly, 5 users)
   *    - Enterprise (Custom Corporate Scale)
   *
   * 2. When admin adds a new tier and allocates it to a business:
   *    - That newly allocated tier REPLACES the default $7 Growth Plan.
   *    - Free Trial and Enterprise remain in place.
   *
   * 3. If another tier is allocated to that business:
   *    - That tier will also show alongside the other allocated tier(s).
   *
   * 4. If the admin explicitly allocates 'growth', 'growth' will also show.
   */
  static async getAvailablePlansForBusiness(businessId) {
    let allocatedPlans = [];
    let businessName = "";

    if (businessId) {
      const business = await prisma.business.findUnique({
        where: { id: businessId },
        select: { id: true, name: true, allocatedPlans: true },
      });
      if (business) {
        businessName = business.name;
        if (Array.isArray(business.allocatedPlans) && business.allocatedPlans.length > 0) {
          allocatedPlans = business.allocatedPlans;
        }
      }
    }

    // Fetch all active tiers in the system ordered by sortOrder then createdAt
    const allActiveTiers = await prisma.subscriptionTier.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    // Identify standard platform base tiers
    const freeTrialTier = allActiveTiers.find((t) => t.planKey === "free_trial");
    const growthTier = allActiveTiers.find((t) => t.planKey === "growth");
    const enterpriseTier = allActiveTiers.find((t) => t.planKey === "enterprise");

    // Filter for custom allocated tiers (excluding free_trial and enterprise from replacing the middle)
    const customAllocatedKeys = allocatedPlans.filter(
      (k) => k !== "free_trial" && k !== "enterprise"
    );

    let middleTiers = [];
    let hasCustomAllocation = false;

    if (customAllocatedKeys.length > 0) {
      hasCustomAllocation = true;
      // Allocated tiers REPLACE the default $7 Growth Plan
      // If admin explicitly included 'growth', it will be in customAllocatedKeys and thus included
      middleTiers = allActiveTiers.filter((t) => customAllocatedKeys.includes(t.planKey));
    } else {
      // By default, every user sees the $7 Growth Plan in the middle
      middleTiers = growthTier ? [growthTier] : [];
    }

    // Assemble tiers list: [Free Trial, ...MiddleTiers, Enterprise]
    const tiers = [];
    if (freeTrialTier) {
      tiers.push(freeTrialTier);
    }
    for (const mTier of middleTiers) {
      if (!tiers.some((t) => t.id === mTier.id)) {
        tiers.push(mTier);
      }
    }
    if (enterpriseTier && !tiers.some((t) => t.id === enterpriseTier.id)) {
      tiers.push(enterpriseTier);
    }

    return {
      businessId,
      businessName,
      isRestricted: hasCustomAllocation,
      allocatedPlans,
      tiers: tiers.map((t) => ({
        ...t,
        priceUsd: Number(t.priceUsd),
      })),
    };
  }
}

module.exports = SubscriptionService;

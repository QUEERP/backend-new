const prisma = require("../config/prisma");
const { successResponse, errorResponse } = require("../utils/response");
const { syncUserTrialStatus } = require("../services/trialSyncService");
const { enrichCustomersWithEmail } = require("../utils/crmHelper");

const businessSetupService = require("../services/BusinessSetupService");

//////////////////////////////////////////////////////
// CREATE BUSINESS
//////////////////////////////////////////////////////
exports.createBusiness = async (req, res) => {
  try {
    const { name, country, businessType, planName } = req.body;
    const userId = req.user.userId;

    if (!name || !country) {
      return errorResponse(res, "Business Name and Country are required.", 400);
    }

    const clientOrigin = req.headers.origin || req.headers.referer;
    const business = await businessSetupService.setupNewBusiness(name, country, businessType, userId, clientOrigin, planName);

    return successResponse(res, business, "Business created", 201);
  } catch (error) {
    console.error("Create business error:", error);
    return errorResponse(res, error.message, 500);
  }
};


//////////////////////////////////////////////////////
// GET COMPLETE DASHBOARD DATA
//////////////////////////////////////////////////////
exports.getMyData = async (req, res) => {
  try {
    const userId = req.user.userId;

    //////////////////////////////////////////////////////
    // SUPER ADMIN OVERRIDE
    //////////////////////////////////////////////////////
    if (userId === "subscription-admin" || req.user.role === "SUPER_ADMIN") {
      const allBusinesses = await prisma.business.findMany({
        include: {
          settings: true,
          customers: { take: 100 },
          invoices: {
            take: 100,
            include: { customer: true, items: true },
            orderBy: { createdAt: "desc" },
          },
          bills: {
            take: 100,
            include: { vendor: true, items: true },
            orderBy: { createdAt: "desc" },
          },
          users: {
            include: {
              user: { select: { id: true, name: true, email: true } },
              role: { include: { rolePermissions: { include: { permission: true } } } },
              userPermissions: { include: { permission: true } },
            },
          },
        },
      });

      return res.status(200).json({
        success: true,
        user: { name: "Super Admin", role: "SUPER_ADMIN", isActive: true },
        ownedBusinesses: allBusinesses,
        memberBusinesses: [],
      });
    }

    //////////////////////////////////////////////////////
    // SYNC 90-DAY TRIAL STATUS
    //////////////////////////////////////////////////////
    await syncUserTrialStatus(userId);

    //////////////////////////////////////////////////////
    // 1️⃣ LOGIN USER
    //////////////////////////////////////////////////////
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        activeBusinessId: true,
      },
    });

    //////////////////////////////////////////////////////
    // 2️⃣ BUSINESSES CREATED BY LOGIN USER (OWNER)
    //////////////////////////////////////////////////////
    const ownedBusinesses = await prisma.business.findMany({
      where: { ownerId: userId },

      include: {
        baseCurrency: true,
        settings: true,
        subscription: true,

        customers: { take: 100 },

        invoices: {
          take: 100,
          include: { customer: true, items: true },
          orderBy: { createdAt: "desc" },
        },
        bills: {
          take: 100,
          include: { vendor: true, items: true },
          orderBy: { createdAt: "desc" },
        },
        quotations: {
          take: 100,
          include: { customer: true },
          orderBy: { createdAt: "desc" },
        },

        //////////////////////////////////////////////////////
        // USERS + PERMISSIONS
        //////////////////////////////////////////////////////
        users: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },

            role: {
              include: {
                rolePermissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },

            userPermissions: {
              include: {
                permission: true,
              },
            },
          },
        },
      },
    });

    //////////////////////////////////////////////////////
    // 3️⃣ BUSINESSES WHERE USER IS MEMBER
    //////////////////////////////////////////////////////
    const memberships = await prisma.businessUser.findMany({
      where: {
        userId,
        isActive: true,
      },

      include: {
        role: {
          include: {
            rolePermissions: {
              include: {
                permission: true,
              },
            },
          },
        },

        userPermissions: {
          include: {
            permission: true,
          },
        },

        business: {
          include: {
            baseCurrency: true,
            settings: true,

            customers: { take: 100 },

            invoices: {
              take: 100,
              include: { customer: true, items: true },
              orderBy: { createdAt: "desc" },
            },
            bills: {
              take: 100,
              include: { vendor: true, items: true },
              orderBy: { createdAt: "desc" },
            },
            quotations: {
              take: 100,
              include: { customer: true },
              orderBy: { createdAt: "desc" },
            },
          },
        },
      },
    });

    //////////////////////////////////////////////////////
    // REMOVE DUPLICATE BUSINESSES
    //////////////////////////////////////////////////////
    const ownedIds = ownedBusinesses.map((b) => b.id);

    const memberBusinesses = memberships
      .map((m) => ({
        businessUserId: m.id,

        role: m.role,
        userPermissions: m.userPermissions,

        business: m.business,
      }))
      .filter((m) => !ownedIds.includes(m.business.id));

    //////////////////////////////////////////////////////
    // FINAL RESPONSE
    //////////////////////////////////////////////////////
    return res.status(200).json({
      success: true,

      user,

      ownedBusinesses,

      memberBusinesses,
    });

  } catch (err) {
    console.error(err);

    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};

exports.getBusinessById = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    if (userId !== "subscription-admin" && req.user.role !== "SUPER_ADMIN") {
      await syncUserTrialStatus(userId);
    }

    const business = await prisma.business.findFirst({
      where: {
        id,
        OR: [
          { ownerId: userId },
          {
            users: {
              some: {
                userId: userId,
                isActive: true,
              },
            },
          },
        ],
      },
      include: {
        users: true,
        settings: true,
        subscription: true,
        customers: {
          where: { isDeleted: false },
          include: {
            customerContacts: {
              where: { isDeleted: false },
            },
          },
        },
        baseCurrency: true,
        invoices: {
          include: { customer: true },
          orderBy: { createdAt: "desc" },
        },
        expenses: {
          orderBy: { date: "desc" },
        },
        bills: {
          include: { vendor: true },
          orderBy: { billDate: "desc" },
        },
      },
    });

    if (!business) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this business",
      });
    }
    const membership = await prisma.businessUser.findFirst({
      where: {
        businessId: id,
        userId: userId,
      },
      include: {
        role: {
          include: {
            rolePermissions: {
              include: {
                permission: {
                  include: { module: true },
                },
              },
            },
          },
        },
        userPermissions: {
          include: {
            permission: {
              include: { module: true },
            },
          },
        },
      },
    });

    //////////////////////////////////////////////////////
    // 3️⃣ Merge permissions (ROLE + DIRECT)
    //////////////////////////////////////////////////////
    let finalPermissions = [];

    if (membership) {
      const rolePermissions =
        membership.role?.rolePermissions.map(
          (rp) => `${rp.permission.module?.name || rp.permission.module || ""}:${rp.permission.action}`
        ) || [];

      const directPermissions =
        membership.userPermissions.map(
          (up) => `${up.permission.module?.name || up.permission.module || ""}:${up.permission.action}`
        ) || [];

      finalPermissions = [...new Set([...rolePermissions, ...directPermissions])];
    }

    //////////////////////////////////////////////////////
    // 4️⃣ Return response
    //////////////////////////////////////////////////////
    const enrichedBusiness = {
      ...business,
      customers: enrichCustomersWithEmail(business.customers),
    };

    return res.status(200).json({
      success: true,
      business: enrichedBusiness,
      Role: membership?.role || null,
      Permissions: finalPermissions,
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};


//////////////////////////////////////////////////////
// GET ALL BUSINESS USERS (FOR DROPDOWNS)
//////////////////////////////////////////////////////
exports.getBusinessUsersList = async (req, res) => {
  try {
    const { businessId } = req.params;

    const memberships = await prisma.businessUser.findMany({
      where: {
        businessId,
        isActive: true,
      },
      include: {
        user: true,
        role: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const usersList = memberships.map((m) => ({
      id: m.user.id, // CRITICAL: returning the global User.id for relations
      name: m.user.name,
      email: m.user.email,
      role: m.role?.name || "Member",
      department: "General", // Placeholder as department usually lives in Employee
      avatar: null,
      status: m.isActive ? "Active" : "Inactive",
    }));

    return res.status(200).json({
      success: true,
      users: usersList,
    });
  } catch (error) {
    console.error("getBusinessUsersList error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch users",
    });
  }
};

//////////////////////////////////////////////////////
// GET CURRENT BUSINESS SUBSCRIPTION & USER LIMIT
//////////////////////////////////////////////////////
exports.getBusinessSubscription = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.userId || req.user.id;

    const isSuperOrSubAdmin = userId === "subscription-admin" || req.user.isSubscriptionAdmin || req.user.role === "SUPER_ADMIN";

    if (!isSuperOrSubAdmin) {
      await syncUserTrialStatus(userId);
    }

    const businessWhere = isSuperOrSubAdmin
      ? { id }
      : {
        id,
        OR: [
          { ownerId: userId },
          { users: { some: { userId, isActive: true } } },
          { id: req.user.activeBusinessId || undefined },
        ],
      };

    const business = await prisma.business.findFirst({
      where: businessWhere,
      select: {
        id: true,
        name: true,
        ownerId: true,
        isActive: true,
        allocatedModules: true,
        allocatedPlans: true,
        freeTrialUsed: true,
        freeTrialUsedAt: true,
        country: true,
        billingEmail: true,
        billingPhone: true,
        billingAddress: true,
        billingTaxId: true,
        settings: true,
        owner: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });

    if (!business) {
      return errorResponse(res, "Business not found or access denied", 403);
    }

    const activeBizSub = await prisma.businessSubscription.findFirst({
      where: {
        businessId: id,
        status: { in: ["active", "trialing"] },
      },
      orderBy: { createdAt: "desc" },
    });

    let subscription = await prisma.subscription.findUnique({
      where: { businessId: id },
    });

    if (!subscription) {
      subscription = await prisma.subscription.create({
        data: {
          businessId: id,
          status: "INACTIVE",
          planName: null,
          startDate: null,
          expiresAt: null,
          notes: "No active subscription. Please select a plan.",
        },
      });
    }

    let maxUsers = 5;
    if (activeBizSub) {
      maxUsers = activeBizSub.planKey === "free_trial" ? 3 : 5;
    } else if (subscription?.planName) {
      const { getPlanUserLimit } = require("../utils/planLimits");
      maxUsers = getPlanUserLimit(subscription?.planName);
    }

    const usersCount = await prisma.businessUser.count({
      where: { businessId: id },
    });

    const now = new Date();
    const expiresAt = subscription?.expiresAt ? new Date(subscription.expiresAt) : null;
    const remainingDays = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24))) : null;

    const SubscriptionService = require("../services/subscriptionService");
    const plansInfo = await SubscriptionService.getAvailablePlansForBusiness(id);

    return successResponse(
      res,
      {
        subscription: {
          ...subscription,
          planKey: activeBizSub?.planKey || (subscription?.planName?.toLowerCase().includes("free") ? "free_trial" : "growth"),
          remainingDays,
          isExpired: expiresAt ? now > expiresAt : false,
          isActive: (subscription.status === "ACTIVE" || activeBizSub?.status === "active" || activeBizSub?.status === "trialing") && (!expiresAt || expiresAt > now),
          freeTrialUsed: Boolean(business.freeTrialUsed),
          activeBizSub,
        },
        quota: {
          maxUsers,
          usersCount,
          availableSeats: maxUsers === Infinity ? Infinity : Math.max(0, maxUsers - usersCount),
          isLimitReached: maxUsers !== Infinity && usersCount >= maxUsers,
        },
        availablePlans: plansInfo.tiers,
        isAllocatedOnly: plansInfo.isRestricted,
        business,
      },
      "Subscription details fetched successfully"
    );
  } catch (error) {
    console.error("getBusinessSubscription error:", error);
    return errorResponse(res, error.message, 500);
  }
};

//////////////////////////////////////////////////////
// GET LIGHTWEIGHT ASSISTANT CONTEXT (ENTITLEMENT + RBAC)
//////////////////////////////////////////////////////
exports.getAssistantContext = async (req, res) => {
  try {
    const business = req.business;
    const userId = req.user.userId || req.user.id;

    if (!business) {
      return errorResponse(res, "Business context not found", 403);
    }

    const sub = business.subscription || null;
    const now = new Date();
    const expiresAt = sub?.expiresAt ? new Date(sub.expiresAt) : null;
    const isSubActive = Boolean(
      sub &&
      sub.status === "ACTIVE" &&
      (!expiresAt || expiresAt > now)
    );

    const membership = await prisma.businessUser.findFirst({
      where: {
        businessId: business.id,
        userId,
        isActive: true,
      },
      include: {
        role: {
          include: {
            rolePermissions: {
              include: {
                permission: {
                  include: { module: true },
                },
              },
            },
          },
        },
        userPermissions: {
          include: {
            permission: {
              include: { module: true },
            },
          },
        },
      },
    });

    let finalPermissions = [];
    if (membership) {
      const rolePermissions =
        membership.role?.rolePermissions?.map(
          (rp) => `${rp.permission.module?.name || rp.permission.module || ""}:${rp.permission.action}`
        ) || [];

      const directPermissions =
        membership.userPermissions?.map(
          (up) => `${up.permission.module?.name || up.permission.module || ""}:${up.permission.action}`
        ) || [];

      finalPermissions = [...new Set([...rolePermissions, ...directPermissions])];
    }

    return successResponse(
      res,
      {
        business: {
          id: business.id,
          name: business.name,
          ownerId: business.ownerId,
          isActive: business.isActive,
          allocatedModules: Array.isArray(business.allocatedModules)
            ? business.allocatedModules
            : [],
        },
        subscription: {
          status: sub?.status || null,
          expiresAt: sub?.expiresAt || null,
          isActive: isSubActive,
        },
        user: {
          id: userId,
          isOwner: business.ownerId === userId,
          role: membership?.role
            ? { id: membership.role.id, name: membership.role.name }
            : null,
          permissions: finalPermissions,
        },
      },
      "Assistant context fetched successfully"
    );
  } catch (error) {
    console.error("getAssistantContext error:", error);
    return errorResponse(res, error.message, 500);
  }
};

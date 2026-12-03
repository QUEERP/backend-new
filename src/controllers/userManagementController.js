const prisma = require("../config/prisma");
const { successResponse, errorResponse } = require("../utils/response");
const { getPlanUserLimit } = require("../utils/planLimits");

//////////////////////////////////////////////////////
// HELPER: PERMISSION CHECK FOR MANAGING USERS
//////////////////////////////////////////////////////
const checkCanManageUsers = async (userId, businessId) => {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { ownerId: true },
  });

  if (business && business.ownerId === userId) {
    return true; // Business Owner
  }

  const membership = await prisma.businessUser.findFirst({
    where: {
      userId,
      businessId,
      isActive: true,
    },
    include: {
      role: {
        include: {
          rolePermissions: {
            include: { permission: { include: { module: true } } },
          },
        },
      },
      userPermissions: {
        include: { permission: { include: { module: true } } },
      },
    },
  });

  if (!membership) return false;

  const roleName = (membership.role?.name || "").toLowerCase();
  if (roleName === "admin" || roleName === "super_admin" || roleName === "owner") {
    return true; // Admin role
  }

  const isUserCreateAction = (act) => {
    const a = (act || "").toLowerCase();
    return a === "create" || a === "add" || a === "write";
  };

  const isUserModule = (mod) => {
    const m = (mod || "").toLowerCase();
    return m === "user" || m === "users" || m === "user_management" || m === "usermanagement";
  };

  const hasDirectPerm = membership.userPermissions?.some((up) =>
    isUserModule(up.permission?.module?.name) && isUserCreateAction(up.permission?.action)
  );
  if (hasDirectPerm) return true;

  const hasRolePerm = membership.role?.rolePermissions?.some((rp) =>
    isUserModule(rp.permission?.module?.name) && isUserCreateAction(rp.permission?.action)
  );
  if (hasRolePerm) return true;

  return false;
};

//////////////////////////////////////////////////////
// HELPER: SUBSCRIPTION USER LIMIT CHECK
//////////////////////////////////////////////////////
const checkBusinessUserLimit = async (businessId) => {
  // Check business_subscriptions first
  const activeBizSub = await prisma.businessSubscription.findFirst({
    where: {
      businessId,
      status: { in: ["active", "trialing"] },
    },
    orderBy: { createdAt: "desc" },
  });

  const subscription = await prisma.subscription.findUnique({
    where: { businessId },
  });

  let maxUsers = 5;
  let planName = "Growth ($7)";

  if (activeBizSub) {
    if (activeBizSub.planKey === "free_trial") {
      maxUsers = 3;
      planName = "Free Trial (90-Day)";
    } else {
      maxUsers = 5;
      planName = activeBizSub.status === "trialing" ? "Growth Plan (7-Day Trial)" : "Growth ($7)";
    }
  } else if (subscription?.planName) {
    maxUsers = getPlanUserLimit(subscription.planName);
    planName = subscription.planName;
  }

  const currentUsersCount = await prisma.businessUser.count({
    where: { businessId },
  });

  const isAllowed = maxUsers === Infinity || currentUsersCount < maxUsers;

  return {
    isAllowed,
    currentUsersCount,
    maxUsers,
    planName,
  };
};

//////////////////////////////////////////////////////
// GET BUSINESS USERS (NO ADMIN)
//////////////////////////////////////////////////////
const getBusinessUsers = async (req, res) => {
  try {
    const businessId = req.business.id;

    const excludeAdmins = req.query.excludeAdmins === "true";
    const whereClause = { businessId };
    
    if (excludeAdmins) {
      whereClause.role = {
        name: { notIn: ["ADMIN", "SUPER_ADMIN"] }
      };
    }

    const users = await prisma.businessUser.findMany({
      where: whereClause,
      include: {
        user: {
          select: { id: true, name: true, email: true },
        },
        role: true,
        userPermissions: {   // ✅ FIXED
          include: { permission: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const subscription = await prisma.subscription.findUnique({
      where: { businessId },
    });
    const maxUsers = getPlanUserLimit(subscription?.planName);
    const totalUsersCount = await prisma.businessUser.count({
      where: { businessId },
    });

    return res.status(200).json({
      success: true,
      message: "Users fetched successfully",
      data: users,
      meta: {
        planName: subscription?.planName || "Growth ($7)",
        maxUsers,
        currentUsersCount: totalUsersCount,
        canAddMore: maxUsers === Infinity || totalUsersCount < maxUsers,
      },
    });
  } catch (error) {
    console.error("getBusinessUsers error:", error);
    return errorResponse(res, "Internal server error", 500);
  }
};

//////////////////////////////////////////////////////
// CREATE NEW USER & ADD TO BUSINESS
//////////////////////////////////////////////////////
const bcrypt = require("bcryptjs");

const createUser = async (req, res) => {
  try {
    const { name, email, password, roleName } = req.body;
    const businessId = req.business.id;

    if (!name || !email || !password) {
      return errorResponse(res, "Name, email, and password are required", 400);
    }

    // 1️⃣ PERMISSION CHECK: Only Admin or user with 'user:create' permission
    const canCreate = await checkCanManageUsers(req.user.userId || req.user.id, businessId);
    if (!canCreate) {
      return errorResponse(
        res,
        "Permission denied: Only Admin or users with 'user:create' permission can create users",
        403
      );
    }

    // 2️⃣ USER LIMIT CHECK: Subscription user limits (e.g. 5 users for $7 Growth plan)
    const limitCheck = await checkBusinessUserLimit(businessId);
    if (!limitCheck.isAllowed) {
      return errorResponse(
        res,
        `User limit reached. Your subscription plan (${limitCheck.planName}) allows a maximum of ${limitCheck.maxUsers} users (1 Admin + ${limitCheck.maxUsers - 1} team members). You currently have ${limitCheck.currentUsersCount} users. Please upgrade your subscription to add more users.`,
        400
      );
    }

    let user = await prisma.user.findUnique({ where: { email } });

    if (user) {
      const existingMembership = await prisma.businessUser.findUnique({
        where: {
          userId_businessId: { userId: user.id, businessId },
        },
      });

      if (existingMembership) {
        return errorResponse(res, "User already exists in business", 400);
      }
    } else {
      const hashedPassword = await bcrypt.hash(password, 10);
      user = await prisma.user.create({
        data: {
          name,
          email,
          password: hashedPassword,
        },
      });
    }

    const roleToFind = roleName || "User";
    let role = await prisma.role.findFirst({
      where: { businessId, name: roleToFind },
    });

    if (!role) {
      const allowedRoles = ["Admin", "Manager", "Accountant", "User", "Viewer"];
      if (allowedRoles.includes(roleToFind)) {
        role = await prisma.role.create({
          data: { name: roleToFind, businessId },
        });
      } else {
        return errorResponse(res, `Role '${roleToFind}' not found.`, 400);
      }
    }

    const membership = await prisma.businessUser.create({
      data: {
        userId: user.id,
        businessId,
        roleId: role.id,
        isActive: true,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        role: true,
      },
    });

    return successResponse(res, membership, "User created and added successfully");
  } catch (error) {
    console.error("createUser error:", error);
    return errorResponse(res, "Internal server error", 500);
  }
};

//////////////////////////////////////////////////////
// INVITE USER TO BUSINESS
//////////////////////////////////////////////////////
const inviteUser = async (req, res) => {
  try {
    const { email } = req.body;
    const businessId = req.business.id;

    // 1️⃣ PERMISSION CHECK: Only Admin or user with 'user:create' permission
    const canInvite = await checkCanManageUsers(req.user.userId || req.user.id, businessId);
    if (!canInvite) {
      return errorResponse(
        res,
        "Permission denied: Only Admin or users with 'user:create' permission can invite users",
        403
      );
    }

    // 2️⃣ USER LIMIT CHECK: Subscription user limits (e.g. 5 users for $7 Growth plan)
    const limitCheck = await checkBusinessUserLimit(businessId);
    if (!limitCheck.isAllowed) {
      return errorResponse(
        res,
        `User limit reached. Your subscription plan (${limitCheck.planName}) allows a maximum of ${limitCheck.maxUsers} users (1 Admin + ${limitCheck.maxUsers - 1} team members). You currently have ${limitCheck.currentUsersCount} users. Please upgrade your subscription to add more users.`,
        400
      );
    }

    //////////////////////////////////////////////////////
    // 3️⃣ CHECK USER EXISTS
    //////////////////////////////////////////////////////
    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return errorResponse(
        res,
        "User not found. Ask user to signup first.",
        404
      );
    }

    //////////////////////////////////////////////////////
    // 4️⃣ CHECK ALREADY MEMBER
    //////////////////////////////////////////////////////
    const existing = await prisma.businessUser.findUnique({
      where: {
        userId_businessId: {
          userId: user.id,
          businessId,
        },
      },
    });

    if (existing) {
      return errorResponse(res, "User already exists in business", 400);
    }

    //////////////////////////////////////////////////////
    // 5️⃣ FIND DEFAULT ROLE (AUTO)
    //////////////////////////////////////////////////////
    let defaultRole = await prisma.role.findFirst({
      where: {
        businessId,
        name: "User",   // ⭐ default role name
      },
    });

    if (!defaultRole) {
      defaultRole = await prisma.role.create({
        data: { name: "User", businessId },
      });
    }

    //////////////////////////////////////////////////////
    // 6️⃣ CREATE MEMBERSHIP
    //////////////////////////////////////////////////////
    const membership = await prisma.businessUser.create({
      data: {
        userId: user.id,
        businessId,
        roleId: defaultRole.id,
        isActive: true,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        role: true,
      },
    });

    return successResponse(res, membership, "User invited successfully");

  } catch (error) {
    console.error("inviteUser error:", error);
    return errorResponse(res, "Internal server error", 500);
  }
};

//////////////////////////////////////////////////////
// TOGGLE USER STATUS
//////////////////////////////////////////////////////
const toggleUserStatus = async (req, res) => {
  try {
    const { membershipId } = req.params;
    const businessId = req.business.id;

    const membership = await prisma.businessUser.findFirst({
      where: {
        id: membershipId,
        businessId,
      },
    });

    if (!membership) {
      return errorResponse(res, "Membership not found", 404);
    }

    const updated = await prisma.businessUser.update({
      where: { id: membershipId },
      data: {
        isActive: !membership.isActive,
      },
    });

    return successResponse(
      res,
      updated,
      "User status updated"
    );
  } catch (error) {
    console.error("toggleUserStatus error:", error);
    return errorResponse(res, "Internal server error", 500);
  }
};

//////////////////////////////////////////////////////
// ASSIGN DIRECT PERMISSION
//////////////////////////////////////////////////////
const assignDirectPermission = async (req, res) => {
  try {
    const { membershipId } = req.params;
    const { permissionId } = req.body;

    const exists = await prisma.userPermission.findUnique({
      where: {
        businessUserId_permissionId: {
          businessUserId: membershipId,
          permissionId,
        },
      },
    });

    if (exists) {
      return errorResponse(res, "Permission already assigned", 400);
    }

    const permission = await prisma.userPermission.create({
      data: {
        businessUserId: membershipId,
        permissionId,
      },
      include: {
        permission: true,
      },
    });

    return successResponse(
      res,
      permission,
      "Permission assigned"
    );
  } catch (error) {
    console.error("assignDirectPermission error:", error);
    return errorResponse(res, "Internal server error", 500);
  }
};

//////////////////////////////////////////////////////
// CANCEL INVITE (SAFE VERSION)
//////////////////////////////////////////////////////
const cancelInvite = async (req, res) => {
  try {
    const { membershipId } = req.params;
    const businessId = req.business.id;

    // 1️⃣ check membership exists
    const membership = await prisma.businessUser.findFirst({
      where: {
        id: membershipId,
        businessId,
      },
      include: { role: true },
    });

    if (!membership) {
      return errorResponse(res, "Invite not found", 404);
    }

    // 2️⃣ prevent deleting admin
    if (membership.role.name === "Admin") {
      return errorResponse(
        res,
        "Cannot cancel admin membership",
        400
      );
    }

    // 3️⃣ SAFE DELETE (no crash)
    await prisma.businessUser.delete({
      where: { id: membershipId },
    });

    return successResponse(res, null, "Invite cancelled successfully");

  } catch (error) {
    console.error("cancelInvite error:", error);

    return errorResponse(
      res,
      error.message || "Internal server error",
      500
    );
  }
};

//////////////////////////////////////////////////////
// UPDATE USER DETAILS (NAME, EMAIL, ROLE, STATUS, PASSWORD)
//////////////////////////////////////////////////////
const updateUser = async (req, res) => {
  try {
    const { membershipId } = req.params;
    const businessId = req.business.id;
    const { name, email, roleName, status, isActive, password } = req.body;

    const membership = await prisma.businessUser.findFirst({
      where: {
        businessId,
        OR: [
          { id: membershipId },
          { userId: membershipId },
        ],
      },
      include: {
        user: true,
        role: true,
      },
    });

    if (!membership) {
      return errorResponse(res, "User membership not found", 404);
    }

    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });

    const isOwner = business && business.ownerId === membership.userId;

    // Check if trying to deactivate business owner
    const targetIsActive = typeof isActive === "boolean" 
      ? isActive 
      : (typeof status === "string" ? status.toLowerCase() === "active" : undefined);

    if (isOwner && targetIsActive === false) {
      return errorResponse(res, "Cannot deactivate the business owner", 400);
    }

    // 1. Update user credentials / info in prisma.user
    const userUpdateData = {};
    if (name && name.trim()) {
      userUpdateData.name = name.trim();
    }
    if (email && email.trim() && email.trim().toLowerCase() !== membership.user.email.toLowerCase()) {
      const normalizedEmail = email.trim().toLowerCase();
      const existingUser = await prisma.user.findUnique({
        where: { email: normalizedEmail },
      });
      if (existingUser && existingUser.id !== membership.userId) {
        return errorResponse(res, "Email already in use by another account", 400);
      }
      userUpdateData.email = normalizedEmail;
    }
    if (password && password.trim()) {
      if (password.trim().length < 6) {
        return errorResponse(res, "Password must be at least 6 characters long", 400);
      }
      userUpdateData.password = await bcrypt.hash(password.trim(), 10);
    }

    if (Object.keys(userUpdateData).length > 0) {
      await prisma.user.update({
        where: { id: membership.userId },
        data: userUpdateData,
      });
    }

    // 2. Update membership (role, isActive)
    const membershipUpdateData = {};
    if (typeof targetIsActive === "boolean") {
      membershipUpdateData.isActive = targetIsActive;
    }

    if (roleName && roleName.trim() && roleName.trim() !== membership.role?.name) {
      if (isOwner && roleName.trim() !== "Admin") {
        return errorResponse(res, "Business owner role must remain Admin", 400);
      }

      const roleToFind = roleName.trim();
      let role = await prisma.role.findFirst({
        where: { businessId, name: roleToFind },
      });

      if (!role) {
        const allowedRoles = ["Admin", "Manager", "Accountant", "User", "Viewer"];
        if (allowedRoles.includes(roleToFind)) {
          role = await prisma.role.create({
            data: { name: roleToFind, businessId },
          });
        } else {
          return errorResponse(res, `Role '${roleToFind}' not found.`, 400);
        }
      }
      membershipUpdateData.roleId = role.id;
    }

    if (Object.keys(membershipUpdateData).length > 0) {
      await prisma.businessUser.update({
        where: { id: membership.id },
        data: membershipUpdateData,
      });
    }

    // Fetch updated membership
    const updated = await prisma.businessUser.findUnique({
      where: { id: membership.id },
      include: {
        user: {
          select: { id: true, name: true, email: true },
        },
        role: true,
      },
    });

    return successResponse(res, updated, "User updated successfully");
  } catch (error) {
    console.error("updateUser error:", error);
    return errorResponse(res, "Internal server error", 500);
  }
};

module.exports = {
  getBusinessUsers,
  createUser,
  inviteUser,
  toggleUserStatus,
  assignDirectPermission,
  cancelInvite,
  updateUser,
};

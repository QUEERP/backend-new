const assert = require("assert");
const express = require("express");
const http = require("http");

// Ensure JWT_SECRET exists for token generation/verification during unit tests
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-assistant-context";

const prisma = require("../src/config/prisma");
const { generateToken } = require("../src/utils/jwtUtils");

// Save originals so we can stub Prisma cleanly without touching any real DB
const origUserFindUnique = prisma.user.findUnique;
const origEmployeeFindFirst = prisma.employee.findFirst;
const origBusinessUserFindUnique = prisma.businessUser.findUnique;
const origBusinessUserFindFirst = prisma.businessUser.findFirst;
const origBusinessFindUnique = prisma.business.findUnique;
const origBusinessUpdate = prisma.business.update;

const trialSyncPath = require.resolve("../src/services/trialSyncService");
require.cache[trialSyncPath] = {
  id: trialSyncPath,
  filename: trialSyncPath,
  loaded: true,
  exports: {
    syncUserTrialStatus: async () => null,
  },
};

const businessRoutes = require("../src/routes/businessRoutes");
const SubscriptionService = require("../src/services/subscriptionService");

const OWNER_ID = "user-owner-1";
const MEMBER_ID = "user-member-1";
const OUTSIDER_ID = "user-outsider-1";
const BIZ_ID = "biz-1";
const OTHER_BIZ_ID = "biz-2";

const state = {
  users: {},
  businesses: {},
  memberships: [],
};

function resetState() {
  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  state.users = {
    [OWNER_ID]: { id: OWNER_ID, email: "owner@test.com", role: "USER", isActive: true, activeBusinessId: BIZ_ID },
    [MEMBER_ID]: { id: MEMBER_ID, email: "member@test.com", role: "USER", isActive: true, activeBusinessId: OTHER_BIZ_ID },
    [OUTSIDER_ID]: { id: OUTSIDER_ID, email: "outsider@test.com", role: "USER", isActive: true, activeBusinessId: BIZ_ID },
  };
  state.businesses = {
    [BIZ_ID]: {
      id: BIZ_ID,
      name: "Testing Business",
      ownerId: OWNER_ID,
      isActive: true,
      allocatedModules: ["sales", "procurement", "ai_assistant"],
      subscription: {
        status: "ACTIVE",
        expiresAt: futureDate,
      },
    },
    [OTHER_BIZ_ID]: {
      id: OTHER_BIZ_ID,
      name: "Other Business",
      ownerId: OUTSIDER_ID,
      isActive: true,
      allocatedModules: [],
      subscription: {
        status: "ACTIVE",
        expiresAt: futureDate,
      },
    },
  };
  state.memberships = [
    {
      id: "bu-owner",
      userId: OWNER_ID,
      businessId: BIZ_ID,
      isActive: true,
      role: {
        id: "role-admin",
        name: "Admin",
        rolePermissions: [
          { permission: { action: "read", module: { name: "customer" } } },
          { permission: { action: "read", module: { name: "invoice" } } },
        ],
      },
      userPermissions: [],
    },
    {
      id: "bu-member",
      userId: MEMBER_ID,
      businessId: BIZ_ID,
      isActive: true,
      role: {
        id: "role-viewer",
        name: "Viewer",
        rolePermissions: [
          { permission: { action: "read", module: { name: "customer" } } },
        ],
      },
      userPermissions: [
        { permission: { action: "read", module: { name: "customer" } } },
        { permission: { action: "read", module: { name: "invoice" } } },
      ],
    },
  ];
}

function installMocks() {
  prisma.user.findUnique = async ({ where }) => state.users[where.id] || null;
  prisma.employee.findFirst = async () => null;
  prisma.businessUser.findUnique = async ({ where }) => {
    const key = where.userId_businessId;
    const m = state.memberships.find((x) => x.userId === key.userId && x.businessId === key.businessId);
    if (!m) return null;
    return { ...m, business: state.businesses[m.businessId] };
  };
  prisma.businessUser.findFirst = async ({ where }) => {
    return (
      state.memberships.find(
        (x) =>
          x.businessId === where.businessId &&
          x.userId === where.userId &&
          (where.isActive === undefined || x.isActive === where.isActive)
      ) || null
    );
  };
  prisma.business.findUnique = async ({ where }) => state.businesses[where.id] || null;
  prisma.business.update = async ({ where, data }) => {
    const biz = state.businesses[where.id];
    if (!biz) throw new Error("Business not found");
    Object.assign(biz, data);
    return biz;
  };
}

function restoreMocks() {
  prisma.user.findUnique = origUserFindUnique;
  prisma.employee.findFirst = origEmployeeFindFirst;
  prisma.businessUser.findUnique = origBusinessUserFindUnique;
  prisma.businessUser.findFirst = origBusinessUserFindFirst;
  prisma.business.findUnique = origBusinessFindUnique;
  prisma.business.update = origBusinessUpdate;
}

function requestJson(baseUrl, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${urlPath}`, { method: "GET", headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, body });
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function runTests() {
  installMocks();
  const app = express();
  app.use(express.json());
  app.use("/api/business", businessRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let passed = 0;
  let total = 0;
  async function test(name, fn) {
    total++;
    resetState();
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }

  try {
    await test("rejects unauthenticated request with 401", async () => {
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`);
      assert.strictEqual(res.status, 401);
    });

    await test("rejects outsider even if JWT activeBusinessId matches URL businessId (no loose fallback)", async () => {
      const token = generateToken({ userId: OUTSIDER_ID, email: "outsider@test.com", role: "USER", activeBusinessId: BIZ_ID });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
      });
      assert.strictEqual(res.status, 403);
    });

    await test("rejects mismatched x-business-id header with 400", async () => {
      const token = generateToken({ userId: OWNER_ID, email: "owner@test.com", role: "USER" });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
        "x-business-id": OTHER_BIZ_ID,
      });
      assert.strictEqual(res.status, 400);
    });

    await test("rejects inactive business with 403", async () => {
      state.businesses[BIZ_ID].isActive = false;
      const token = generateToken({ userId: OWNER_ID, email: "owner@test.com", role: "USER" });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
      });
      assert.strictEqual(res.status, 403);
    });

    await test("rejects INACTIVE subscription with 403", async () => {
      state.businesses[BIZ_ID].subscription.status = "INACTIVE";
      const token = generateToken({ userId: OWNER_ID, email: "owner@test.com", role: "USER" });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
      });
      assert.strictEqual(res.status, 403);
    });

    await test("returns subscription.isActive=false when status is ACTIVE but expiresAt is in the past", async () => {
      state.businesses[BIZ_ID].subscription.expiresAt = new Date(Date.now() - 60 * 1000);
      const token = generateToken({ userId: OWNER_ID, email: "owner@test.com", role: "USER" });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.data.subscription.status, "ACTIVE");
      assert.strictEqual(res.body.data.subscription.isActive, false);
    });

    await test("returns lightweight context for Owner with ai_assistant enabled", async () => {
      const token = generateToken({ userId: OWNER_ID, email: "owner@test.com", role: "USER" });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
        "x-business-id": BIZ_ID,
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.success, true);
      const { business, subscription, user } = res.body.data;
      assert.deepStrictEqual(Object.keys(res.body.data).sort(), ["business", "subscription", "user"]);
      assert.deepStrictEqual(business, {
        id: BIZ_ID,
        name: "Testing Business",
        ownerId: OWNER_ID,
        isActive: true,
        allocatedModules: ["sales", "procurement", "ai_assistant"],
      });
      assert.strictEqual(subscription.status, "ACTIVE");
      assert.strictEqual(subscription.isActive, true);
      assert.strictEqual(user.id, OWNER_ID);
      assert.strictEqual(user.isOwner, true);
      assert.deepStrictEqual(user.role, { id: "role-admin", name: "Admin" });
      assert.deepStrictEqual(user.permissions.sort(), ["customer:read", "invoice:read"]);
    });

    await test("returns non-owner context with deduplicated role + direct permissions and empty allocatedModules preserved", async () => {
      state.businesses[BIZ_ID].allocatedModules = [];
      const token = generateToken({ userId: MEMBER_ID, email: "member@test.com", role: "USER" });
      const res = await requestJson(baseUrl, `/api/business/${BIZ_ID}/assistant-context`, {
        Authorization: `Bearer ${token}`,
      });
      assert.strictEqual(res.status, 200);
      const { business, user } = res.body.data;
      assert.deepStrictEqual(business.allocatedModules, []);
      assert.strictEqual(user.id, MEMBER_ID);
      assert.strictEqual(user.isOwner, false);
      assert.deepStrictEqual(user.role, { id: "role-viewer", name: "Viewer" });
      assert.deepStrictEqual(user.permissions.sort(), ["customer:read", "invoice:read"]);
    });

    await test("SubscriptionService.allocateModules accepts ai_assistant without whitelisting", async () => {
      const updated = await SubscriptionService.allocateModules(BIZ_ID, ["sales", "ai_assistant"]);
      assert.deepStrictEqual(updated.allocatedModules, ["sales", "ai_assistant"]);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    restoreMocks();
  }

  console.log(`\nSummary: ${passed}/${total} tests passed.`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

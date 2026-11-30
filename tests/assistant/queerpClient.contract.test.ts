import path from 'node:path';
import dotenv from 'dotenv';
import { beforeAll, describe, expect, it } from 'vitest';
import { QueerpClient, QueerpClientError } from '../../src/assistant/queerp-client';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const apiUrl = process.env.QUEERP_API_URL?.trim();
const testEmail = process.env.TEST_QUEERP_EMAIL?.trim();
const testPassword = process.env.TEST_QUEERP_PASSWORD?.trim();
const targetBusinessName = process.env.TEST_QUEERP_BUSINESS_NAME?.trim() || 'testing';

const hasStagingConfig = Boolean(apiUrl && testEmail && testPassword);

if (!hasStagingConfig) {
  console.info(
    '[queerpClient.contract.test] Skipping live staging contract tests: set QUEERP_API_URL, TEST_QUEERP_EMAIL, and TEST_QUEERP_PASSWORD in backend/.env to enable.',
  );
}

const describeStaging = hasStagingConfig ? describe : describe.skip;

describeStaging('QueerpClient (read-only staging contract)', () => {
  let client: QueerpClient;
  let token = '';
  let businessId = '';
  let employeeId: string | null | undefined = null;
  let loginPassed = false;
  let businessesCount = 0;

  beforeAll(async () => {
    client = new QueerpClient({
      baseUrl: apiUrl!,
      timeoutMs: 30_000,
      maxGetRetries: 1,
    });

    const login = await client.login({
      email: testEmail!,
      password: testPassword!,
    });
    loginPassed = login.success;
    token = login.token;
    employeeId = login.employeeId ?? login.user.employeeId ?? null;

    const businesses = await client.listMyBusinesses(token);
    businessesCount = businesses.ownedBusinesses.length + businesses.memberBusinesses.length;

    const ownedMatch = businesses.ownedBusinesses.find(
      (b) => b.name.toLowerCase() === targetBusinessName.toLowerCase(),
    );
    const memberMatch = businesses.memberBusinesses.find(
      (m) => m.business.name.toLowerCase() === targetBusinessName.toLowerCase(),
    )?.business;

    const chosen = ownedMatch ?? memberMatch;
    if (!chosen) {
      throw new Error(
        `Could not find business named "${targetBusinessName}" for TEST_QUEERP_EMAIL account`,
      );
    }
    businessId = chosen.id;
    console.info(
      `[contract] Authenticated for target business (count=${businessesCount}, employeeIdPresent=${Boolean(employeeId)})`,
    );
  }, 60_000);

  const auth = () => ({ token, businessId });

  it('POST /api/auth/login & GET /api/business/', () => {
    expect(loginPassed).toBe(true);
    expect(token.length).toBeGreaterThan(0);
    expect(businessId.length).toBeGreaterThan(0);
    console.info(
      `[contract] POST /api/auth/login: PASS | GET /api/business/: PASS (count=${businessesCount})`,
    );
  });

  it('GET /api/auth/me', async () => {
    const me = await client.getMe(token);
    expect(me.success).toBe(true);
    console.info('[contract] GET /api/auth/me: PASS');
  }, 30_000);

  it('GET /api/business/:id/assistant-context', async () => {
    const ctx = await client.getAssistantContext(auth());
    expect(ctx.data.business.id).toBe(businessId);
    expect(ctx.data.subscription.isActive).toBe(true);
    expect(ctx.data.business.allocatedModules).toContain('ai_assistant');
    console.info(
      `[contract] GET /api/business/:id/assistant-context: PASS (isActive=${ctx.data.subscription.isActive}, allocatedModules=${ctx.data.business.allocatedModules.length}, permissions=${ctx.data.user.permissions.length})`,
    );
  }, 30_000);

  it('GET /api/user-management', async () => {
    const users = await client.getBusinessUsers(auth());
    expect(users.success).toBe(true);
    console.info(`[contract] GET /api/user-management: PASS (count=${users.data.length})`);
  }, 30_000);

  it('GET /api/purchase/vendors & GET /api/purchase/vendors/:id', async () => {
    const res = await client.listVendors(auth(), { limit: 10 });
    console.info(
      `[contract] GET /api/purchase/vendors: PASS (count=${res.total ?? res.vendors.length})`,
    );
    if (res.vendors[0]) {
      await client.getVendor(auth(), res.vendors[0].id);
      console.info('[contract] GET /api/purchase/vendors/:id: PASS');
    }
  }, 30_000);

  it('GET /api/purchase/requests & GET /api/purchase/requests/:id', async () => {
    const res = await client.listPurchaseRequests(auth(), { limit: 10 });
    console.info(
      `[contract] GET /api/purchase/requests: PASS (count=${res.total ?? res.requests.length})`,
    );
    if (res.requests[0]) {
      await client.getPurchaseRequest(auth(), res.requests[0].id);
      console.info('[contract] GET /api/purchase/requests/:id: PASS');
    }
  }, 30_000);

  it('GET /api/purchase/orders & GET /api/purchase/orders/:id', async () => {
    const res = await client.listPurchaseOrders(auth(), { limit: 10 });
    console.info(
      `[contract] GET /api/purchase/orders: PASS (count=${res.total ?? res.orders.length})`,
    );
    if (res.orders[0]) {
      await client.getPurchaseOrder(auth(), res.orders[0].id);
      console.info('[contract] GET /api/purchase/orders/:id: PASS');
    }
  }, 30_000);

  it('GET /api/purchase/grn & GET /api/purchase/grn/:id', async () => {
    const res = await client.listGoodsReceipts(auth(), { limit: 10 });
    console.info(`[contract] GET /api/purchase/grn: PASS (count=${res.total ?? res.grns.length})`);
    if (res.grns[0]) {
      await client.getGoodsReceipt(auth(), res.grns[0].id);
      console.info('[contract] GET /api/purchase/grn/:id: PASS');
    }
  }, 30_000);

  it('GET /api/purchase/bills & :id & :billId/payments', async () => {
    const res = await client.listVendorBills(auth(), { limit: 10 });
    console.info(
      `[contract] GET /api/purchase/bills: PASS (count=${res.total ?? res.bills.length})`,
    );
    if (res.bills[0]) {
      await client.getVendorBill(auth(), res.bills[0].id);
      console.info('[contract] GET /api/purchase/bills/:id: PASS');
      const pays = await client.getBillPayments(auth(), res.bills[0].id);
      console.info(
        `[contract] GET /api/purchase/bills/:billId/payments: PASS (count=${pays.payments.length})`,
      );
    }
  }, 30_000);

  it('GET /api/products/search, GET /api/products, GET /api/products/:id', async () => {
    const search = await client.searchProducts(auth(), { q: '' });
    console.info(`[contract] GET /api/products/search: PASS (count=${search.products.length})`);
    const list = await client.listProducts(auth(), { limit: 10 });
    console.info(
      `[contract] GET /api/products: PASS (count=${list.total ?? list.products.length})`,
    );
    if (list.products[0]) {
      await client.getProduct(auth(), list.products[0].id);
      console.info('[contract] GET /api/products/:id: PASS');
    }
  }, 30_000);

  it('GET /api/inventory/warehouses & GET /api/inventory/warehouses/:id', async () => {
    const res = await client.listWarehouses(auth());
    console.info(`[contract] GET /api/inventory/warehouses: PASS (count=${res.warehouses.length})`);
    if (res.warehouses[0]) {
      await client.getWarehouse(auth(), res.warehouses[0].id);
      console.info('[contract] GET /api/inventory/warehouses/:id: PASS');
    }
  }, 30_000);

  it('GET /api/inventory/stock/levels', async () => {
    const res = await client.getStockLevels(auth());
    console.info(`[contract] GET /api/inventory/stock/levels: PASS (count=${res.stock.length})`);
  }, 30_000);

  it('GET /api/customers & GET /api/customers/:id/unpaid-invoices', async () => {
    const res = await client.listCustomers(auth(), { limit: 10 });
    console.info(
      `[contract] GET /api/customers: PASS (count=${res.pagination?.totalCount ?? res.pagination?.total ?? res.customers.length})`,
    );
    if (res.customers[0]) {
      const unpaid = await client.getCustomerUnpaidInvoices(auth(), res.customers[0].id);
      console.info(
        `[contract] GET /api/customers/:id/unpaid-invoices: PASS (count=${unpaid.invoices.length})`,
      );
    }
  }, 30_000);

  // Known upstream QueERP bug: customerController.js:554 selects `name` on BusinessUser (HTTP 500).
  // Documented in docs/assistant/queerp-security-findings.md#5-queerp-bugs-found.
  // Phase 1 assistant `get_customer` uses `listCustomers({ search })` instead.
  it.skip('GET /api/customers/:id (KNOWN QUEERP BUG: HTTP 500 — see docs/assistant/queerp-security-findings.md)', async () => {
    const res = await client.listCustomers(auth(), { limit: 1 });
    if (res.customers[0]) {
      await client.getCustomer(auth(), res.customers[0].id);
      console.info('[contract] GET /api/customers/:id: PASS');
    }
  }, 30_000);

  it('GET /api/quotations & GET /api/quotations/:id', async () => {
    const res = await client.listQuotations(auth());
    console.info(`[contract] GET /api/quotations: PASS (count=${res.data.length})`);
    if (res.data[0]) {
      await client.getQuotation(auth(), res.data[0].id);
      console.info('[contract] GET /api/quotations/:id: PASS');
    }
  }, 30_000);

  it('GET /api/salesorder & GET /api/salesorder/:id', async () => {
    const res = await client.listSalesOrders(auth());
    console.info(`[contract] GET /api/salesorder: PASS (count=${res.data.length})`);
    if (res.data[0]) {
      await client.getSalesOrder(auth(), res.data[0].id);
      console.info('[contract] GET /api/salesorder/:id: PASS');
    }
  }, 30_000);

  it('GET /api/invoices & GET /api/invoices/:id', async () => {
    const res = await client.listInvoices(auth());
    console.info(`[contract] GET /api/invoices: PASS (count=${res.data.length})`);
    if (res.data[0]) {
      await client.getInvoice(auth(), res.data[0].id);
      console.info('[contract] GET /api/invoices/:id: PASS');
    }
  }, 30_000);

  it('GET /api/payments, /invoice/:invoiceId, /details/:paymentId', async () => {
    const res = await client.listPayments(auth(), { limit: 10 });
    console.info(`[contract] GET /api/payments: PASS (count=${res.data.length})`);
    if (res.data[0]) {
      await client.getPaymentDetails(auth(), res.data[0].id);
      console.info('[contract] GET /api/payments/details/:paymentId: PASS');
      if (res.data[0].invoiceId) {
        const invPays = await client.getInvoicePayments(auth(), res.data[0].invoiceId);
        console.info(
          `[contract] GET /api/payments/invoice/:invoiceId: PASS (count=${invPays.data.length})`,
        );
      }
    }
  }, 30_000);

  it('GET /api/leaves/me & GET /api/leaves', async () => {
    const leavesAll = await client.listLeaves(auth());
    console.info(`[contract] GET /api/leaves: PASS (count=${leavesAll.data.length})`);
    if (employeeId) {
      const myLeaves = await client.getMyLeaves(auth());
      console.info(`[contract] GET /api/leaves/me: PASS (count=${myLeaves.data.length})`);
    } else {
      await expect(client.getMyLeaves(auth())).rejects.toBeInstanceOf(QueerpClientError);
      console.info('[contract] GET /api/leaves/me: PASS (401 no employeeId as expected)');
    }
  }, 30_000);

  it('GET /api/attendance', async () => {
    const attendance = await client.listAttendance(auth());
    console.info(`[contract] GET /api/attendance: PASS (count=${attendance.logs.length})`);
  }, 30_000);
});

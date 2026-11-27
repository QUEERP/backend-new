import path from 'node:path';
import dotenv from 'dotenv';
import { beforeAll, describe, expect, it } from 'vitest';
import { QueerpClient, QueerpClientError } from '../../src/assistant/queerp-client';

// Load backend/.env if present without modifying process if missing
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

  beforeAll(async () => {
    client = new QueerpClient({
      baseUrl: apiUrl!,
      timeoutMs: 20_000,
      maxGetRetries: 1,
    });

    const login = await client.login({
      email: testEmail!,
      password: testPassword!,
    });
    token = login.token;
    employeeId = login.employeeId ?? login.user.employeeId ?? null;

    const businesses = await client.listMyBusinesses(token);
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
      `[contract] Authenticated for business "${chosen.name}" (id=${businessId}, employeeIdPresent=${Boolean(employeeId)})`,
    );
  });

  const auth = () => ({ token, businessId });

  it('validates /api/auth/me, /api/business/:id/assistant-context, and /api/user-management', async () => {
    const me = await client.getMe(token);
    expect(me.success).toBe(true);

    const ctx = await client.getAssistantContext(auth());
    expect(ctx.data.business.id).toBe(businessId);

    const users = await client.getBusinessUsers(auth());
    console.info(`[contract] users=${users.data.length}`);
    expect(users.success).toBe(true);
  });

  it('validates all Procurement GET contracts and logs counts', async () => {
    const [vendors, requests, orders, grns, bills] = await Promise.all([
      client.listVendors(auth(), { limit: 10 }),
      client.listPurchaseRequests(auth(), { limit: 10 }),
      client.listPurchaseOrders(auth(), { limit: 10 }),
      client.listGoodsReceipts(auth(), { limit: 10 }),
      client.listVendorBills(auth(), { limit: 10 }),
    ]);

    console.info(
      `[contract] procurement counts: vendors=${vendors.total}, requests=${requests.total}, orders=${orders.total}, grns=${grns.total}, bills=${bills.total}`,
    );

    if (vendors.vendors[0]) await client.getVendor(auth(), vendors.vendors[0].id);
    if (requests.requests[0]) await client.getPurchaseRequest(auth(), requests.requests[0].id);
    if (orders.orders[0]) await client.getPurchaseOrder(auth(), orders.orders[0].id);
    if (grns.grns[0]) await client.getGoodsReceipt(auth(), grns.grns[0].id);
    if (bills.bills[0]) {
      await client.getVendorBill(auth(), bills.bills[0].id);
      await client.getBillPayments(auth(), bills.bills[0].id);
    }
  });

  it('validates all Inventory GET contracts and logs counts', async () => {
    const [search, products, warehouses, stock] = await Promise.all([
      client.searchProducts(auth(), { q: '' }),
      client.listProducts(auth(), { limit: 10 }),
      client.listWarehouses(auth()),
      client.getStockLevels(auth()),
    ]);

    console.info(
      `[contract] inventory counts: search=${search.products.length}, products=${products.total ?? products.products.length}, warehouses=${warehouses.warehouses.length}, stockRows=${stock.stock.length}`,
    );

    if (products.products[0]) await client.getProduct(auth(), products.products[0].id);
    if (warehouses.warehouses[0]) await client.getWarehouse(auth(), warehouses.warehouses[0].id);
  });

  it('validates all Sales GET contracts and logs counts', async () => {
    const [customers, quotations, salesOrders, invoices, payments] = await Promise.all([
      client.listCustomers(auth(), { limit: 10 }),
      client.listQuotations(auth()),
      client.listSalesOrders(auth()),
      client.listInvoices(auth()),
      client.listPayments(auth(), { limit: 10 }),
    ]);

    console.info(
      `[contract] sales counts: customers=${customers.pagination?.total ?? customers.customers.length}, quotations=${quotations.data.length}, salesOrders=${salesOrders.data.length}, invoices=${invoices.data.length}, payments=${payments.data.length}`,
    );

    if (customers.customers[0]) {
      await client.getCustomer(auth(), customers.customers[0].id);
      await client.getCustomerUnpaidInvoices(auth(), customers.customers[0].id);
    }
    if (quotations.data[0]) await client.getQuotation(auth(), quotations.data[0].id);
    if (salesOrders.data[0]) await client.getSalesOrder(auth(), salesOrders.data[0].id);
    if (invoices.data[0]) {
      await client.getInvoice(auth(), invoices.data[0].id);
      await client.getInvoicePayments(auth(), invoices.data[0].id);
    }
    if (payments.data[0]) await client.getPaymentDetails(auth(), payments.data[0].id);
  });

  it('validates HR GET contracts and logs counts', async () => {
    const [leavesAll, attendance] = await Promise.all([
      client.listLeaves(auth()),
      client.listAttendance(auth()),
    ]);

    let myLeavesCount: number | string = 'n/a (no employeeId)';
    if (employeeId) {
      const myLeaves = await client.getMyLeaves(auth());
      myLeavesCount = myLeaves.data.length;
    } else {
      await expect(client.getMyLeaves(auth())).rejects.toBeInstanceOf(QueerpClientError);
    }

    console.info(
      `[contract] hr counts: myLeaves=${myLeavesCount}, allLeaves=${leavesAll.data.length}, attendanceToday=${attendance.logs.length}`,
    );
  });
});

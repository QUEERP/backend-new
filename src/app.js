require("dotenv").config();
const express = require("express");
const compression = require("compression");
const cors = require("cors");

const authRoutes = require("./routes/authRoutes");
const businessRoutes = require("./routes/businessRoutes");
const countryRoutes = require("./routes/countryRoutes");
const customerRoutes = require("./routes/customerRoutes");
const invoiceRoutes = require("./routes/invoiceRoutes");
const subscriptionRoutes = require("./routes/subscriptionRoutes");
const subscriptionPaymentRoutes = require("./routes/subscriptionPaymentRoutes");
const permissionRoutes = require("./routes/permission.routes");
const userManagementRoutes = require("./routes/userManagementRoutes");
const settingsRoutes = require("./routes/settings");
const businessEmailRoutes = require("./routes/businessEmailRoutes");
const contactSalesRoutes = require("./routes/contactSalesRoutes");
const checkByEmailRoutes = require("./routes/checkbyemail");
const paymentRoutes = require("./routes/paymentRoutes");
const creditNoteRoutes = require("./routes/creditNoteRoutes");
const moduleRoutes = require("./routes/module.routes");
const customerLedgerRoutes = require("./routes/customerLedgerRoutes");
const employeeRoutes = require("./routes/employeeRoutes");
const attendanceRoutes = require("./routes/attendanceRoutes");
const payrollRoutes = require("./routes/payrollRoutes");
const leaveRoutes = require("./routes/leaveRoutes");
const bankChangeRoutes = require("./routes/bankChangeRoutes");
const overtiemeRoutes = require("./routes/overtimeroutes");
const loanRoutes = require("./routes/loanroutes");
const expenseRoutes = require("./routes/expenseRoutes");
const vendorRoutes = require("./routes/vendorRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const contact = require("./routes/customerContactRoutes");
const contractType = require("./routes/contractTypeRoutes");
const contract = require("./routes/contractRoutes");
const leadRoutes = require("./routes/leadRoutes");
const dealRoutes = require("./routes/dealRoutes");
const activityRoutes = require("./routes/ActivityRoutes");
const quotationRoutes = require("./routes/quotationRoutes");
const proposalRoutes = require("./routes/proposalRoutes");
const negotiationRoutes = require("./routes/negotiationRoutes");
const salesorderRoutes = require("./routes/salesorderRoutes");
const purchaseOrderRoutes = require("./routes/PORoutes");
const billRoutes = require("./routes/BillRoutes");
const warehouseRoutes = require("./routes/warehouseRoutes");
const stockRoutes = require("./routes/stockRoutes");
const productRoutes = require("./routes/productRoutes");
const accontRoutes = require("./routes/accountRoutes");
const journalEntryRoutes = require("./routes/journalRoutes");
const reportRoutes = require("./routes/reportRoutes");
const projectOperationsRoutes = require("./routes/projectOperationsRoutes");
const milestoneRoutes = require("./routes/milestoneRoutes");
const taskRoutes = require("./routes/taskRoutes");
const documentRoutes = require("./routes/documentRoutes");

const timesRoutes = require("./routes/timesRoutes");
const invoiceMetaRoutes = require("./routes/invoiceMeta.routes");
const statutoryRoutes = require("./routes/statutoryRoutes");
const complianceRoutes = require("./routes/complianceRoutes");
const exportRoutes = require("./routes/exportRoutes");
const currencyRoutes = require("./routes/currencyRoutes");
// ── Phase2 (HEAD) routes
const erpRoutes = require("./routes/erpRoutes");
const purchaseRoutes = require("./routes/purchaseRoutes");
const campaignRoutes = require("./routes/campaignRoutes");
const emailLogRoutes = require("./routes/emailLogRoutes");
const legacyCrmTaskRoutes = require("./routes/crmTaskRoutes");
const noteRoutes = require("./routes/noteRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const taxRoutes = require("./routes/taxRoutes");

// ── origin/main sales module routes
const salesReturnRoutes = require("./routes/salesReturnRoutes");
const recurringInvoiceRoutes = require("./routes/recurringInvoiceRoutes");
const salesReportRoutes = require("./routes/salesReportRoutes");
const projectOperationsReportRoutes = require("./routes/projectOperationsReportRoutes");
const procurementReportRoutes = require("./routes/procurementReportRoutes");
const inventoryReportRoutes2 = require("./routes/inventoryReportRoutes");
const hrReportRoutes = require("./routes/hrReportRoutes");

// ── Upgraded CRM Routes
const crmNoteRoutes = require("./routes/crm/noteRoutes");
const crmCampaignRoutes = require("./routes/crm/campaignRoutes");
const crmEmailLogRoutes = require("./routes/crm/emailLogRoutes");
const crmReportRoutes = require("./routes/crm/reportRoutes");
const crmTaskRoutes = require("./routes/crm/crmTaskRoutes");

// ── Inventory Module Routes ──────────────────────────────────────────────────
const inventoryWarehouseRoutes = require("./routes/inventory/warehouse.routes");
const inventoryStockRoutes = require("./routes/inventory/stock.routes");
const inventoryReportRoutes = require("./routes/inventory/inventoryReport.routes");

// ── Purchase Module Routes ───────────────────────────────────────────────────

const purchaseVendorRoutes = require("./routes/purchase/vendor.routes");
const purchaseRequestRoutes = require("./routes/purchase/purchaseRequest.routes");
const purchaseOrderV2Routes = require("./routes/purchase/purchaseOrder.routes");
const grnRoutes = require("./routes/purchase/grn.routes");
const vendorBillRoutes = require("./routes/purchase/bill.routes");
const purchaseReturnRoutes = require("./routes/purchase/purchaseReturn.routes");
const purchaseReportRoutes = require("./routes/purchase/purchaseReport.routes");

const app = express();

app.use(cors({
  origin: function (origin, callback) {
    // Allow all origins - works for localhost, UAT, and production Vercel deployments
    callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'x-business-id',
    'x-skip-crud-tracking',
    'x-read-only',
    'Accept',
    'Origin',
    'X-Requested-With'
  ],
  exposedHeaders: ['Content-Disposition']
}));

app.use((req, res, next) => {
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(compression());

// ── Core Routes ───────────────────────────────────────────────────────────────
app.use("/api/auth", authRoutes);
app.use("/api/business", businessRoutes);
app.use("/api/purchase", purchaseRoutes);
app.use("/api/countries", countryRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/subscription-payment", subscriptionPaymentRoutes);
app.use("/api/user-management", userManagementRoutes);
app.use("/api/permissions", permissionRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/business-email", businessEmailRoutes);
app.use("/api/contact-sales", contactSalesRoutes);
app.use("/api/check-email", checkByEmailRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/erp", erpRoutes);
app.use("/api/credit-notes", creditNoteRoutes);
app.use("/api/modules", moduleRoutes);
app.use("/api/ledger", customerLedgerRoutes);
app.use("/api/employees", employeeRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/payrolls", payrollRoutes);
app.use("/api/leaves", leaveRoutes);
app.use("/api/bankchanges", bankChangeRoutes);
app.use("/api/overtime", overtiemeRoutes);
app.use("/api/loans", loanRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/vendors", vendorRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/contacts", contact);
app.use("/api/contract-types", contractType);
app.use("/api/contracts", contract);
app.use("/api/leads", leadRoutes);
app.use("/api/deals", dealRoutes);
app.use("/api/activities", activityRoutes);
app.use("/api/quotation", quotationRoutes);
app.use("/api/quotations", quotationRoutes);
app.use("/api/proposals", proposalRoutes);
app.use("/api/proposal", proposalRoutes);
app.use("/api/negotiations", negotiationRoutes);
app.use("/api/project-operations/negotiations", negotiationRoutes);
app.use("/api/salesorder", salesorderRoutes);
app.use("/api/purchase-order", purchaseOrderRoutes);
app.use("/api/bills", billRoutes);
app.use("/api/warehouses", warehouseRoutes);
app.use("/api/stock", stockRoutes);

app.use("/api/inventory/warehouses", inventoryWarehouseRoutes);
app.use("/api/inventory/stock", inventoryStockRoutes);
app.use("/api/inventory/reports", inventoryReportRoutes);
app.use("/api/inventory-reports", inventoryReportRoutes2);

app.use("/api/products", productRoutes);
app.use("/api/accounts", accontRoutes);
app.use("/api/journal-entries", journalEntryRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/projects", projectOperationsRoutes);
app.use("/api/project-operations", projectOperationsRoutes);
app.use("/api/milestones", milestoneRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/employee-documents", documentRoutes);
app.use("/api/time-entries", timesRoutes);
app.use("/api/invoice-meta", invoiceMetaRoutes);
app.use("/api/statutory", statutoryRoutes);
app.use("/api/compliance", complianceRoutes);
// ── AI Assistant (isolated, feature-flagged; mounted before /api exportRoutes) ─
if (process.env.ASSISTANT_ENABLED === "true") {
  try {
    const { parseAssistantEnv, createAssistantRouter } = require("../dist-assistant/index");
    const assistantEnv = parseAssistantEnv(process.env);
    app.use("/api/assistant", createAssistantRouter({ env: assistantEnv }));
  } catch (err) {
    console.warn("[ASSISTANT] Disabled due to configuration/build error:", err.message);
    app.use("/api/assistant", (_req, res) => {
      res.status(503).json({
        success: false,
        message: "AI Assistant is unavailable. Check assistant environment configuration and build.",
      });
    });
  }
} else {
  app.use("/api/assistant", (_req, res) => {
    res.status(503).json({
      success: false,
      message: "AI Assistant is disabled.",
    });
  });
}

app.use("/api", exportRoutes);
app.use("/api/currency", currencyRoutes);
// ── Phase2 CRM (legacy) ───────────────────────────────────────────────────────
app.use("/api/campaigns", campaignRoutes);
app.use("/api/email-logs", emailLogRoutes);
app.use("/api/crm-tasks", legacyCrmTaskRoutes);
app.use("/api/crm-notes", noteRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/taxes", taxRoutes);

// ── Sales Module (origin/main) ────────────────────────────────────────────────
app.use("/api/sales-returns", salesReturnRoutes);
app.use("/api/recurring-invoices", recurringInvoiceRoutes);
app.use("/api/sales-reports", salesReportRoutes);
app.use("/api/project-operations-reports", projectOperationsReportRoutes);
app.use("/api/procurement-reports", procurementReportRoutes);
app.use("/api/inventory-reports", inventoryReportRoutes2);
app.use("/api/hr-reports", hrReportRoutes);

// ── Upgraded CRM Mounts ───────────────────────────────────────────────────────
app.use("/api/crm-notes", crmNoteRoutes);
app.use("/api/crm-campaigns", crmCampaignRoutes);
app.use("/api/crm-email-logs", crmEmailLogRoutes);
app.use("/api/crm-reports", crmReportRoutes);
app.use("/api/crm-tasks", crmTaskRoutes);

// ── Inventory Module Mounts ──────────────────────────────────────────────────
app.use("/api/inventory/warehouses", inventoryWarehouseRoutes);
app.use("/api/inventory/stock", inventoryStockRoutes);
app.use("/api/inventory/reports", inventoryReportRoutes);

// ── Purchase Module Mounts ───────────────────────────────────────────────────
app.use("/api/purchase/vendors", purchaseVendorRoutes);
app.use("/api/purchase/requests", purchaseRequestRoutes);
app.use("/api/purchase/orders", purchaseOrderV2Routes);
app.use("/api/purchase/grn", grnRoutes);
app.use("/api/purchase/bills", vendorBillRoutes);
app.use("/api/purchase/returns", purchaseReturnRoutes);
app.use("/api/purchase/reports", purchaseReportRoutes);

app.get("/", (req, res) => {
  res.send("QUE Accounting Backend Running...");
});

const { formatPrismaError } = require("./utils/formatError");

app.use((err, req, res, next) => {
  console.error("GLOBAL ERROR:", err);
  res.status(err.status || 500).json({
    success: false,
    message: formatPrismaError(err),
  });
});

module.exports = app;

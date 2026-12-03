import type { Logger } from 'pino';
import type { z } from 'zod';
import { QueerpClientError, mapHttpStatusToErrorCode } from './errors';
import {
  assistantContextResponseSchema,
  attendanceListResponseSchema,
  billDetailResponseSchema,
  billPaymentsResponseSchema,
  billsListResponseSchema,
  customerDetailResponseSchema,
  customerUnpaidInvoicesResponseSchema,
  customersListResponseSchema,
  grnDetailResponseSchema,
  grnsListResponseSchema,
  invoiceDetailResponseSchema,
  invoicesListResponseSchema,
  leavesResponseSchema,
  loginResponseSchema,
  meResponseSchema,
  myBusinessesResponseSchema,
  paymentDetailResponseSchema,
  paymentsListResponseSchema,
  productDetailResponseSchema,
  productSearchResponseSchema,
  productsListResponseSchema,
  purchaseOrderDetailResponseSchema,
  purchaseOrdersListResponseSchema,
  purchaseRequestDetailResponseSchema,
  purchaseRequestsListResponseSchema,
  quotationDetailResponseSchema,
  quotationsListResponseSchema,
  salesOrderDetailResponseSchema,
  salesOrdersListResponseSchema,
  stockLevelsResponseSchema,
  userManagementListResponseSchema,
  vendorDetailResponseSchema,
  vendorsListResponseSchema,
  warehouseDetailResponseSchema,
  warehousesListResponseSchema,
  type AssistantContextResponse,
  type AttendanceListResponse,
  type BillDetailResponse,
  type BillPaymentsResponse,
  type BillsListResponse,
  type CustomerDetailResponse,
  type CustomerUnpaidInvoicesResponse,
  type CustomersListResponse,
  type GrnDetailResponse,
  type GrnsListResponse,
  type InvoiceDetailResponse,
  type InvoicesListResponse,
  type LeavesResponse,
  type LoginResponse,
  type MeResponse,
  type MyBusinessesResponse,
  type PaymentDetailResponse,
  type PaymentsListResponse,
  type ProductDetailResponse,
  type ProductSearchResponse,
  type ProductsListResponse,
  type PurchaseOrderDetailResponse,
  type PurchaseOrdersListResponse,
  type PurchaseRequestDetailResponse,
  type PurchaseRequestsListResponse,
  type QuotationDetailResponse,
  type QuotationsListResponse,
  type SalesOrderDetailResponse,
  type SalesOrdersListResponse,
  type StockLevelsResponse,
  type UserManagementListResponse,
  type VendorDetailResponse,
  type VendorsListResponse,
  type WarehouseDetailResponse,
  type WarehousesListResponse,
} from './schemas';

export interface QueerpClientConfig {
  baseUrl: string;
  timeoutMs?: number;
  maxGetRetries?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

export interface RequestAuth {
  token: string;
  businessId: string;
}

export interface PaginationQuery {
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface VendorsQuery extends PaginationQuery {
  isActive?: boolean;
  status?: string;
  vendorType?: string;
  preferredVendor?: boolean;
}

export interface PurchaseRequestsQuery extends PaginationQuery {
  status?: string;
}

export interface PurchaseOrdersQuery extends PaginationQuery {
  status?: string;
  vendorId?: string;
}

export interface GrnsQuery extends PaginationQuery {
  purchaseOrderId?: string;
  vendorId?: string;
}

export interface BillsQuery extends PaginationQuery {
  status?: string;
  vendorId?: string;
}

export interface ProductSearchQuery {
  q?: string;
  warehouseId?: string;
}

export interface ProductsQuery extends PaginationQuery {
  isActive?: boolean;
  type?: string;
  categoryId?: string;
  brandId?: string;
}

export interface WarehousesQuery {
  isActive?: boolean;
  search?: string;
}

export interface StockLevelsQuery {
  productId?: string;
  warehouseId?: string;
}

export interface CustomersQuery {
  page?: number;
  limit?: number;
  search?: string;
  industry?: string;
  crmStatus?: string;
  region?: string;
  country?: string;
  accountType?: string;
}

export interface SalesDocQuery {
  customerId?: string;
  status?: string;
}

export interface PaymentsQuery {
  limit?: number;
  customerId?: string;
  fromDate?: string;
  toDate?: string;
  search?: string;
}

export interface AttendanceQuery {
  date?: string;
}

export interface UserManagementQuery {
  excludeAdmins?: boolean;
}

type QueryRecord = Record<string, string | number | boolean | undefined>;

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function buildPathWithQuery(path: string, query?: QueryRecord): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function extractSafeErrorMessage(payload: unknown): string | undefined {
  if (payload && typeof payload === 'object' && 'message' in payload) {
    const raw = (payload as { message?: unknown }).message;
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  return undefined;
}

/**
 * Typed HTTP client for QueERP Phase 1.
 *
 * Hard guarantees:
 * - Only `login()` issues a POST; all other operations are strictly GET.
 * - Retries happen ONLY on idempotent GET calls (never on POST).
 * - Never reads tokens from environment variables or logs auth tokens / PII bodies.
 */
export class QueerpClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxGetRetries: number;
  private readonly retryDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;

  constructor(config: QueerpClientConfig) {
    if (!config.baseUrl || !config.baseUrl.trim()) {
      throw new Error('QueerpClient baseUrl is required');
    }
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.maxGetRetries = config.maxGetRetries ?? 2;
    this.retryDelayMs = config.retryDelayMs ?? 150;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.logger = config.logger;
  }

  // ==========================================================================
  // Auth & Business Context
  // ==========================================================================

  /** Authenticates against QueERP; never retried (non-idempotent POST). */
  async login(credentials: { email: string; password: string }): Promise<LoginResponse> {
    return this.executeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: credentials.email, password: credentials.password },
      schema: loginResponseSchema,
    });
  }

  async getMe(token: string): Promise<MeResponse> {
    return this.get('/api/auth/me', meResponseSchema, { token });
  }

  async listMyBusinesses(token: string): Promise<MyBusinessesResponse> {
    return this.get('/api/business/', myBusinessesResponseSchema, { token });
  }

  async getAssistantContext(auth: RequestAuth): Promise<AssistantContextResponse> {
    const id = encodeURIComponent(auth.businessId);
    return this.get(`/api/business/${id}/assistant-context`, assistantContextResponseSchema, auth);
  }

  async getBusinessUsers(
    auth: RequestAuth,
    query?: UserManagementQuery,
  ): Promise<UserManagementListResponse> {
    return this.get('/api/user-management', userManagementListResponseSchema, auth, query);
  }

  // ==========================================================================
  // Procurement (GET only)
  // ==========================================================================

  async listVendors(auth: RequestAuth, query?: VendorsQuery): Promise<VendorsListResponse> {
    return this.get('/api/purchase/vendors', vendorsListResponseSchema, auth, query);
  }

  async getVendor(auth: RequestAuth, vendorId: string): Promise<VendorDetailResponse> {
    return this.get(
      `/api/purchase/vendors/${encodeURIComponent(vendorId)}`,
      vendorDetailResponseSchema,
      auth,
    );
  }

  async listPurchaseRequests(
    auth: RequestAuth,
    query?: PurchaseRequestsQuery,
  ): Promise<PurchaseRequestsListResponse> {
    return this.get('/api/purchase/requests', purchaseRequestsListResponseSchema, auth, query);
  }

  async getPurchaseRequest(
    auth: RequestAuth,
    requestId: string,
  ): Promise<PurchaseRequestDetailResponse> {
    return this.get(
      `/api/purchase/requests/${encodeURIComponent(requestId)}`,
      purchaseRequestDetailResponseSchema,
      auth,
    );
  }

  async listPurchaseOrders(
    auth: RequestAuth,
    query?: PurchaseOrdersQuery,
  ): Promise<PurchaseOrdersListResponse> {
    return this.get('/api/purchase/orders', purchaseOrdersListResponseSchema, auth, query);
  }

  async getPurchaseOrder(auth: RequestAuth, orderId: string): Promise<PurchaseOrderDetailResponse> {
    return this.get(
      `/api/purchase/orders/${encodeURIComponent(orderId)}`,
      purchaseOrderDetailResponseSchema,
      auth,
    );
  }

  async listGoodsReceipts(auth: RequestAuth, query?: GrnsQuery): Promise<GrnsListResponse> {
    return this.get('/api/purchase/grn', grnsListResponseSchema, auth, query);
  }

  async getGoodsReceipt(auth: RequestAuth, grnId: string): Promise<GrnDetailResponse> {
    return this.get(
      `/api/purchase/grn/${encodeURIComponent(grnId)}`,
      grnDetailResponseSchema,
      auth,
    );
  }

  async listVendorBills(auth: RequestAuth, query?: BillsQuery): Promise<BillsListResponse> {
    return this.get('/api/purchase/bills', billsListResponseSchema, auth, query);
  }

  async getVendorBill(auth: RequestAuth, billId: string): Promise<BillDetailResponse> {
    return this.get(
      `/api/purchase/bills/${encodeURIComponent(billId)}`,
      billDetailResponseSchema,
      auth,
    );
  }

  async getBillPayments(auth: RequestAuth, billId: string): Promise<BillPaymentsResponse> {
    return this.get(
      `/api/purchase/bills/${encodeURIComponent(billId)}/payments`,
      billPaymentsResponseSchema,
      auth,
    );
  }

  // ==========================================================================
  // Inventory (GET only)
  // ==========================================================================

  async searchProducts(
    auth: RequestAuth,
    query?: ProductSearchQuery,
  ): Promise<ProductSearchResponse> {
    return this.get('/api/products/search', productSearchResponseSchema, auth, query);
  }

  async listProducts(auth: RequestAuth, query?: ProductsQuery): Promise<ProductsListResponse> {
    return this.get('/api/products', productsListResponseSchema, auth, query);
  }

  async getProduct(auth: RequestAuth, productId: string): Promise<ProductDetailResponse> {
    return this.get(
      `/api/products/${encodeURIComponent(productId)}`,
      productDetailResponseSchema,
      auth,
    );
  }

  async listWarehouses(
    auth: RequestAuth,
    query?: WarehousesQuery,
  ): Promise<WarehousesListResponse> {
    return this.get('/api/inventory/warehouses', warehousesListResponseSchema, auth, query);
  }

  async getWarehouse(auth: RequestAuth, warehouseId: string): Promise<WarehouseDetailResponse> {
    return this.get(
      `/api/inventory/warehouses/${encodeURIComponent(warehouseId)}`,
      warehouseDetailResponseSchema,
      auth,
    );
  }

  async getStockLevels(auth: RequestAuth, query?: StockLevelsQuery): Promise<StockLevelsResponse> {
    return this.get('/api/inventory/stock/levels', stockLevelsResponseSchema, auth, query);
  }

  // ==========================================================================
  // Sales (GET only)
  // ==========================================================================

  async listCustomers(auth: RequestAuth, query?: CustomersQuery): Promise<CustomersListResponse> {
    return this.get('/api/customers', customersListResponseSchema, auth, query);
  }

  /**
   * @deprecated Unused in Phase 1 assistant tools due to upstream QueERP bug
   * (`customerController.js:554` selects `name` on `BusinessUser`, returning HTTP 500).
   * Use `listCustomers({ search })` for customer lookup instead.
   */
  async getCustomer(auth: RequestAuth, customerId: string): Promise<CustomerDetailResponse> {
    return this.get(
      `/api/customers/${encodeURIComponent(customerId)}`,
      customerDetailResponseSchema,
      auth,
    );
  }

  async getCustomerUnpaidInvoices(
    auth: RequestAuth,
    customerId: string,
  ): Promise<CustomerUnpaidInvoicesResponse> {
    return this.get(
      `/api/customers/${encodeURIComponent(customerId)}/unpaid-invoices`,
      customerUnpaidInvoicesResponseSchema,
      auth,
    );
  }

  async listQuotations(auth: RequestAuth, query?: SalesDocQuery): Promise<QuotationsListResponse> {
    return this.get('/api/quotations', quotationsListResponseSchema, auth, query);
  }

  async getQuotation(auth: RequestAuth, quotationId: string): Promise<QuotationDetailResponse> {
    return this.get(
      `/api/quotations/${encodeURIComponent(quotationId)}`,
      quotationDetailResponseSchema,
      auth,
    );
  }

  async listSalesOrders(
    auth: RequestAuth,
    query?: SalesDocQuery,
  ): Promise<SalesOrdersListResponse> {
    return this.get('/api/salesorder', salesOrdersListResponseSchema, auth, query);
  }

  async getSalesOrder(auth: RequestAuth, orderId: string): Promise<SalesOrderDetailResponse> {
    return this.get(
      `/api/salesorder/${encodeURIComponent(orderId)}`,
      salesOrderDetailResponseSchema,
      auth,
    );
  }

  async listInvoices(auth: RequestAuth, query?: SalesDocQuery): Promise<InvoicesListResponse> {
    return this.get('/api/invoices', invoicesListResponseSchema, auth, query);
  }

  async getInvoice(auth: RequestAuth, invoiceId: string): Promise<InvoiceDetailResponse> {
    return this.get(
      `/api/invoices/${encodeURIComponent(invoiceId)}`,
      invoiceDetailResponseSchema,
      auth,
    );
  }

  async listPayments(auth: RequestAuth, query?: PaymentsQuery): Promise<PaymentsListResponse> {
    return this.get('/api/payments', paymentsListResponseSchema, auth, query);
  }

  async getInvoicePayments(auth: RequestAuth, invoiceId: string): Promise<PaymentsListResponse> {
    return this.get(
      `/api/payments/invoice/${encodeURIComponent(invoiceId)}`,
      paymentsListResponseSchema,
      auth,
    );
  }

  async getPaymentDetails(auth: RequestAuth, paymentId: string): Promise<PaymentDetailResponse> {
    return this.get(
      `/api/payments/details/${encodeURIComponent(paymentId)}`,
      paymentDetailResponseSchema,
      auth,
    );
  }

  // ==========================================================================
  // HR (GET only)
  // ==========================================================================

  async getMyLeaves(auth: RequestAuth): Promise<LeavesResponse> {
    return this.get('/api/leaves/me', leavesResponseSchema, auth);
  }

  async listLeaves(auth: RequestAuth): Promise<LeavesResponse> {
    return this.get('/api/leaves', leavesResponseSchema, auth);
  }

  async listAttendance(
    auth: RequestAuth,
    query?: AttendanceQuery,
  ): Promise<AttendanceListResponse> {
    return this.get('/api/attendance', attendanceListResponseSchema, auth, query);
  }

  // ==========================================================================
  // Internal HTTP Transport & Retry Engine
  // ==========================================================================

  private async get<TSchema extends z.ZodTypeAny>(
    path: string,
    schema: TSchema,
    auth: { token: string; businessId?: string },
    query?: object,
  ): Promise<z.infer<TSchema>> {
    const fullPath = buildPathWithQuery(path, query as QueryRecord | undefined);
    return this.executeRequest({
      method: 'GET',
      path: fullPath,
      token: auth.token,
      businessId: auth.businessId,
      schema,
    });
  }

  private async executeRequest<TSchema extends z.ZodTypeAny>(params: {
    method: 'GET' | 'POST';
    path: string;
    token?: string;
    businessId?: string;
    body?: unknown;
    schema: TSchema;
  }): Promise<z.infer<TSchema>> {
    const maxAttempts = params.method === 'GET' ? 1 + this.maxGetRetries : 1;
    let lastError: QueerpClientError | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.sendSingleAttempt(params);
      } catch (err) {
        const normalized =
          err instanceof QueerpClientError
            ? err
            : new QueerpClientError({
                status: 0,
                code: 'NETWORK_ERROR',
                message: err instanceof Error ? err.message : 'Network failure calling QueERP',
                retryable: params.method === 'GET',
                cause: err,
              });

        lastError = normalized;

        const canRetry = params.method === 'GET' && normalized.retryable && attempt < maxAttempts;
        if (!canRetry) {
          throw normalized;
        }

        this.logger?.warn(
          {
            method: params.method,
            path: params.path,
            attempt,
            status: normalized.status,
            code: normalized.code,
          },
          'Retrying QueERP GET request',
        );

        if (this.retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * attempt));
        }
      }
    }

    throw lastError!;
  }

  private async sendSingleAttempt<TSchema extends z.ZodTypeAny>(params: {
    method: 'GET' | 'POST';
    path: string;
    token?: string;
    businessId?: string;
    body?: unknown;
    schema: TSchema;
  }): Promise<z.infer<TSchema>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const url = `${this.baseUrl}${params.path}`;

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (params.token) {
      headers['Authorization'] = `Bearer ${params.token}`;
    }
    if (params.businessId) {
      headers['x-business-id'] = params.businessId;
    }
    if (params.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: params.method,
        headers,
        body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new QueerpClientError({
        status: isAbort ? 504 : 0,
        code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: isAbort
          ? `QueERP request timed out after ${this.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'Network error communicating with QueERP',
        retryable: params.method === 'GET',
        cause: err,
      });
    }

    clearTimeout(timer);

    const rawText = await response.text();
    let parsedJson: unknown = undefined;
    if (rawText.length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        parsedJson = undefined;
      }
    }

    if (!response.ok) {
      const mapped = mapHttpStatusToErrorCode(response.status);
      const serverMessage = extractSafeErrorMessage(parsedJson);
      throw new QueerpClientError({
        status: response.status,
        code: mapped.code,
        message: serverMessage ?? mapped.fallbackMessage,
        retryable: params.method === 'GET' ? mapped.retryable : false,
      });
    }

    if (parsedJson === undefined) {
      throw new QueerpClientError({
        status: response.status,
        code: 'SCHEMA_MISMATCH',
        message: `QueERP returned non-JSON response for ${params.method} ${params.path}`,
        retryable: false,
      });
    }

    const validated = params.schema.safeParse(parsedJson);
    if (!validated.success) {
      const fieldPaths = Array.from(
        new Set(
          validated.error.issues.map((i) => (i.path.length > 0 ? i.path.join('.') : '(root)')),
        ),
      );
      this.logger?.error(
        {
          method: params.method,
          endpoint: params.path,
          fieldPaths,
        },
        'QueERP response failed Zod schema validation',
      );
      throw new QueerpClientError({
        status: response.status,
        code: 'SCHEMA_MISMATCH',
        message: `QueERP response did not match expected schema for ${params.method} ${params.path}`,
        retryable: false,
        details: { endpoint: params.path, fieldPaths },
      });
    }

    return validated.data;
  }
}

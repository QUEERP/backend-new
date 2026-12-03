import { z } from 'zod';

/** Prisma Decimal / numeric fields arrive over JSON as either numbers or numeric strings. */
const numericValueSchema = z.union([z.number(), z.string()]);
const nullableString = z.string().nullable().optional();
const nullableDateLike = z.union([z.string(), z.date()]).nullable().optional();

// ============================================================================
// Auth & Business Context Schemas
// ============================================================================

export const authUserSchema = z.looseObject({
  id: z.string(),
  name: z.string().nullable().optional(),
  email: z.string(),
  role: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  isTrial: z.boolean().optional(),
  trialStartsAt: nullableDateLike,
  trialExpiresAt: nullableDateLike,
  createdAt: nullableDateLike,
});

export const businessMembershipSchema = z.looseObject({
  id: z.string(),
  userId: z.string(),
  businessId: z.string(),
  roleId: nullableString,
  isActive: z.boolean().optional(),
  createdAt: nullableDateLike,
});

export const loginResponseSchema = z.looseObject({
  success: z.literal(true),
  token: z.string().min(1),
  businesses: z.array(businessMembershipSchema).optional().default([]),
  activeBusinessId: nullableString,
  employeeId: nullableString,
  user: authUserSchema.extend({
    employeeId: nullableString,
  }),
});

export const meResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: authUserSchema,
});

export const businessSummarySchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  ownerId: nullableString,
  isActive: z.boolean().optional(),
  allocatedModules: z.array(z.string()).optional(),
});

export const memberBusinessEntrySchema = z.looseObject({
  businessUserId: z.string().optional(),
  role: z.looseObject({ id: z.string(), name: z.string() }).nullable().optional(),
  business: businessSummarySchema,
});

export const myBusinessesResponseSchema = z.looseObject({
  success: z.literal(true),
  user: z.looseObject({
    id: z.string().optional(),
    name: nullableString,
    email: nullableString,
    role: nullableString,
  }),
  ownedBusinesses: z.array(businessSummarySchema),
  memberBusinesses: z.array(memberBusinessEntrySchema),
});

export const assistantContextResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: z.looseObject({
    business: z.looseObject({
      id: z.string(),
      name: z.string(),
      ownerId: z.string(),
      isActive: z.boolean(),
      allocatedModules: z.array(z.string()),
    }),
    subscription: z.looseObject({
      status: nullableString,
      expiresAt: nullableDateLike,
      isActive: z.boolean(),
    }),
    user: z.looseObject({
      id: z.string(),
      isOwner: z.boolean(),
      role: z.looseObject({ id: z.string(), name: z.string() }).nullable(),
      permissions: z.array(z.string()),
    }),
  }),
});

export const userManagementRoleSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  businessId: z.string().optional(),
});

export const userManagementPermissionItemSchema = z.looseObject({
  id: z.string(),
  businessUserId: z.string().optional(),
  permissionId: z.string(),
  permission: z
    .looseObject({
      id: z.string(),
      moduleId: z.string().optional(),
      action: z.string(),
    })
    .optional(),
});

export const userManagementEntrySchema = z.looseObject({
  id: z.string(),
  userId: z.string(),
  businessId: z.string(),
  roleId: nullableString,
  isActive: z.boolean(),
  createdAt: nullableDateLike,
  user: z.looseObject({
    id: z.string(),
    name: nullableString,
    email: z.string(),
  }),
  role: userManagementRoleSchema.nullable(),
  userPermissions: z.array(userManagementPermissionItemSchema).optional(),
});

export const userManagementMetaSchema = z.looseObject({
  planName: nullableString,
  maxUsers: z.number().nullable(),
  currentUsersCount: z.number(),
  canAddMore: z.boolean(),
});

export const userManagementListResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: z.array(userManagementEntrySchema),
  meta: userManagementMetaSchema.optional(),
});

// ============================================================================
// Procurement Schemas
// ============================================================================

export const vendorSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  vendorCode: nullableString,
  name: z.string(),
  vendorType: nullableString,
  contactPerson: nullableString,
  email: nullableString,
  phone: nullableString,
  currency: nullableString,
  balance: numericValueSchema.nullable().optional(),
  openingBalance: numericValueSchema.nullable().optional(),
  preferredVendor: z.boolean().optional(),
  status: nullableString,
  isActive: z.boolean().optional(),
});

export const vendorsListResponseSchema = z.looseObject({
  success: z.literal(true),
  vendors: z.array(vendorSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  totalPages: z.number().optional(),
});

export const vendorDetailResponseSchema = z
  .looseObject({
    success: z.literal(true),
    data: vendorSchema.optional(),
    vendor: vendorSchema.optional(),
  })
  .refine((val) => val.data !== undefined || val.vendor !== undefined, {
    message: 'Expected data or vendor in vendor detail response',
  });

export const purchaseRequestItemSchema = z.looseObject({
  id: z.string(),
  productId: nullableString,
  description: nullableString,
  quantity: numericValueSchema,
  estimatedPrice: numericValueSchema.nullable().optional(),
});

export const purchaseRequestSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  requestNumber: nullableString,
  title: nullableString,
  department: nullableString,
  status: nullableString,
  priority: nullableString,
  requiredDate: nullableDateLike,
  items: z.array(purchaseRequestItemSchema).optional(),
});

export const purchaseRequestsListResponseSchema = z.looseObject({
  success: z.literal(true),
  requests: z.array(purchaseRequestSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  totalPages: z.number().optional(),
});

export const purchaseRequestDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  request: purchaseRequestSchema,
});

export const purchaseOrderItemSchema = z.looseObject({
  id: z.string(),
  productId: nullableString,
  description: nullableString,
  quantity: numericValueSchema,
  price: numericValueSchema.optional(),
  total: numericValueSchema.optional(),
});

export const purchaseOrderSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  poNumber: nullableString,
  vendorId: nullableString,
  warehouseId: nullableString,
  status: nullableString,
  subtotal: numericValueSchema.nullable().optional(),
  tax: numericValueSchema.nullable().optional(),
  discount: numericValueSchema.nullable().optional(),
  totalAmount: numericValueSchema.nullable().optional(),
  currency: nullableString,
  currencyCode: nullableString,
  currencySymbol: nullableString,
  items: z.array(purchaseOrderItemSchema).optional(),
});

export const purchaseOrdersListResponseSchema = z.looseObject({
  success: z.literal(true),
  orders: z.array(purchaseOrderSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  totalPages: z.number().optional(),
});

export const purchaseOrderDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  order: purchaseOrderSchema,
});

export const grnSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  grnNumber: nullableString,
  purchaseOrderId: nullableString,
  vendorId: nullableString,
  warehouseId: nullableString,
  status: nullableString,
  items: z.array(z.looseObject({ id: z.string() })).optional(),
});

export const grnsListResponseSchema = z.looseObject({
  success: z.literal(true),
  grns: z.array(grnSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  totalPages: z.number().optional(),
});

export const grnDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  grn: grnSchema,
});

export const billSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  billNumber: nullableString,
  status: nullableString,
  vendorId: nullableString,
  purchaseOrderId: nullableString,
  grnId: nullableString,
  subtotal: numericValueSchema.nullable().optional(),
  tax: numericValueSchema.nullable().optional(),
  discount: numericValueSchema.nullable().optional(),
  totalAmount: numericValueSchema.nullable().optional(),
  outstandingAmount: numericValueSchema.nullable().optional(),
  currency: nullableString,
  billDate: nullableDateLike,
  dueDate: nullableDateLike,
});

export const billsListResponseSchema = z.looseObject({
  success: z.literal(true),
  bills: z.array(billSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  totalPages: z.number().optional(),
});

export const billDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  bill: billSchema,
});

export const billPaymentsResponseSchema = z.looseObject({
  success: z.literal(true),
  payments: z.array(
    z.looseObject({
      id: z.string(),
      amount: numericValueSchema,
      paymentDate: nullableDateLike,
      paymentMode: nullableString,
    }),
  ),
});

// ============================================================================
// Inventory Schemas
// ============================================================================

export const productSearchItemSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  sku: nullableString,
  description: nullableString,
  price: numericValueSchema.nullable().optional(),
  unit: nullableString,
  taxCode: nullableString,
  availableStock: z.number(),
  stockDetails: z.array(z.looseObject({ id: z.string() })).optional(),
});

export const productSearchResponseSchema = z.looseObject({
  success: z.literal(true),
  products: z.array(productSearchItemSchema),
});

export const productSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  name: z.string(),
  sku: nullableString,
  description: nullableString,
  price: numericValueSchema.nullable().optional(),
  costPrice: numericValueSchema.nullable().optional(),
  type: nullableString,
  unit: nullableString,
  isActive: z.boolean().optional(),
});

export const productsListResponseSchema = z.looseObject({
  success: z.literal(true),
  products: z.array(productSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  totalPages: z.number().optional(),
});

export const productDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  product: productSchema,
});

export const warehouseSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  name: z.string(),
  code: nullableString,
  manager: nullableString,
  type: nullableString,
  city: nullableString,
  country: nullableString,
  isActive: z.boolean().optional(),
});

export const warehousesListResponseSchema = z.looseObject({
  success: z.literal(true),
  warehouses: z.array(warehouseSchema),
});

export const warehouseDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  warehouse: warehouseSchema,
});

export const stockLevelSchema = z.looseObject({
  id: z.string().optional(),
  productId: z.string(),
  warehouseId: nullableString,
  quantity: numericValueSchema,
  reservedQty: numericValueSchema.optional(),
  damagedQty: numericValueSchema.optional(),
  product: z
    .looseObject({
      id: z.string(),
      name: z.string(),
      sku: nullableString,
      price: numericValueSchema.nullable().optional(),
      costPrice: numericValueSchema.nullable().optional(),
    })
    .optional(),
  warehouse: z
    .looseObject({
      id: z.string(),
      name: z.string(),
      code: nullableString,
    })
    .nullable()
    .optional(),
});

export const stockLevelsResponseSchema = z.looseObject({
  success: z.literal(true),
  stock: z.array(stockLevelSchema),
});

// ============================================================================
// Sales Schemas
// ============================================================================

export const customerSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  company: nullableString,
  email: nullableString,
  phone: nullableString,
  industry: nullableString,
  crmStatus: nullableString,
  accountType: nullableString,
  country: nullableString,
  currency: nullableString,
});

export const customersListResponseSchema = z.looseObject({
  success: z.literal(true),
  customers: z.array(customerSchema),
  pagination: z
    .looseObject({
      totalCount: z.number().optional(),
      currentPage: z.number().optional(),
      total: z.number().optional(),
      page: z.number().optional(),
      limit: z.number().optional(),
      totalPages: z.number().optional(),
      hasNextPage: z.boolean().optional(),
      hasPrevPage: z.boolean().optional(),
    })
    .optional(),
});

export const customerDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  customer: customerSchema,
});

export const unpaidInvoiceSummarySchema = z.looseObject({
  id: z.string(),
  invoiceNumber: nullableString,
  grandTotal: numericValueSchema.nullable().optional(),
  amountPaid: numericValueSchema.nullable().optional(),
  currency: nullableString,
  dueDate: nullableDateLike,
  status: nullableString,
  invoiceDate: nullableDateLike,
});

export const customerUnpaidInvoicesResponseSchema = z.looseObject({
  success: z.literal(true),
  invoices: z.array(unpaidInvoiceSummarySchema),
});

export const quotationSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  quoteNumber: nullableString,
  customerId: nullableString,
  status: nullableString,
  grandTotal: numericValueSchema.nullable().optional(),
  currency: nullableString,
  customer: z.looseObject({ id: z.string(), company: nullableString }).nullable().optional(),
  items: z.array(z.looseObject({ id: z.string() })).optional(),
});

export const quotationsListResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: z.array(quotationSchema),
});

export const quotationDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: quotationSchema,
});

export const salesOrderSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  orderNumber: nullableString,
  customerId: nullableString,
  status: nullableString,
  grandTotal: numericValueSchema.nullable().optional(),
  currency: nullableString,
  customer: z.looseObject({ id: z.string(), company: nullableString }).nullable().optional(),
  items: z.array(z.looseObject({ id: z.string() })).optional(),
});

export const salesOrdersListResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: z.array(salesOrderSchema),
});

export const salesOrderDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: salesOrderSchema,
});

export const invoiceSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  invoiceNumber: nullableString,
  customerId: nullableString,
  salesOrderId: nullableString,
  status: nullableString,
  grandTotal: numericValueSchema.nullable().optional(),
  amountPaid: numericValueSchema.nullable().optional(),
  currency: nullableString,
  invoiceDate: nullableDateLike,
  dueDate: nullableDateLike,
  items: z.array(z.looseObject({ id: z.string() })).optional(),
});

export const invoicesListResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: z.array(invoiceSchema),
});

export const invoiceDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: invoiceSchema,
});

export const paymentSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  paymentNumber: nullableString,
  amount: numericValueSchema,
  paymentDate: nullableDateLike,
  paymentMode: nullableString,
  transactionId: nullableString,
  currency: nullableString,
  customerId: nullableString,
  invoiceId: nullableString,
});

export const paymentsListResponseSchema = z.looseObject({
  success: z.literal(true),
  message: z.string().optional(),
  data: z.array(paymentSchema),
});

export const paymentDetailResponseSchema = z.looseObject({
  success: z.literal(true),
  data: paymentSchema.extend({
    unappliedBalance: numericValueSchema.optional(),
  }),
});

// ============================================================================
// HR Schemas
// ============================================================================

export const leaveSchema = z.looseObject({
  id: z.string(),
  employeeId: z.string(),
  date: nullableDateLike,
  type: nullableString,
  reason: nullableString,
  status: nullableString,
  employee: z
    .looseObject({
      id: z.string(),
      name: nullableString,
      designation: nullableString,
    })
    .nullable()
    .optional(),
});

export const leavesResponseSchema = z.looseObject({
  success: z.literal(true),
  data: z.array(leaveSchema),
});

export const attendanceLogSchema = z.looseObject({
  id: z.string(),
  businessId: z.string().optional(),
  employeeId: z.string(),
  date: nullableDateLike,
  status: nullableString,
  checkIn: nullableDateLike,
  checkOut: nullableDateLike,
  employee: z
    .looseObject({
      id: z.string(),
      name: nullableString,
    })
    .nullable()
    .optional(),
});

export const attendanceListResponseSchema = z.looseObject({
  success: z.literal(true),
  logs: z.array(attendanceLogSchema),
});

export type LoginResponse = z.infer<typeof loginResponseSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
export type MyBusinessesResponse = z.infer<typeof myBusinessesResponseSchema>;
export type AssistantContextResponse = z.infer<typeof assistantContextResponseSchema>;
export type UserManagementListResponse = z.infer<typeof userManagementListResponseSchema>;
export type VendorsListResponse = z.infer<typeof vendorsListResponseSchema>;
export type VendorDetailResponse = z.infer<typeof vendorDetailResponseSchema>;
export type PurchaseRequestsListResponse = z.infer<typeof purchaseRequestsListResponseSchema>;
export type PurchaseRequestDetailResponse = z.infer<typeof purchaseRequestDetailResponseSchema>;
export type PurchaseOrdersListResponse = z.infer<typeof purchaseOrdersListResponseSchema>;
export type PurchaseOrderDetailResponse = z.infer<typeof purchaseOrderDetailResponseSchema>;
export type GrnsListResponse = z.infer<typeof grnsListResponseSchema>;
export type GrnDetailResponse = z.infer<typeof grnDetailResponseSchema>;
export type BillsListResponse = z.infer<typeof billsListResponseSchema>;
export type BillDetailResponse = z.infer<typeof billDetailResponseSchema>;
export type BillPaymentsResponse = z.infer<typeof billPaymentsResponseSchema>;
export type ProductSearchResponse = z.infer<typeof productSearchResponseSchema>;
export type ProductsListResponse = z.infer<typeof productsListResponseSchema>;
export type ProductDetailResponse = z.infer<typeof productDetailResponseSchema>;
export type WarehousesListResponse = z.infer<typeof warehousesListResponseSchema>;
export type WarehouseDetailResponse = z.infer<typeof warehouseDetailResponseSchema>;
export type StockLevelsResponse = z.infer<typeof stockLevelsResponseSchema>;
export type CustomersListResponse = z.infer<typeof customersListResponseSchema>;
export type CustomerDetailResponse = z.infer<typeof customerDetailResponseSchema>;
export type CustomerUnpaidInvoicesResponse = z.infer<typeof customerUnpaidInvoicesResponseSchema>;
export type QuotationsListResponse = z.infer<typeof quotationsListResponseSchema>;
export type QuotationDetailResponse = z.infer<typeof quotationDetailResponseSchema>;
export type SalesOrdersListResponse = z.infer<typeof salesOrdersListResponseSchema>;
export type SalesOrderDetailResponse = z.infer<typeof salesOrderDetailResponseSchema>;
export type InvoicesListResponse = z.infer<typeof invoicesListResponseSchema>;
export type InvoiceDetailResponse = z.infer<typeof invoiceDetailResponseSchema>;
export type PaymentsListResponse = z.infer<typeof paymentsListResponseSchema>;
export type PaymentDetailResponse = z.infer<typeof paymentDetailResponseSchema>;
export type LeavesResponse = z.infer<typeof leavesResponseSchema>;
export type AttendanceListResponse = z.infer<typeof attendanceListResponseSchema>;

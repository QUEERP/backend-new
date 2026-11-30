# Seed Data Needed for Phase 1 Golden Tests (`"testing"` Business)

Observed live record counts on `"testing"` (`2026-11-27`) vs what Phase 1 read-only golden tests need. Please create the missing items through QueERP's UI screens (no direct DB edits required).

## Current Counts & Missing Items

| Area | Endpoint Observed Count (`"testing"`) | Gap / What to Create in QueERP UI |
| --- | --- | --- |
| **Product Search** | `GET /api/products/search?q=`: **`0`** (`GET /api/products`: **`3`**) | Verify the 3 products are marked **Active** (`isActive: true`) and have clear names/SKUs, or create 2–3 active `GOODS` products so product search returns results. |
| **Inventory Stock Levels** | `GET /api/inventory/stock/levels`: **`0`** (warehouses: **`2`**) | Add opening stock or receive goods via GRN / stock adjustment for `GOODS` products across the 2 warehouses so stock levels and low-stock queries have data. |
| **Customer Unpaid Invoices** | `GET /api/customers/:id/unpaid-invoices` on first customer: **`0`** (`GET /api/invoices`: **`13`**) | Check which customer has the unpaid invoices shown on the dashboard, or create 1–2 **UNPAID / OVERDUE** invoices attached to a known test customer so unpaid-invoice lookup queries return results. |
| **Vendor Bill Payments** | `GET /api/purchase/bills/:billId/payments` on first bill: **`0`** (`bills`: **`6`**) | Record at least 1 payment on one vendor bill so bill-payment history queries return non-empty results. |
| **Employee Linkage for Test User** | `POST /api/auth/login`: **`employeeId: null`** | Create an **Employee** record in HR linked to the `TEST_QUEERP_EMAIL` user account so `/api/leaves/me` and `my_attendance` work for the Owner account (or add a dedicated employee test user). |
| **HR Leaves** | `GET /api/leaves`: **`0`** (`GET /api/leaves/me`: `401` due to `employeeId: null`) | Submit 1–2 leave requests (e.g., 1 Approved, 1 Pending) for the linked Employee account. |
| **HR Attendance** | `GET /api/attendance`: **`0`** (for today's date) | Mark attendance for today for the linked Employee (and ideally 1 other employee so assistant self-filtering can be verified). |

## Already Populated on `"testing"` (No Seed Needed Unless Testing Edge Cases)

- Users: `4`
- Vendors: `4`
- Purchase Requests: `2`
- Purchase Orders: `6`
- GRNs: `6`
- Vendor Bills: `6`
- Warehouses: `2`
- Customers: `13`
- Quotations: `4`
- Sales Orders: `6`
- Invoices: `13`
- Payments: `7`


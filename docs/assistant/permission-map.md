# QueERP Assistant Phase 1 Permission Map & DB Verification

Docs-only specification for **Layer 2** and **Layer 3 (`permission-mirror`)**, verified read-only against Postgres (`Module` and `Permission` tables) on `2026-11-27`.

---

## 1. Mirror Evaluation Rules (Exact Copy of `checkPermission.js`)

From [checkPermission.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/middlewares/checkPermission.js#L4-L124):

1. **Owner bypass (lines 13–20):** Compare `business.ownerId === userId`. Owners are granted full access immediately, **without** requiring a `BusinessUser` membership row.
2. **Active membership check (lines 25–36):** Look up `BusinessUser` (`userId`, `businessId`, `isActive: true`). Deny (`403`) if absent.
3. **Admin / Owner role bypass (lines 38–45):** If `membership.role?.name` is strictly one of `'Admin'`, `'SUPER_ADMIN'`, or `'Owner'`, grant access immediately without checking individual permission rows.
4. **Module matching (lines 50–76):** Case-insensitive match against `[mod, singularMod, pluralMod]` (stripping/adding trailing `'s'`). Special alias for `'user'` / `'users'` also accepts `'user_management'` and `'usermanagement'`. Note: spaces and underscores (`Purchase Order` vs `sales_order`) are **not** aliased by `checkPermission.js`.
5. **Action aliases (lines 59–65):** Case-insensitive match including:
   - `view` <-> `read`
   - `edit` <-> `update`
   - `create` -> `create`, `add`, `write`
   - `add` -> `add`, `create`, `write`
6. **Direct + Role union (lines 78–112):** Grants access if **either** `UserPermission` (`businessUserId: membership.id`) **or** `RolePermission` (`roleId: membership.roleId`) contains a matching permission. `RolePermission` **does** apply at runtime.

---

## 2. Phase 1 Tool Permission Map & Real DB Verification

### Distinct `Module` Names & `Permission` Actions Observed in Postgres (`SELECT` only)

- **Modules (`28` distinct rows):** `Account`, `Bills`, `Contract`, `Customer`, `Deals`, `Employee`, `Invoice`, `Journal Entries`, `Leads`, `Milestones`, `Payment`, `Payroll`, `Products`, `Purchase Order`, `Quotation`, `Reports`, `Sales Order`, `Settings`, `Stock`, `Subcribtion`, `Task`, `Tax`, `User`, `Warehouse`, `contact`, `customer`, `deal`, `lead`
- **Actions (`8` distinct values across `Permission`):** `TAX_OVERRIDE`, `approve`, `create`, `delete`, `edit`, `read`, `update`, `view`

### Permission Map vs Real Database Status

> Under `checkPermission.js` matching rules (case-insensitive module singular/plural + `view`<->`read`), **10 of the 11** mapped keys currently do **not** exist in the database's `Permission` table (`create`/`update`/`delete` exist on those modules, while `read`/`view` rows have not been seeded or assigned; additionally `purchase` and `vendor` modules do not exist, and `Sales Order` has a space instead of an underscore). Only `customer:read` currently exists.

| Layer / Scope | Assistant Tools | Required Permission / Rule | DB Check Status | Closest Existing DB Entry & Gap Notes |
| --- | --- | --- | --- | --- |
| **Layer 2 (Admin/Owner)** | `get_business_users` (`GET /api/user-management`) | `user:read` (Owner/Admin check) | **not found** (`User` has `create, delete, update`) | Closest module: `User` (no `read`/`view` row). Owners & `Admin`/`Owner`/`SUPER_ADMIN` roles bypass via rule #1/#3. |
| **Procurement** | `list_vendors`, `get_vendor` | `vendor:read` | **not found** (module `vendor` absent) | No `vendor` module in DB (closest modules: `Purchase Order`, `Bills`; neither has `read`/`view`). |
| **Procurement** | `list_purchase_requests`, `get_purchase_request`, `list_purchase_orders`, `get_purchase_order`, `list_goods_receipts`, `get_goods_receipt`, `list_vendor_bills`, `get_vendor_bill`, `get_bill_payments` | `purchase:read` | **not found** (module `purchase` absent) | Closest DB modules: `Purchase Order` (`create, update`) and `Bills` (`create, delete, update`) — neither matches `purchase` and neither has `read`/`view`. |
| **Inventory** | `search_products`, `list_products`, `get_product` | `product:read` | **not found** (`Products` has `create, delete, update`) | Closest module: `Products` (matches `product` plural rule), missing `read`/`view` action row. |
| **Inventory** | `list_warehouses`, `get_warehouse` | `warehouse:read` | **not found** (`Warehouse` has `create, delete, update`) | Closest module: `Warehouse`, missing `read`/`view` action row. |
| **Inventory** | `get_stock_levels` | `stock:read` | **not found** (`Stock` has `create, delete, update`) | Closest module: `Stock`, missing `read`/`view` action row. |
| **Sales** | `list_customers`, `get_customer` | `customer:read` | **exists** | Exact match in DB: `customer` has `create, read, update` (also `Customer` has `create, delete, update`). |
| **Sales** | `list_invoices`, `get_invoice`, `get_customer_unpaid_invoices` | `invoice:read` | **not found** (`Invoice` has `create, delete, update`) | Closest module: `Invoice`, missing `read`/`view` action row. |
| **Sales** | `list_quotations`, `get_quotation` | `quotation:read` | **not found** (`Quotation` has `create, delete, update`) | Closest module: `Quotation`, missing `read`/`view` action row. |
| **Sales** | `list_sales_orders`, `get_sales_order` | `sales_order:read` | **not found** (`Sales Order` has space + no `read`/`view`) | Closest module: `Sales Order` (has a space, so `sales_order` does **not** match in `checkPermission.js`), and only has `create, delete, update`. |
| **Sales** | `list_payments`, `get_invoice_payments`, `get_payment_details` | `payment:read` | **not found** (`Payment` has `create, delete, update`) | Closest module: `Payment`, missing `read`/`view` action row. |
| **HR (Self-Service)** | `my_leaves` (`GET /api/leaves/me`), `my_attendance` (`GET /api/attendance` filtered by `session.employeeId`) | Self-service: **no permission key required**; requires `session.employeeId` (`null` -> `"No employee profile is linked to your account."`) | n/a (identity-scoped) | Team-wide `list_leaves` (`GET /api/leaves`) and unfiltered team attendance are **excluded from Phase 1**. Note: `attendance` module does not exist in DB either. |

### Proposed Options for Missing DB Keys (Before Step 2C)

1. **Seed/assign missing `read` permissions via existing QueERP mechanism (`syncUserPermissions` / `/api/modules`):** Because `permissionController.syncUserPermissions` automatically creates missing `Module` and `Permission` rows when granting permissions to a role/member (e.g., `purchase:read`, `vendor:read`, `product:read`, `warehouse:read`, `stock:read`, `invoice:read`, `quotation:read`, `sales_order:read`, `payment:read`, `user:read`), assigning those permissions to a restricted test user naturally populates them with zero schema changes.
2. **`sales_order` vs `Sales Order` and `purchase` vs `Purchase Order` / `Bills`:** Either standardize the permission seed to lowercase `sales_order:read` / `purchase:read` / `vendor:read` (matching route `checkPermission` strings in `salesorderRoutes.js`, `purchase/*.routes.js`, `vendor.routes.js`), **or** have the assistant permission map declare synonym fallback keys (e.g., `Sales Order:read` or `Purchase Order:read` / `Bills:read`) only if existing DB roles use the UI display names.


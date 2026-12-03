# QueERP Security Findings (Phase 1 Read-Only Surface Audit)

Audited on branch `uat` during Step 2B without modifying any QueERP source files.
These findings document gaps in upstream QueERP Express routes that **Layer 3 (`permission-mirror`)** and assistant tool handlers **must** compensate for before any QueERP endpoint is called.

---

## 1. Phase 1 `GET` Routes Missing `checkPermission(...)` (`NONE`)

QueERP enforces `checkPermission` on write endpoints (`POST`/`PUT`/`PATCH`/`DELETE`), **Customer** reads, **Invoice** reads, and **Payment** reads, **but omits `checkPermission` on the following 15 Phase 1 `GET` routes** (every route below only runs `auth` + `business` middleware, or `authMiddleware` alone on business users):

| Module | Endpoint | File & Line | Observed Middleware Chain | Upstream Impact | Assistant Mitigation |
| --- | --- | --- | --- | --- | --- |
| Business | `GET /api/business/:businessId/users` | [businessRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/businessRoutes.js#L25) | `authMiddleware` only | Any authenticated user can query user list for arbitrary `businessId` | Gate tool with `user:read` + check membership/context |
| Procurement | `GET /api/purchase/vendors` | [vendor.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/vendor.routes.js#L8) | `auth`, `business` | Any active business member can list vendors (`POST`/`PUT`/`DELETE` check `vendor:*`) | Enforce `vendor:read` in `permission-mirror` |
| Procurement | `GET /api/purchase/vendors/:id` | [vendor.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/vendor.routes.js#L9) | `auth`, `business` | Any active business member can read vendor details | Enforce `vendor:read` in `permission-mirror` |
| Procurement | `GET /api/purchase/requests` | [purchaseRequest.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/purchaseRequest.routes.js#L8) | `auth`, `business` | Any active business member can list PRs (`POST`/`PUT` check `purchase:*`) | Enforce `purchase:read` (or `purchase_order:read`) |
| Procurement | `GET /api/purchase/requests/:id` | [purchaseRequest.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/purchaseRequest.routes.js#L9) | `auth`, `business` | Any active business member can read PR details | Enforce `purchase:read` (or `purchase_order:read`) |
| Procurement | `GET /api/purchase/orders` | [purchaseOrder.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/purchaseOrder.routes.js#L8) | `auth`, `business` | Any active business member can list POs (`POST`/`PUT`/`PATCH` check `purchase:*`) | Enforce `purchase_order:read` / `purchase:read` |
| Procurement | `GET /api/purchase/orders/:id` | [purchaseOrder.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/purchaseOrder.routes.js#L9) | `auth`, `business` | Any active business member can read PO details | Enforce `purchase_order:read` / `purchase:read` |
| Procurement | `GET /api/purchase/grn` | [grn.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/grn.routes.js#L8) | `auth`, `business` | Any active business member can list GRNs (`POST` checks `purchase:create`) | Enforce `purchase:read` in `permission-mirror` |
| Procurement | `GET /api/purchase/grn/:id` | [grn.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/grn.routes.js#L9) | `auth`, `business` | Any active business member can read GRN details | Enforce `purchase:read` in `permission-mirror` |
| Procurement | `GET /api/purchase/bills` | [bill.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/bill.routes.js#L9) | `auth`, `business` | Any active business member can list vendor bills (`POST` checks `purchase:create`; legacy `BillRoutes.js` uses `bill:*`) | Enforce `purchase:read` / `bill:read` |
| Procurement | `GET /api/purchase/bills/:id` | [bill.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/bill.routes.js#L10) | `auth`, `business` | Any active business member can read bill details | Enforce `purchase:read` / `bill:read` |
| Procurement | `GET /api/purchase/bills/:billId/payments` | [bill.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/purchase/bill.routes.js#L14) | `auth`, `business` | Any active business member can list vendor bill payments | Enforce `purchase:read` / `payment:read` |
| Inventory | `GET /api/products/search`, `GET /api/products`, `GET /api/products/:id` | [productRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/productRoutes.js#L37-L41) | `auth`, `business` | Any active business member can read/search products (`POST`/`PUT`/`DELETE` check `product:*`) | Enforce `product:read` |
| Inventory | `GET /api/inventory/warehouses`, `GET /api/inventory/warehouses/:id` | [warehouse.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/inventory/warehouse.routes.js#L8-L9) | `auth`, `business` | Any active business member can read warehouses (`POST`/`PUT`/`DELETE` check `warehouse:*`) | Enforce `warehouse:read` |
| Inventory | `GET /api/inventory/stock/levels` | [stock.routes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/inventory/stock.routes.js#L8) | `auth`, `business` | Any active business member can read stock levels (`erpRoutes.js:39,48` check `stock:read`; writes check `stock:*`) | Enforce `stock:read` |
| Sales | `GET /api/quotations`, `GET /api/quotations/:id` | [quotationRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/quotationRoutes.js#L15-L27) | `auth`, `business` | Any active business member can read quotations (even though `/:id/download-pdf` on line 65 checks `quotation:read`) | Enforce `quotation:read` |
| Sales | `GET /api/salesorder`, `GET /api/salesorder/:id` | [salesorderRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/salesorderRoutes.js#L23-L35) | `auth`, `business` | Any active business member can read sales orders (even though `/:id/download-pdf` on line 73 checks `sales_order:read`) | Enforce `sales_order:read` |
| HR | `GET /api/leaves/me`, `GET /api/leaves` | [leaveRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/leaveRoutes.js#L10-L11) | `authMiddleware`, `businessMiddleware`, `checkBusinessSubscription` | `checkPermission("Leave","view")` / `checkPermission("Leave","read")` are commented out; `GET /api/leaves` returns all business leaves | Restrict `/api/leaves` to HR/admin or `Leave:read`; `/api/leaves/me` already isolates by `req.user.employeeId` |
| HR | `GET /api/attendance` | [attendanceRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/attendanceRoutes.js#L6) | `auth`, `business` | Any active business member can read all employees' attendance logs | Filter by session `employeeId` or require HR/Employee read permission |

---

## 2. `GET /api/attendance` Returns All Employees' Attendance Logs

- **Locations:** [attendanceRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/attendanceRoutes.js#L6) and [attendanceController.js (`exports.getLogs`)](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/controllers/attendanceController.js#L1-L40).
- **Finding:** `getLogs` filters solely by `businessId` and `date` (`gte: startOfDay, lte: endOfDay`), includes `employee: { select: { name: true, id: true } }`, and returns `{ success: true, logs }` across **all employees** in the business. It accepts no `employeeId` query parameter and performs no `checkPermission` check.
- **Risk:** A regular employee asking the assistant for "my attendance today" would receive the entire company's attendance records unless the assistant filters or gates the response.
- **Assistant Mitigation:**
  1. For self-service ("my attendance") queries, filter `logs` strictly by `log.employeeId === session.employeeId` (never pass other employees' rows to the LLM context).
  2. For company-wide ("all employees attendance") queries, require `Employee:view` / `Employee:read` or Owner/Admin role in Layer 3 before exposing full logs.

---

## 3. `GET /api/business/:businessId/users` Missing `businessMiddleware` (Cross-Tenant IDOR Risk)

- **Route:** [businessRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/businessRoutes.js#L25):
  ```js
  router.get("/:businessId/users", authMiddleware, businessController.getBusinessUsersList);
  ```
- **Controller:** [businessController.js (`exports.getBusinessUsersList`)](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/controllers/businessController.js#L379-L416):
  - Takes `const { businessId } = req.params;` directly from the URL parameter.
  - Queries `prisma.businessUser.findMany({ where: { businessId, isActive: true }, include: { user: true, role: true } })`.
  - Returns `{ id, name, email, role, department, avatar, status }` for every active member of that `businessId`.
- **Code Analysis — Can a Non-Member Read Another Business's User List?**
  - **Yes.** Because neither `businessMiddleware` nor `checkPermission` is attached, and `getBusinessUsersList` never checks `req.user` against `Business.ownerId` or `prisma.businessUser` for `:businessId`, **any authenticated QueERP user** (with a valid JWT) who supplies any arbitrary `:businessId` can read that business's member names, email addresses, and roles.
  - By contrast, [userManagementRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/userManagementRoutes.js#L18-L21) mounts `authMiddleware`, `businessMiddleware`, and `checkPermission("user", "read")` on `GET /`.
- **Live Probe Status:** Live HTTP testing was **not** executed in this audit (cross-business probing of other businesses is disallowed, and staging env vars `QUEERP_API_URL` / `TEST_QUEERP_EMAIL` / `TEST_QUEERP_PASSWORD` are not currently set in `backend/.env`), so this finding is established by direct code inspection of `businessRoutes.js:25` and `businessController.js:379-416`.
- **Assistant Mitigation:**
  1. Only call `GET /api/business/:businessId/users` after Layer 2/3 verification confirms the authenticated user belongs to `session.businessId` and holds `user:read` (or is Owner/Admin).
  2. Never expose another `businessId` to user-controlled parameters.

---

## 4. Recommended QueERP-Side Fixes (Backlog / F23 — Do Not Modify QueERP Code Here)

1. **`GET /api/business/:businessId/users` ([businessRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/businessRoutes.js#L25)):**
   - Add `businessMiddleware` (ensuring `req.params.businessId` aligns with the authenticated user's active business membership and subscription) and `checkPermission("user", "read")`, or deprecate/replace callers with `GET /api/user-management`.
   - Meanwhile, the Assistant uses **`GET /api/user-management`** exclusively for Layer 2 user lookups and never calls `/api/business/:businessId/users`.
2. **`GET /api/attendance` ([attendanceRoutes.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/routes/attendanceRoutes.js#L6)):**
   - Scope `exports.getLogs` to `req.user.employeeId` for non-privileged employees, and require an RBAC permission (e.g., `Employee:view` or a dedicated `attendance:read` key) before returning company-wide attendance logs.
   - Meanwhile, the Assistant excludes team-wide attendance from Phase 1 and filters `my_attendance` strictly to `session.employeeId`.
3. **Database `Module` & `Permission` table alignment (F23 backlog):**
   - Most Phase 1 modules have no `'read'` permission rows in the database (only `customer` has `read`), and the module names `'Sales Order'` (space) and `'purchase'` (missing) never match `checkPermission` keys. Add `read` rows and fix names in QueERP.

---

## 5. QueERP Bugs Found

1. **`GET /api/customers/:id` returns HTTP `500` ([customerController.js](file:///c:/Users/DELL/Downloads/new-queerp/backend/src/controllers/customerController.js#L554-L558)):**
   - **Cause:** `prisma.customer.findFirst` includes `accountOwner: { select: { id: true, name: true, email: true } }`, where `accountOwner` points to `BusinessUser` (which has no `name` or `email` scalar fields; those live on `BusinessUser.user`).
   - **Impact:** Live contract check fails with `PrismaClientValidationError`.
   - **Assistant Workaround:** `get_customer` uses `GET /api/customers?search=...` (which returns HTTP 200 with customer rows, `customerContacts`, `bankAccounts`, and resolved `email`) and returns the customer when there is an exact/single match; `QueerpClient.getCustomer` is retained in code but marked `@deprecated` / unused for Phase 1.




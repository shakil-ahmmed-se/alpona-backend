# Declarative RBAC & Outlet Scoping Matrix (`Alpona`)

> **Rule**: Components and services NEVER check `role === 'admin'` inline. Every check evaluates declarative `resource:action` permissions via `can(user, permission, targetOutletId)` or `assertCan(...)`, enforced identically in UI guards, route guards, and the repository/service layer.

---

## 1. Roles & Branch Scope

| Role | Outlet Scope | Discount Ceiling | Refund Ceiling | Typical Persona |
|---|---|---|---|---|
| `customer` | Own `customerId` only | Coupon-only | N/A (can request return) | Online / F-commerce shopper |
| `sales` | Single outlet (`outletIds.length === 1`) | Max **10%** of subtotal | **৳0** (cannot refund) | Store cashier / Messenger sales rep |
| `manager` | Assigned outlets (`outletIds.length >= 1`) | Max **25%** of subtotal | Up to **৳10,000** (`1,000,000` poisha) | Branch / Regional Retail Manager |
| `admin` | Global (`*` all outlets) | **100%** (unlimited) | **Unlimited** | Business Owner / Operations Lead |

---

## 2. Full `resource:action` Permission Matrix

| Permission Key | Description | `customer` | `sales` | `manager` | `admin` |
|---|---|:---:|:---:|:---:|:---:|
| `catalog:read` | Browse active storefront catalog & variants | Yes | Yes | Yes | Yes |
| `catalog:create` | Create products & generate variant matrices | — | — | — | Yes |
| `catalog:update` | Edit product details, pricing & publish state | — | — | Limited (stock status) | Yes |
| `catalog:delete` | Archive/delete products | — | — | — | Yes |
| `order:create:web` | Place storefront checkout order | Yes | Yes | Yes | Yes |
| `order:create:social` | Create POS / FB / WhatsApp / IG quick order | — | Yes (own outlet) | Yes (own outlets) | Yes |
| `order:read:own` | View own customer orders | Yes | Yes | Yes | Yes |
| `order:read:outlet` | View orders scoped to `user.outletIds` | — | Yes | Yes | Yes |
| `order:read:all` | View orders across all outlets | — | — | — | Yes |
| `order:update:status` | Advance `pending→confirmed→packed→shipped→delivered` | — | Yes (own outlet) | Yes (own outlets) | Yes |
| `order:cancel:pre_ship` | Cancel order before `shipped` | Yes (own, window) | Yes (own outlet) | Yes (own outlets) | Yes |
| `order:cancel:post_ship` | Cancel/override after `shipped` | — | — | Yes (own outlets) | Yes |
| `order:discount:apply` | Apply manual/custom order discount | — | Up to 10% | Up to 25% | Unlimited |
| `order:refund` | Issue credit note & refund | — | — | Up to ৳10,000 | Unlimited |
| `payment:collect_cod` | Mark COD cash collected & reconcile | — | Yes (own outlet) | Yes (own outlets) | Yes |
| `invoice:read` | View & print A4 / 80mm thermal invoice | Yes (own) | Yes (own outlet) | Yes (own outlets) | Yes |
| `inventory:read:outlet` | View stock & ledger for assigned outlets | — | Yes | Yes | Yes |
| `inventory:read:all` | View stock across all outlets (for transfers/BOPIS) | — | — | Yes (read-only) | Yes |
| `inventory:adjust` | Adjust stock onHand with mandatory reason | — | — | Yes (own outlets) | Yes |
| `inventory:transfer:request` | Request stock transfer between outlets | — | — | Yes (to/from own) | Yes |
| `inventory:transfer:approve` | Approve & dispatch/receive stock transfer | — | — | Yes (own outlets) | Yes |
| `customer:read` | View customer profiles & order history | — | Yes | Yes | Yes |
| `customer:update` | Edit customer tags, notes & contact | — | — | Yes | Yes |
| `customer:block` | Block/unblock customer or override COD ban | — | — | Yes | Yes |
| `report:view:sales_own` | View personal sales KPIs | — | Yes | Yes | Yes |
| `report:view:outlet` | View outlet KPIs, staff sales & CSV export | — | — | Yes (own outlets) | Yes |
| `report:view:global` | View cross-outlet comparison & valuation | — | — | — | Yes |
| `courier:book` | Create Pathao/Steadfast/REDX consignment | — | Yes (own outlet) | Yes (own outlets) | Yes |
| `settings:outlets:manage` | Create/edit outlets & invoice prefixes | — | — | — | Yes |
| `settings:users:manage` | Create staff users & assign roles/outlets | — | — | — | Yes |
| `settings:payments:manage` | Configure bKash/SSLCommerz/VAT/delivery zones | — | — | — | Yes |
| `audit:read` | Inspect immutable audit log | — | — | — | Yes |

---

## 3. Outlet Scoping & Service-Layer Enforcement

1. **Mandatory AuthContext**: Every repository query (`orders.list`, `inventory.list`, `reports.summary`, `transfers.list`) requires an `AuthContext`.
2. **Automatic Filtering**:
   - If `user.role === 'admin'`, optional `outletFilter` applies (`'ALL'` or specific `outletId`).
   - If `user.role === 'manager' | 'sales'`, any `outletFilter` outside `user.outletIds` throws `AuthorizationError (403)`. Unfiltered queries automatically filter `WHERE outlet_id IN (user.outletIds)`.
3. **Cross-Outlet Read Exception**:
   - Storefront `catalog` queries only expose `isInStock` boolean or pickup-eligible outlet counts without leaking internal supplier cost (`costPoisha`).
   - Managers initiating a transfer can view destination outlet availability (`inventory:read:all`) but cannot mutate stock outside `user.outletIds`.
4. **Audit Logging**:
   - Mutations for `inventory:adjust`, `inventory:transfer:*`, `order:refund`, `catalog:update` (price changes), `customer:block`, and `settings:*` emit an immutable `AuditLog` record containing `actorId`, `actorRole`, `outletId`, `action`, `entityType`, `entityId`, `beforeJson`, `afterJson`, and `createdAt`.

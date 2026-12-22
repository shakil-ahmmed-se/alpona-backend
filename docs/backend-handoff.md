# Alpona Backend Handoff Guide (Separate Backend Project)

This repository stays **frontend-only** (`React 19 + Vite 8 + Tailwind v4`). Use this guide together with the other files in `/docs/` to build the backend in a separate project and connect it with zero UI changes.

## 1. Docs Pack (Copy `/docs/` into Your Backend Project)

| File | What to use it for |
| --- | --- |
| `docs/api-contract.yaml` | OpenAPI 3.1.0 REST specification matching `httpRepositories.ts` |
| `docs/data-model.md` | Mermaid ER diagram, 31 PostgreSQL tables, `pg_trgm` fuzzy-search indexes |
| `docs/rbac-matrix.md` | `customer` / `sales` / `manager` / `admin` permissions, discount & refund ceilings, outlet scoping |
| `docs/payment-flow.md` | Payment state machines, atomic stock reservation, idempotent deduction & restock rules |
| `docs/architecture.md` | Feature boundaries and integer poisha money standard |
| `src/shared/types/domain.ts` | Copy directly as shared TypeScript DTO/enum definitions |
| `src/shared/schemas/domain.ts` | Copy directly as Zod request validation schemas |
| `src/features/payments/stateMachine.ts` | Reference transition rules for orders & payment attempts |
| `src/features/auth-rbac/permissions.ts` | Reference `ROLE_PERMISSIONS`, `ROLE_LIMITS`, `assertCan()`, `scopeByOutlets()` |

---

## 2. Connecting This Frontend to Your Backend

Set these environment variables when deploying or running the frontend against your backend:

```env
VITE_DATA_SOURCE="api"
VITE_API_BASE_URL="https://api.yourdomain.com/api/v1"
```

Required backend HTTP conventions (see `src/services/repositories/http/httpRepositories.ts`):
- **Auth header:** `Authorization: Bearer <token>` on protected endpoints.
- **Idempotency:** Read `Idempotency-Key` header (UUID) on `POST /checkout` and `POST /orders/staff`.
- **CORS:** Allow your frontend origin, credentials if needed, and headers `Content-Type`, `Authorization`, `Idempotency-Key`.
- **Money format:** **Integer poisha everywhere** (`100 poisha = 1 BDT`). Never use floating-point floats for prices, VAT, discounts, or totals.
- **BD Phone normalization:** Strip spaces/dashes and `+88` / `88` prefix so every stored phone is 11 digits (`01XXXXXXXXX`).
- **Query param names:** Use `httpQueryBuilders.ts` verbatim (`category`, `color`, `size`, `inStockOnly`, `discountedOnly`, `minPricePoisha`, `maxPricePoisha`, `sort`, `q`, `page`, `pageSize`; omit `outletId` when `"ALL"`).

---

## 3. Backend Environment Variables (`.env.example` for Backend Repo)

Never put any of these secret keys in the frontend `.env`:

```env
PORT=4000
NODE_ENV=development
DATABASE_URL="postgresql://user:pass@localhost:5432/alpona"
FRONTEND_ORIGIN="http://localhost:3000"

# Auth & JWT
JWT_SECRET="replace-with-strong-random-secret"
JWT_EXPIRES_IN="7d"
GOOGLE_OAUTH_CLIENT_ID=""

# SMS OTP Provider (Bangladesh e.g. SSL Wireless / BulkSMSBD / Greenweb)
SMS_PROVIDER="console"
SMS_API_KEY=""
SMS_SENDER_ID=""

# bKash Tokenized Checkout (Sandbox first)
BKASH_BASE_URL="https://tokenized.sandbox.bka.sh/v1.2.0-beta"
BKASH_APP_KEY=""
BKASH_APP_SECRET=""
BKASH_USERNAME=""
BKASH_PASSWORD=""
BKASH_CALLBACK_URL="https://api.yourdomain.com/api/v1/webhooks/bkash"

# SSLCommerz (Covers Cards + Nagad + Rocket, Sandbox first)
SSLCOMMERZ_IS_SANDBOX="true"
SSLCOMMERZ_STORE_ID=""
SSLCOMMERZ_STORE_PASSWORD=""
SSLCOMMERZ_IPN_URL="https://api.yourdomain.com/api/v1/webhooks/sslcommerz"

# Courier APIs (Pathao / Steadfast / RedX Sandbox)
PATHAO_BASE_URL=""
PATHAO_CLIENT_ID=""
PATHAO_CLIENT_SECRET=""
STEADFAST_API_KEY=""
STEADFAST_SECRET_KEY=""
REDX_API_TOKEN=""

# Object Storage (S3 / Cloudflare R2 / GCS for product & review images)
STORAGE_BUCKET=""
STORAGE_REGION=""
STORAGE_ACCESS_KEY=""
STORAGE_SECRET_KEY=""
PUBLIC_CDN_BASE_URL=""
```

---

## 4. Non-Negotiable Server-Side Security Rules

1. **Recompute all prices on the server:** Ignore client-sent prices, discounts, VAT, or delivery fees during `POST /cart/validate`, `POST /checkout`, and `POST /orders/staff`.
2. **Atomic stock reservation & deduction:** Wrap checkout, payment verification, cancellation, refund restock, and stock transfers inside DB transactions using `SELECT ... FOR UPDATE` on `inventory`.
3. **Idempotent payment webhooks:** Never mark an order `PAID` from a client redirect alone. Call bKash Execute/Query API or SSLCommerz Validation API (`val_id`) server-side, verify `amount_poisha` matches `order.grand_total_poisha`, and enforce unique `trx_id`.
4. **RBAC + Outlet Scoping:** Enforce `ROLE_PERMISSIONS`, `ROLE_LIMITS`, and `outlet_id IN (user.outletIds)` in every protected controller/service — not just in the UI.
5. **Never expose `cost_poisha`** in public catalog endpoints or customer responses.
6. **OTP hardening:** Hash OTP codes (`bcrypt`/SHA-256), expire after 5 minutes, limit retries to 5, and rate-limit per phone + IP.
7. **Image uploads:** Accept uploads via signed URLs or validated multipart (max size, MIME check, resize to WebP/AVIF) instead of storing base64 in PostgreSQL.

---

## 5. Recommended Backend Folder Structure (NestJS or Express + Prisma/Drizzle)

```text
alpona-backend/
  src/
    config/         # Env validation (Zod), CORS, logger
    db/             # Schema/migrations (from docs/data-model.md) + seed script
    common/         # Money (poisha) helpers, BD phone normalizer, RBAC guards, idempotency
    modules/
      auth/         # Email/password, Phone OTP, Google OAuth, JWT
      catalog/      # Categories, products (pg_trgm search), variants, images
      cart/         # Server-side price/coupon/VAT/delivery-zone validation
      checkout/     # Transactional order creation & 15m stock reservation job
      payments/     # bKash + SSLCommerz adapters, retry, verified webhooks
      orders/       # Tracking, pre-dispatch cancel, POS/social orders, refunds, invoices
      inventory/    # Ledger, adjustments, inter-outlet transfers
      couriers/     # Pathao / Steadfast / RedX adapters + settlement webhook
      customers/    # CRM, COD risk block, saved addresses, loyalty ledger
      marketing/    # Coupons, flash sales, newsletter
      reviews/      # Verified-buyer reviews, photo URLs, seller replies, moderation
      support/      # Contact messages, return requests
      reports/      # Scoped sales/margin/COD KPIs & CSV export
      audit/        # Immutable audit logs
```

---

## 6. Phased Backend Build Checklist

- **Phase 1 (Must):** DB schema + seed outlets/categories/zones/admin, Auth (Email + Phone OTP / Google), RBAC & outlet scoping guards.
- **Phase 2 (Must):** Public catalog API with `pg_trgm` fuzzy search, filters, pagination, and server-side `/cart/validate`.
- **Phase 3 (Must):** Transactional `/checkout` with reservation expiry cron, **bKash & SSLCommerz (Nagad + Cards) sandbox**, verified IPN webhooks, order tracking, customer cancel + restock, invoices.
- **Phase 4 (Must):** Admin CRUD for products/variants/stock/transfers/orders/refunds/staff/audit + Courier sandbox booking & COD reconciliation.
- **Phase 5 (Should):** Real reviews + photo upload + seller replies, customer return requests, saved addresses, coupons API, contact inquiries, live SQL sales reports.
- **Phase 6 (Later):** Price-per-unit product fields, partial bKash advance for risky COD orders, flash sale schedule API, newsletter table, loyalty points ledger.

# Alpona E-Commerce API (NestJS + PostgreSQL)

Backend for the Alpona hyper-local fashion commerce platform: multi-outlet catalog & inventory, cart/checkout, payments (bKash simulation + SSLCommerz hosted checkout), order lifecycle & public tracking, customer accounts with phone OTP and Google/Facebook OAuth, branch-scoped contact inbox, CMS/marketing/events, and a role-scoped back-office (RBAC, audit log, reports).

All routes are served under the global prefix `/api/v1` (default port **4000** in `.env.example`).

## Stack

- NestJS 11 + Express, TypeScript
- PostgreSQL via `pg` (raw SQL, no ORM), schema + seed in `src/db/`
- `class-validator` / `class-transformer` DTO validation (`whitelist`, `forbidNonWhitelisted`)
- JWT bearer auth (custom HMAC signer/verifier in `src/common/utils`) + `@RequirePermission` RBAC guard
- `helmet` security headers, CORS allow-list from `FRONTEND_ORIGIN`, in-memory per-IP rate limiter (`@RateLimit(max, windowMs)`)

## Quick Start

```bash
npm install
cp .env.example .env          # then edit DATABASE_URL / OAuth / payment secrets
npm run db:init               # create schema + seed canonical data
npx ts-node src/db/seed-bulk.ts   # optional: 10 categories, 55 products, 165+ variants, demo orders/reviews
npm run start:dev             # watch mode on http://localhost:4000
# or
npm run build && npm run start:prod
```

### Database scripts

| Command | Purpose |
|---|---|
| `npm run db:init` | Create tables/indexes (idempotent) and seed the canonical dataset |
| `npm run db:reset` | Truncate every application table, then re-run schema + seed |
| `npx ts-node src/db/seed-bulk.ts` | Add bulk catalog (10 categories, 55 products, variants, customers, orders, reviews, stock movements) on top of the canonical seed. Run this again after `npm run test:e2e`, which resets the database to the canonical seed. |

## Environment Variables

See `.env.example` for the full annotated list. Key variables:

| Variable | Description |
|---|---|
| `PORT` | HTTP port (default `4001` in code; `4000` in `.env.example`) |
| `NODE_ENV` | `development` / `production`; production enforces the runtime checks below |
| `DATABASE_URL` | PostgreSQL connection string (or discrete `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`/`PGSSL`) |
| `FRONTEND_ORIGIN` | Comma-separated allowed browser origins; first entry is the SPA base used in OAuth/payment redirects |
| `FRONTEND_URL` | Optional explicit SPA base for payment gateway redirects (defaults to `FRONTEND_ORIGIN`) |
| `BACKEND_URL` | Public base URL of this API, used for SSLCommerz callback URLs |
| `BACKEND_PUBLIC_URL` | Optional fallback base for OAuth callback URLs when explicit redirect URIs are unset |
| `JWT_SECRET`, `JWT_EXPIRES_IN_SECONDS` | Session token signing secret (≥32 random chars in production) and TTL |
| `OTP_EXPIRES_IN_SECONDS`, `OTP_MAX_ATTEMPTS` | Phone OTP lifetime and attempt cap |
| `RESERVATION_EXPIRES_IN_SECONDS`, `RESERVATION_SWEEP_INTERVAL_MS` | Unpaid online-order stock reservation TTL and sweep cadence |
| `VAT_RATE_BPS` | VAT rate in basis points (default `750` = 7.5%) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_ALLOW_UNVERIFIED_DEV` | Google Sign-In (leave ID empty to disable; never enable the dev bypass in production) |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_CALLBACK_URL`, `FACEBOOK_GRAPH_VERSION` | Facebook Login (OAuth authorization-code flow; leave empty to disable) |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_LIVE` | SSLCommerz hosted checkout (leave empty to disable the real gateway) |
| `PAYMENTS_SIMULATION_ENABLED` | Enables simulated outcomes in `POST /payments/verify` (must be `false` in production) |

Production startup (`validateRuntimeConfiguration`) fails fast when `JWT_SECRET`, `DATABASE_URL`, or `FRONTEND_ORIGIN` is missing, when `PAYMENTS_SIMULATION_ENABLED=true`, or when `SSLCOMMERZ_IS_LIVE=true` without store credentials.

## Social Login (OAuth 2.0)

Both providers use a server-side authorization-code flow. The SPA never sees client secrets; the backend exchanges the provider code, links or creates a **customer** account, blocks staff accounts, and redirects to the SPA with a short-lived one-time exchange code.

### Google

1. Create an OAuth 2.0 Web Client in Google Cloud Console.
2. Add Authorized redirect URI `http://localhost:4000/api/v1/auth/google/callback` (or your `GOOGLE_REDIRECT_URI`).
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.

### Facebook

1. Create a Facebook app (Facebook Login product).
2. Add Valid OAuth Redirect URI `http://localhost:4000/api/v1/auth/facebook/callback` (must exactly match `FACEBOOK_CALLBACK_URL`; the legacy un-prefixed `/auth/facebook/callback` path is also forwarded for compatibility).
3. Request the `email` permission so accounts can be matched by email.
4. Set `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_GRAPH_VERSION` (default `v23.0`).

Flow endpoints:

| Method | Route | Description |
|---|---|---|
| `GET` | `/api/v1/auth/google/start` | Redirects to Google consent (302) |
| `GET` | `/api/v1/auth/google/callback` | Handles provider callback, redirects to SPA with `google_code` or `google_error` |
| `POST` | `/api/v1/auth/google/exchange` | Exchanges the one-time code for `{ accessToken, user }` |
| `GET` | `/api/v1/auth/facebook/start` | Redirects to Facebook consent (302) |
| `GET` | `/api/v1/auth/facebook/callback` | Handles provider callback, redirects to SPA with `facebook_code` or `facebook_error` |
| `POST` | `/api/v1/auth/facebook/exchange` | Exchanges the one-time code for `{ accessToken, user }` |

`GET /api/v1/auth/google/start` / `facebook/start` return `503` when the provider is not configured. The frontend cleans the OAuth query params and any Facebook `#_=_` hash after handling the result and shows a success toast or an inline error.

### Phone OTP

`POST /auth/otp/send { phone }` normalizes the BD number and stores a hashed 6-digit code (`otp_records`). Outside production the response includes `devOtp` for local testing (the SPA displays it with a preview notice); production returns only `{ phone, expiresInSeconds }`. `POST /auth/otp/verify { phone, code }` creates/links a customer user and returns `{ accessToken, user }`.

## Payments

| Method | Route | Auth | Description |
|---|---|---|---|
| `POST` | `/checkout` | Public (optional bearer) | Idempotent (`Idempotency-Key`) order + stock reservation + payment attempt |
| `POST` | `/payments/initiate` | Public | Starts payment for an order (bKash simulated, SSLCommerz hosted redirect if configured) |
| `POST` | `/payments/verify` | Public | Verifies/completes the attempt. Simulated success/failure outcomes only when `PAYMENTS_SIMULATION_ENABLED=true` (never in production) |
| `POST` | `/payments/retry` | Public | Retries a failed attempt with the same or another method |
| `GET` | `/orders/payment-result?token=...` | Public, `@RateLimit(30, 60s)` | Exchanges the signed, 10-minute `resultToken` (HMAC-SHA256, includes order id + expiry) for the paid order summary only when `payment_status = 'PAID'`; invalid/expired token or unpaid order → 404 |
| `POST`/`GET` | `/payments/sslcommerz/success\|fail\|cancel` | Public | SSLCommerz redirect targets; verify via `val_id` then redirect to the SPA with `payment=success&resultToken=...` or `payment=fail\|cancel` |
| `POST` | `/webhooks/sslcommerz` | Public (signature/validation checked by service) | Gateway IPN |
| `POST` | `/webhooks/bkash` | Public | Reserved webhook stub (returns `{ received: true }`); bKash in this build completes through `/payments/verify` |
| `POST` | `/webhooks/courier/:partner` | Public | Courier status push |

The SPA reads `/orders/payment-result` through the order repository (not a raw fetch) so the payload is mapped by `mapBackendOrder` and the URL is cleaned on success. On failure/cancel/pending the SPA renders a dedicated status page; unpaid online orders remain `PENDING_PAYMENT` with stock reserved until the reservation sweep releases them.

## Public Order Tracking

| Method | Route | Limits | Description |
|---|---|---|---|
| `GET` | `/orders/track?orderNumber=...&phone=...` | `@RateLimit(20, 60s)` | Returns status timeline for an order only when both order number and phone match. Input is validated by `TrackOrderQueryDto`; `+880`/`880` phone formats are normalized server-side. Wrong phone → 404 (no enumeration). |
| `POST` | `/orders/track/cancel` | `@RateLimit(10, 60s)` | Self-cancel before dispatch (`PENDING`/`CONFIRMED`/`PACKED`); body validated by `CancelTrackedOrderDto` (`orderNumber`, `phone`, optional `reason` ≤ 300 chars) |

## Other Modules

- `catalog` – products, variants, categories, outlets, delivery zones
- `cart` – cart validation (stock, coupon, delivery fee)
- `orders` – checkout, order list/detail, staff quick order, status transitions, courier dispatch, COD collection/reconciliation, refunds, invoices, shipments, public tracking
- `payments` – initiate/verify/retry, reconciliation, gateways, webhooks
- `auth` – register/login/me/logout, OTP, Google, Facebook
- `customers` – profile, addresses, admin customer list, block/unblock
- `inventory` – stock adjustments, transfer state machine, ledger
- `marketing` – coupons, campaigns
- `cms` – banners, pages, FAQ, settings
- `events` – analytics event ingest
- `wishlist` – customer wishlist
- `contact` – public contact/support submission + branch-scoped back-office inbox (list, detail, status, assign, notes)
- `admin` – staff users, outlets, audit log, reports, settings

## Security & Hardening

- Global `ValidationPipe` with whitelist + `forbidNonWhitelisted` (unknown body properties are rejected).
- Public sensitive endpoints are rate limited per IP: auth (`register` 5/min, `login` 10/min, OTP 10–20/min), `orders/track` 20/min, `orders/track/cancel` 10/min, `orders/payment-result` 30/min, contact submissions. Default limit is 120 req/min per `ip:method:path`.
- Internal cost fields (`costPoisha`) are stripped from public catalog responses (staff-only).
- `helmet` headers on every response; CORS restricted to `FRONTEND_ORIGIN`.
- Payment result tokens are short-lived and single-purpose (paid order only); SQL is parameterized throughout.

## Tests

```bash
npm test                                 # unit tests (Jest)
npm run test:e2e -- --runInBand          # API e2e suite (resets DB to canonical seed)
```

The e2e suite starts the Nest app with the same global prefix + `ValidationPipe`, resets the database to the canonical seed in `beforeAll`, and covers catalog/RBAC, idempotent checkout, OTP/Google/Facebook OAuth (mocked provider HTTP), contact inbox scoping, payment workflows (bKash simulate, SSLCommerz mocked), payment-result token exchange/404 cases, and public tracking validation/rate limiting. Re-run `npx ts-node src/db/seed-bulk.ts` afterward to restore the large demo catalog.

## Seeded Accounts & Credentials

| Role | Email | Password | Outlet scope |
|---|---|---|---|
| Admin | `admin@alpona.com` | `Admin@1234` | All outlets |
| Manager | `manager@alpona.com` | `Manager@1234` | Dhaka outlets |
| Sales | `sales@alpona.com` | `Sales@1234` | Dhanmondi outlet |
| Customer | `rahim@example.com` | `Customer@1234` | Own orders/profile |

After `seed-bulk.ts`, 55 demo customer profiles, 55 orders (`ALP-2026-1001`…), and 55 reviews exist for back-office browsing; those generated customers are CRM profiles without login users, so use the canonical accounts above to sign in.

## Docs

- `docs/api-contract.yaml` — OpenAPI contract matching the frontend HTTP repositories
- `docs/architecture.md`, `docs/backend-handoff.md`, `docs/data-model.md`, `docs/payment-flow.md`, `docs/rbac-matrix.md`, `docs/research.md`
- Frontend app: `../e-commerce-update/README.md`

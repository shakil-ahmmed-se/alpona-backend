# Alpona E-Commerce API (NestJS + PostgreSQL)

Backend for the Alpona hyper-local fashion commerce platform: multi-outlet catalog & inventory, cart/checkout, payments (bKash simulation + SSLCommerz hosted checkout), order lifecycle & public tracking, customer accounts with phone OTP and Google/Facebook OAuth, branch-scoped contact inbox, CMS/marketing/events, email notifications, customer reviews & seller replies, return/exchange requests, newsletter subscribers, a loyalty points ledger, and a role-scoped back-office (RBAC, audit log, reports).

The database schema in `src/db/schema.sql` is idempotent and re-applied on every boot (`DatabaseService.onModuleInit`), so additive `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migrations for new features apply automatically on restart.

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
| `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION` | Meta app credentials for Social Inbox replies and webhook signature verification (`META_APP_SECRET` is required to accept signed webhooks in production) |
| `META_WEBHOOK_VERIFY_TOKEN` | Random token verified on `GET /webhooks/meta` when subscribing the webhook in the Meta dashboard |
| `META_PAGE_ID`, `META_PAGE_ACCESS_TOKEN`, `META_PAGE_NAME` | Facebook Page used for Page comment replies and Messenger sends |
| `META_IG_BUSINESS_ACCOUNT_ID`, `META_IG_ACCESS_TOKEN`, `META_IG_USERNAME` | Instagram Professional account (token falls back to the Page token) |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_DISPLAY_NAME` | Optional WhatsApp Cloud API settings |
| `MAIL_PROVIDER`, `RESEND_API_KEY`, `MAIL_FROM`, `MAIL_LOG_ONLY`, `STORE_NAME` | Email notifications (email only; no SMS). Modes: `disabled` (default, sends are no-ops), `log` (`MAIL_PROVIDER=log` or `MAIL_LOG_ONLY=true`, formats and logs without sending), `resend` (`MAIL_PROVIDER=resend` or `RESEND_API_KEY` + `MAIL_FROM`, sends via Resend HTTPS API). Read at call time; secrets never stored or returned |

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

## Social Inbox (Meta / Facebook / Instagram / WhatsApp)

Module: `src/modules/social-inbox/` (`SocialInboxController`, `MetaWebhookController`, `SocialInboxService`, `MetaGraphService`, `meta-webhook.normalize.ts`, `meta-signature.ts`, `social-inbox.config.ts`).

| Method | Route | Auth / RBAC | Description |
|---|---|---|---|
| `GET` | `/api/v1/webhooks/meta` | Public | Meta webhook verification (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge`); returns `503` until `META_WEBHOOK_VERIFY_TOKEN` is set |
| `POST` | `/api/v1/webhooks/meta` | Public, `X-Hub-Signature-256` HMAC-SHA256 verified against `META_APP_SECRET` (required in production), `@RateLimit(600, 60s)` | Ingests Facebook Page comments, Messenger messages, Instagram comments/DMs and WhatsApp messages into `social_conversations` + `social_messages`; deduplicated via `social_events` (`external_id`) |
| `GET` | `/api/v1/social-inbox/status` | `contact:read` | Integration status: per-channel `configured`, `accountName`, `missing` env keys, `webhookMissing` (never secrets) |
| `GET` | `/api/v1/social-inbox/accounts` | `contact:read` | Non-secret connected account metadata synced from env (`social_accounts`) |
| `POST` | `/api/v1/social-inbox/accounts/sync` | `social:manage` (admin) | Re-syncs env-configured accounts and marks removed ones `DISCONNECTED` |
| `GET` | `/api/v1/social-inbox?channel=&status=&assignedTo=&query=&awaitingReply=true` | `contact:read` | Conversation queue with `awaitingReply` per item and `summary` counts (`total/new/inProgress/resolved/unassigned/awaitingReply`); `awaitingReply=true` filters to non-resolved conversations whose latest customer activity is newer than the last staff reply |
| `POST` | `/api/v1/social-inbox` | `contact:update` | Creates a manual conversation + first inbound message |
| `GET` | `/api/v1/social-inbox/templates` | `contact:read` | Canned reply templates, sorted by title (seeded with Delivery timeline, Payment and COD, Size guidance) |
| `POST` | `/api/v1/social-inbox/templates` | `contact:update` | Creates a template (`title` 1–80 chars, `body` 1–2000 chars) |
| `PATCH` | `/api/v1/social-inbox/templates/:id` | `contact:update` | Updates a template's `title` and/or `body` |
| `DELETE` | `/api/v1/social-inbox/templates/:id` | `contact:update` | Deletes a template |
| `GET` | `/api/v1/social-inbox/:id` | `contact:read` | `{ conversation, messages, notes }` |
| `PATCH` | `/api/v1/social-inbox/:id` | status: `contact:update`; `assignedTo`: `contact:assign` (manager/admin, same-outlet staff only) | Update status (`NEW`/`IN_PROGRESS`/`RESOLVED`) and/or assignment |
| `POST` | `/api/v1/social-inbox/:id/notes` | `contact:update` | Internal note (`social_conversation_notes`) |
| `POST` | `/api/v1/social-inbox/:id/reply` | `contact:update` | Manual conversations record the reply as `LOGGED`; webhook conversations send via Graph API (`/comments`, `/replies`, `/messages`) and store `SENT`/`FAILED` with `providerMessageId` or error. Pass `deliveryMode: "LOG_ONLY"` to record a copy-ready reply manually as `LOGGED` (e.g. before Meta is configured). Returns `503` with the missing env keys when a send is attempted on an unconfigured channel, `502` when Meta rejects the send |
| `POST` | `/api/v1/social-inbox/:id/messages/:messageId/retry` | `contact:update` | Retries an outbound `FAILED` message in the conversation through the Graph API; on success updates the same `social_messages` row to `SENT` with the new `providerMessageId`, clears the error and marks the conversation replied. Returns `502` with `{ message, failedMessageId }` when Meta rejects it, `503` with missing env keys when the channel is unconfigured |
| `GET` | `/api/v1/social-inbox/products?query=&locale=&limit=` | `contact:read` | Social-selling product lookup: variants, per-outlet available stock, price, product URL, and an EN/BN suggested reply |

Realtime: mutations and new inbound webhook messages emit `social:updated` on the existing SSE stream (`/api/v1/events/stream`).

### Enabling Meta credentials later

1. Copy the Social Inbox keys from `.env.example` into `.env` and restart the API. No code changes are required.
2. In the Meta App dashboard add the webhook callback `https://<backend>/api/v1/webhooks/meta` with `META_WEBHOOK_VERIFY_TOKEN`, subscribe to Page `feed`, `messages`, Instagram `comments`/`messages`, and WhatsApp `messages`.
3. Open **Back Office → Social inbox** as admin; the connection banner turns from "Not connected" to the connected Page/Instagram/WhatsApp account names. `GET /social-inbox/status` lists any missing keys per channel.

Until then the inbox works in manual mode: staff can log enquiries, reply with copy-ready text, look up live product availability, and create a staff-reviewed social order from the conversation. `social_accounts` never stores access tokens; `social:manage` is admin-only.

## Customer Engagement: Reviews, Returns, Newsletter, Loyalty & Email

Module: `src/modules/marketing/` (reviews, returns, newsletter routes on the root controller + `returns/return-transition.util.ts`), `src/modules/customers/` (`GET /loyalty/me`), and `src/modules/notifications/` (`MailService`, `NotificationsService`, `LoyaltyService`, `loyalty.util.ts`, `mail.templates.ts`, `mail.config.ts`).

### Reviews

| Method | Route | Auth / RBAC | Description |
|---|---|---|---|
| `GET` | `/api/v1/reviews?productId=...` | Public | Approved reviews only (`isApproved = true`), optionally filtered by `productId` |
| `GET` | `/api/v1/reviews/admin?status=pending\|approved\|all&productId=...` | `reviews:moderate` (Manager/Admin) | All reviews with `productName`/`productNameBn` joined from the catalog |
| `POST` | `/api/v1/reviews` | Signed-in customer | Body: `productId`, `rating` (int 1–5), `comment` (2–2000 chars), optional `customerName` (≤80), optional `photoUrls` (≤6 strings, each ≤100,000 chars, e.g. compressed JPEG data URLs). One review per `(product_id, customer_id)` → `409` on duplicate; `verifiedPurchase` derived from the customer's paid/delivered orders; published immediately (`isApproved = true`) |
| `PATCH` | `/api/v1/reviews/:id/approval` | `reviews:moderate` | Body `{ isApproved }` — hide/show a review on the storefront |
| `POST` | `/api/v1/reviews/:id/reply` | `reviews:moderate` | Body `{ reply }` (non-empty, ≤1000 chars) — official seller reply shown under the review |
| `DELETE` | `/api/v1/reviews/:id` | `reviews:moderate` | Deletes a review |

### Returns & Exchanges

| Method | Route | Auth / RBAC | Description |
|---|---|---|---|
| `POST` | `/api/v1/returns` | Signed-in customer | Body: `orderId`, `reason` (3–1000 chars), optional `requestType` (`RETURN` default or `EXCHANGE`). Order must belong to the caller and be `DELIVERED`; an active request for the same order → `409` |
| `GET` | `/api/v1/returns` | Signed-in user | Customers see their own requests; staff see requests for orders in their outlet scope (admin sees all). Rows include `orderNumber` and `customerName` |
| `PATCH` | `/api/v1/returns/:id/status` | `order:update:status` (+ outlet access check) | Body `{ status, adminNotes? }`. Transitions are validated by `isReturnTransitionAllowed` (see statuses below); updates `adminNotes` when provided, writes a `RETURN_STATUS_UPDATE` audit log, and emails the customer the new status |

Statuses: `REQUESTED → UNDER_REVIEW → APPROVED → PICKUP_SCHEDULED → RECEIVED → REFUND_PENDING → REFUNDED`, or for exchanges `APPROVED → EXCHANGE_PENDING → EXCHANGED`; `REJECTED` and `CANCELLED` are terminal. `RETURN` requests cannot move to exchange-only states and vice versa.

### Newsletter

| Method | Route | Auth / RBAC | Description |
|---|---|---|---|
| `POST` | `/api/v1/newsletter` | Public (`@RateLimit`) | Body `{ email }` (valid email, ≤254 chars), normalized lowercase. Response `{ id, email, createdAt, alreadySubscribed }`; `alreadySubscribed:false` on fresh insert (sends a welcome email when mail is configured), `true` for an existing/raced email |
| `GET` | `/api/v1/newsletter/admin` | `coupons:write` (Manager/Admin) | Lists subscribers |
| `DELETE` | `/api/v1/newsletter/admin/:id` | `coupons:write` | Removes a subscriber |

### Loyalty

- `LoyaltyService.awardForPaidOrder` credits points on paid orders (payment verify, COD collection/reconciliation) idempotently per order via `ON CONFLICT (order_id, reason) WHERE order_id IS NOT NULL DO NOTHING` and a unique partial index on `loyalty_ledger(order_id, reason)`.
- Points earned = `floor(grandTotalPoisha / 10000)` (1 point per ৳100). A full refund writes a negative `ORDER_REFUNDED` ledger entry once.
- `GET /api/v1/loyalty/me` (signed-in customer) returns `{ points, entries: [{ id, customerId, points, reason, orderId?, createdAt }] }`, scoped via `customers.user_id`; reasons are `ORDER_PAID` / `ORDER_REFUNDED`.

### Email notifications

- Dependency-free, env-driven `MailService`: `resend` mode posts to Resend's HTTPS API via `fetch`; `log` mode formats and logs; `disabled` (default) is a no-op. Sends never throw and never block checkout/payment/return flows.
- Automated emails: account welcome, order confirmation, payment received, order status changed, return status changed, newsletter welcome.
- `GET /api/v1/notifications/email/status` (Admin, `settings:payments:manage`) returns `{ enabled, mode, provider, from }` (never secrets). `POST /api/v1/notifications/email/test` (Admin) sends a test email to `{ to }`.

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
- `customers` – profile, addresses, admin customer list, block/unblock, `GET /loyalty/me` points balance + ledger
- `inventory` – stock adjustments, transfer state machine, ledger
- `marketing` – coupons, campaigns, customer reviews (create/moderation/reply), returns & exchanges workflow, newsletter subscribers
- `notifications` – env-driven email (Resend/log/disabled), transactional email templates, loyalty ledger accrual and reversal
- `cms` – banners, pages, FAQ, settings
- `events` – analytics event ingest
- `wishlist` – customer wishlist
- `contact` — public contact/support submission + branch-scoped back-office inbox (list, detail, status, assign, notes)
- `social-inbox` — Meta webhook ingestion, unified social conversation queue, notes, assignment, Graph API replies, product lookup + suggested replies
- `admin` — staff users, outlets, audit log, reports, settings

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

Unit tests (`npm test`, 11 suites / 57 tests) cover the new helpers as well as existing logic: mail configuration/modes and mocked-fetch Resend delivery (`mail.config.spec.ts`), loyalty points math and idempotent/award/reversal behavior (`loyalty.util.spec.ts`), and the return/exchange transition map (`return-transition.util.spec.ts`).

The e2e suite starts the Nest app with the same global prefix + `ValidationPipe`, resets the database to the canonical seed in `beforeAll`, and covers catalog/RBAC, idempotent checkout, OTP/Google/Facebook OAuth (mocked provider HTTP), contact inbox scoping, payment workflows (bKash simulate, SSLCommerz mocked), payment-result token exchange/404 cases, public tracking validation/rate limiting, and Social Inbox (webhook challenge/signature, idempotent Meta ingestion, mocked Graph API replies, manual conversations, product lookup, RBAC). Re-run `npx ts-node src/db/seed-bulk.ts` afterward to restore the large demo catalog. Note: `npm run test:e2e` resets the DB to the canonical seed and wipes Social Inbox conversations/campaign data (and is not part of the routine new-feature verification).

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

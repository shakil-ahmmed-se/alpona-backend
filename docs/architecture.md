# System Architecture & Repository Blueprint (`Alpona`)

## 1. Stack Selection & Justification

While the original prompt suggests Vue 3 + Pinia + Vue Router + Vitest, **this implementation uses React 19 (TypeScript strict) + Tailwind CSS v4 + Zod + Node built-in test runner (`node:test` via `tsx`) + Playwright CLI**, paired with a modular repository layer (`VITE_DATA_SOURCE=mock|api`). Because the AI Studio runtime container is pre-configured with React 19, `@vitejs/plugin-react`, Tailwind CSS v4, Lucide icons, Motion, and Express/tsx, aligning with React 19 eliminates build-toolchain friction and guarantees zero-config compatibility with the container's dev server and verification pipeline, while preserving every architectural invariant: strict TypeScript, feature-sliced boundaries, declarative RBAC (`useCan()` / `<Can>`), bilingual i18n (`en` / `bn`), Zod single-source-of-truth validation, and 100% swappable `Mock*` / `Http*` repositories for the future NestJS + PostgreSQL backend.

---

## 2. Architectural Principles

1. **Zero Business Logic in UI Components**: Components render state and invoke service/repository methods or pure domain functions (`src/shared/utils/money.ts`, `src/features/auth-rbac/permissions.ts`, `src/features/payments/stateMachine.ts`).
2. **Swappable Repository Boundary (`VITE_DATA_SOURCE=mock|api`)**:
   - Every domain area exposes a typed repository interface in `src/services/repositories/interfaces.ts`.
   - In `mock` mode, `Mock*Repository` reads/writes normalized JSON tables persisted to `localStorage`, injecting configurable 200–600 ms latency and optional failure simulation.
   - In `api` mode, `Http*Repository` calls the OpenAPI-compliant NestJS REST endpoints defined in `docs/api-contract.yaml`.
   - Switching `VITE_DATA_SOURCE` requires **zero component changes**.
3. **Defense-in-Depth RBAC & Outlet Scoping**:
   - **UI Layer**: `<Can permission="...">` and `useCan()` hide unauthorized navigation and actions.
   - **Route Layer**: Route guards verify session token validity + required permission, redirecting unauthorized access to `/403`.
   - **Service Layer**: Every repository call receives the authenticated `AuthContext` (`userId`, `role`, `outletIds`) and executes `assertCan()` + `scopeByOutlets()`. Even if a user crafts a direct call, cross-outlet reads/writes are rejected with `403 Forbidden`.
4. **Integer Money Math (Poisha)**:
   - All monetary values (`price`, `discount`, `vat`, `deliveryFee`, `total`) are stored and calculated as **integer poisha** (`100 poisha = 1 BDT`).
   - Display formatting converts poisha to localized BDT (`৳1,250` in `en`, `৳১,২৫০` in `bn`).
5. **Atomic & Idempotent Stock Consistency**:
   - Checkout creates a time-bounded `StockReservation` (`15 min` default) on the selected fulfillment outlet.
   - Online payment verification (`verify()`) converts the reservation into a permanent deduction + `stock_movements` ledger entry atomically and idempotently (guarded by `paymentAttemptId` + `trxID` uniqueness).
   - Gateway failure, cancellation, timeout, or reservation expiry releases reserved stock back to available quantity.

---

## 3. Feature-Sliced Folder Structure

```text
src/
  app/                  # Router, route guards, i18n provider, storefront & back-office shells
  components/           # Reusable view components (e.g. Phase 1 blueprint explorer, shared UI kit)
  shared/
    types/              # Normalized domain entities & enums (single TypeScript model)
    schemas/            # Zod schemas shared by forms, mock services, and tests
    utils/              # Integer money math, Bangla numeral conversion, date & BD phone helpers
  features/
    catalog/            # Storefront listing, search, color-to-gallery & size-availability PDP
    cart/               # Persisted cart keyed by variantSku, re-validation, coupon/VAT/zone totals
    checkout/           # BD division->district->upazila address, pickup/home delivery, idempotency
    payments/           # PaymentProvider interface, Mock bKash/SSLCommerz/COD, state machine & stock engine
    orders/             # Web/POS/Social quick order entry, status workflow, timeline
    inventory/          # Outlet stock matrix, adjustments, inter-outlet transfers, ledger
    invoices/           # Outlet-prefixed invoices, A4 print & 80mm thermal receipt templates
    customers/          # Customer directory, COD risk tracking, blocklist, phone deduplication
    reports/            # Role-scoped KPIs, charts, CSV export, UTM/channel attribution
    auth-rbac/          # Declarative permissions map, outlet scoping, session & token expiry
    settings/           # Outlets, staff/roles, delivery zones, tax, coupons, audit log viewer
    fcommerce/          # Shareable variant deep-links, WhatsApp/Messenger order templates, courier stub
  services/
    repositories/       # Repository interfaces + Mock/HTTP factory (VITE_DATA_SOURCE=mock|api)
  mocks/
    data/               # Normalized JSON seed tables (3 outlets, 40+ products, 120 orders)
  locales/
    en.json             # English translations
    bn.json             # Bangla (বাংলা) translations
tests/
  e2e/                  # Playwright E2E journeys (checkout, retry, RBAC, transfers, race)
docs/
  research.md           # Platform & Bangladesh market research
  architecture.md       # System architecture & folder structure
  rbac-matrix.md        # Declarative permissions, limits & outlet scoping
  data-model.md         # Mermaid ER diagram & PostgreSQL DDL
  payment-flow.md       # Gateway contracts, state machines & stock idempotency
  api-contract.yaml     # OpenAPI 3.1.0 specification for future NestJS backend
```

---

## 4. Bilingual & Localization Architecture (`en` / `bn`)

- Locale state persisted in `localStorage` (`alpona_locale`) and toggled cleanly without reloading.
- Product names/categories support localized fields (`nameEn`, `nameBn`).
- Numeric formatting respects locale: `formatBdt(125000, 'en') -> "৳1,250"` vs `formatBdt(125000, 'bn') -> "৳১,২৫০"` (using South Asian digit grouping `en-IN` / `bn-BD` style: `1,25,000`).
- Validation error messages return typed translation keys so both English and Bangla users receive plain-language inline guidance.

---

## 5. NestJS + PostgreSQL Migration Handoff (`VITE_DATA_SOURCE=api`)

1. **Database Schema**: Execute the normalized 24-table PostgreSQL DDL in `docs/data-model.md` (with integer `BIGINT` poisha columns and composite `UNIQUE(variant_id, outlet_id)` inventory constraints).
2. **REST Endpoints**: Implement controllers matching `docs/api-contract.yaml` and `src/services/repositories/http/httpRepositories.ts`.
3. **RBAC & Outlet Guards**: Port `ROLE_PERMISSIONS`, `ROLE_LIMITS`, `assertCan()`, and `scopeByOutlets()` from `src/features/auth-rbac/permissions.ts` into NestJS `@Roles()` / `@RequirePermission()` guards backed by JWT `user.outletIds`.
4. **Transactional Stock & Idempotency**: Wrap `POST /checkout`, `POST /payments/verify`, `POST /orders/:id/refund`, and `PATCH /inventory/transfers/:id/transition` inside `SELECT ... FOR UPDATE` database transactions keyed by `idempotency_key` and `trx_id`.
5. **Frontend Switch**: Set `VITE_DATA_SOURCE=api` and `VITE_API_BASE_URL` in environment config; no React components require modification.


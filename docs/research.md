# Industry & Regional Commerce Research (`Alpona`)

> **Scope**: Comparative analysis of global omnichannel retail platforms and Bangladesh-specific F-commerce, payment gateway, and courier ecosystems to inform the architecture of **Alpona**, a hyper-local fashion commerce and multi-outlet retail platform.

---

## 1. Platform & Regional Benchmark Analysis

### 1.1 Global Retail & Omnichannel Platforms
1. **Shopify + Shopify POS Pro**
   - **Variant Modeling**: Option-matrix (`Color × Size`, up to 3 option axes), SKU-level barcode, and per-location inventory quantities (`available`, `committed`, `incoming`, `on_hand`).
   - **Staff Permissions & Branch Scoping**: POS Pro enforces location-scoped PIN access and separates **"Manage orders at all locations"** (denied for floor cashiers) from **"Manage transfers"** and **"Inventory"** permissions so staff cannot accidentally fulfill or deduct stock from another store ([Shopify Help Center: POS Staff Permissions](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/staff-management/pos-staff-permissions)).
   - **Transfers**: Origin staff pick/pack outgoing stock while destination staff verify/receive incoming shipments, updating branch quantities atomically ([Shopify Inventory Transfers](https://help.shopify.com/en/manual/products/inventory/getting-started-with-inventory/inventory-transfers)).
2. **Adobe Commerce (Magento)**
   - **Roles & Scopes (GWS)**: Uses a strict **Global → Website → Store → Store View** scope hierarchy. Backend roles (`System > Permissions > User Roles`) bind resource trees (`Magento_Sales::actions_edit`, etc.) to specific store scopes so regional managers see only their branch orders and catalogs ([Adobe Commerce Admin Roles](https://experienceleague.adobe.com/en/docs/commerce-admin/systems/user-accounts/permissions-user-roles)).
3. **WooCommerce & BigCommerce**
   - **BigCommerce**: Native **Multi-Location Inventory (MLI)** and **Buy Online, Pick Up In Store (BOPIS)** workflows calculate tax and fulfillment routing per physical pickup location ([BigCommerce Multi-Location Inventory](https://support.bigcommerce.com/s/article/Multi-Location-Inventory)).
   - **WooCommerce**: Relies on extensions (e.g., *Multi Location Product & Inventory Management*) to map stock warehouses to physical outlets, which introduces plugin-sync fragility compared to a unified inventory ledger.
4. **Square Retail & Lightspeed X-Series**
   - **Matrix & Ledger**: Lightspeed excels at apparel matrix inventory (`Style → Color × Size`) and immutable stock movement ledgers (`sale`, `restock`, `transfer`, `damage`, `audit_count`), ensuring every stock delta has a reason and actor ([Lightspeed Retail Inventory](https://www.lightspeedhq.com/pos/retail/inventory-management/)).
5. **Zara / Uniqlo Omnichannel Patterns**
   - **Color-Driven PDP & Store Stock Visibility**: Selecting a color swatch immediately switches the product gallery and re-computes available sizes; out-of-stock sizes remain visible with a muted strikethrough (never hidden, preserving layout memory). Click-and-collect checks per-outlet stock before permitting pickup checkout.

### 1.2 Bangladesh Regional Ecosystem (F-Commerce, Gateways, Couriers)
1. **Daraz Seller Center**
   - Separates catalog SKU (`SellerSKU`) from fulfillment statuses (`Pending → Ready to Ship → Shipped → Delivered / Returned / Failed Delivery`), enforcing strict cancellation windows prior to courier handover and tracking seller cancellation rates.
2. **bKash Tokenized Checkout (`v1.2.0-beta`)**
   - **Flow**: `POST /tokenized/checkout/token/grant` (returns 1-hour `id_token` to cache) → `POST /tokenized/checkout/create` (`mode: "0011"`, `intent: "sale"`, returns `paymentID` + `bkashURL`) → customer enters wallet, OTP, and PIN → redirect to `callbackURL?paymentID=...&status=success|failure|cancel` → server **must** call `POST /tokenized/checkout/execute` to capture funds and obtain `trxID` → on timeout, fall back to `POST /tokenized/checkout/payment/query` before changing order state ([bKash Developer Docs](https://developer.bka.sh/docs/tokenized-checkout-overview)).
   - **Key Rule**: Never mark an order paid solely on the browser callback URL; always verify via `execute` or `query` and enforce uniqueness on `trxID` for idempotency.
3. **SSLCommerz (`v4` Session + IPN + Order Validation API)**
   - **Flow**: Server calls `POST /gwprocess/v4/api.php` with `store_id`, `store_passwd`, `tran_id`, `total_amount`, `currency: "BDT"`, callback URLs, and `ipn_url` → receives `GatewayPageURL` → customer completes Card / MFS / Net Banking → SSLCommerz posts background server-to-server **IPN** and redirects browser → server calls `GET /validator/api/validationserverAPI.php?val_id=...` and verifies `status === 'VALID' | 'VALIDATED'`, matching `tran_id`, and matching `amount` before committing payment ([SSLCommerz Integration Docs](https://developer.sslcommerz.com/doc/v4/)).
4. **Bangladesh Courier APIs (Pathao, Steadfast, REDX)**
   - **Pathao Hermes API** (`/aladdin/api/v1/orders`): OAuth2 bearer auth, city/zone/area hierarchy, pickup store IDs, parcel price calculation, and webhook status callbacks ([Pathao Merchant API](https://merchant.pathao.com/)).
   - **Steadfast Courier (Packzy)** (`/api/v1/create_order`, `/status_by_cid/{id}`): `Api-Key` + `Secret-Key` headers, supports single/bulk parcel booking, COD amount tracking, and **customer COD fraud/success ratio check** by phone number ([Steadfast API](https://steadfast.com.bd/)).
   - **REDX OpenAPI** (`/v1.0.0-beta`): Bearer token auth (`API-ACCESS-TOKEN`), `/areas`, `/pickup-stores`, parcel booking with weight in grams and COD collection amount ([REDX OpenAPI](https://redx.com.bd/)).

---

## 2. Feature × Platform Comparison Matrix

| Capability | Shopify POS Pro | Adobe Commerce | BigCommerce | Square / Lightspeed | Daraz Seller | **Alpona Target (v1)** |
|---|---|---|---|---|---|---|
| Color × Size Variant Matrix | Yes (3 axes) | Configurable products | Yes | Yes (Apparel Matrix) | Yes | **Yes (Color × Size + per-color gallery)** |
| Multi-Outlet Stock & Transfers | Native (POS Pro) | Multi-Source Inventory (MSI) | Native MLI | Native | Single/FBD | **Yes (Reserve + Transfer workflow + Ledger)** |
| Declarative RBAC + Outlet Scope | Role + Location PIN | GWS Scope + ACL | User roles | Location roles | Sub-accounts | **Yes (`resource:action` + `outletIds[]`)** |
| Social / Chat Order Capture | Draft Orders | Admin Orders | Draft Orders | Invoice links | N/A | **Yes (Messenger/WhatsApp quick entry + UTM)** |
| bKash & SSLCommerz Native Flow | 3rd-party plugins | Custom modules | Custom app | N/A in BD | Built-in | **Yes (`PaymentProvider` w/ verify + idempotency)** |
| BD Courier & COD Risk Scoring | App store plugins | Custom integration | Custom | N/A | Built-in DEX | **Yes (Pathao/Steadfast/REDX stub + COD risk block)** |
| Bilingual BDT / বাংলা UI | Theme i18n | Store Views | Custom | English-first | En + Bn | **Yes (EN + BN + Bangla numerals `৳১,২৫০`)** |

---

## 3. Recommended RBAC Matrix Summary

| Role | Scope | Core Capabilities | Hard Restrictions |
|---|---|---|---|
| **Customer** | Own records (`customerId`) | Browse, wishlist, cart, checkout, bKash/SSLCommerz/COD pay, track order, cancel before `shipped` | Cannot access back-office, other customers' orders, or internal stock counts |
| **Sales** | Single assigned outlet (`outletIds.length === 1`) | Create POS & social orders (`facebook`, `whatsapp`, `instagram`, `phone`), collect COD, print A4/thermal invoices, view own sales & outlet stock | Discount capped at **10%**; cannot adjust stock manually, cannot approve transfers, cannot issue refunds |
| **Manager** | 1+ assigned outlets (`outletIds[]`) | Everything Sales can + adjust stock (with reason), request/approve/receive outlet transfers, override discounts up to **25%**, issue refunds up to **৳10,000**, view outlet KPIs & staff performance | Cannot edit global catalog prices, create outlets/users, view other outlets, or change payment settings |
| **Admin** | All outlets (`*`) | Full catalog/variant CRUD, pricing & coupons, outlet & staff/role management, unlimited discounts/refunds, payment gateway & delivery zone settings, global reports, audit log | Every privileged mutation recorded in immutable `audit_logs` |

---

## 4. Retail KPIs by Role

- **Sales KPIs**: Today's Net Sales (BDT), Orders Created Today (split by POS vs. Social Channels), Pending Payment / COD Uncollected Count, Average Order Value (AOV), Recent Invoices Issued.
- **Manager KPIs**: Outlet Revenue (Today / 7d / 30d vs. prior period), Orders by Fulfillment Status, Low-Stock & Out-of-Stock SKU Alerts, Top 5 Variants Sold, Sales-by-Staff Leaderboard, Payment Method Split (bKash / SSLCommerz / COD), Return & Refund Rate.
- **Admin KPIs**: Gross & Net Revenue Across Outlets, Outlet-vs-Outlet Comparison, Category Margin/Performance (Men / Women / Kids), Online Payment Failure & Retry Recovery Rate, Total Inventory Valuation (Cost vs. Retail), New vs. Repeat Customer Growth, High-Risk Audit Log Highlights.

---

## 5. What We Adopt vs. Skip for v1 (and Why)

| Area | Adopt in v1 | Skip for v1 (Defer to v2) | Rationale |
|---|---|---|---|
| **Inventory Consistency** | Atomic reserve → deduct on payment → release on failure/expiry + immutable ledger | Bin/aisle warehouse locations & barcode hardware scanner drivers | Prevents overselling last items during concurrent bKash/POS checkouts without hardware lock-in |
| **F-Commerce Enablement** | Shareable variant deep-links (`/p/slug?color=navy&size=M&utm=fb`), chat quote template, quick social order form | Live Meta Messenger Graph API webhook auto-ingestion | Gives immediate daily value to BD Facebook/WhatsApp sellers without Meta app review blockers |
| **Payments** | `PaymentProvider` interface, bKash & SSLCommerz interactive gateway simulators + `verify()` idempotency + COD | Live merchant sandbox secrets stored in frontend | Mirrors real gateway IPN/execute verification safely in browser while keeping NestJS swap trivial |
| **Couriers** | Consignment booking stub (Pathao/Steadfast/REDX), COD reconciliation sheet, tracking states | Live courier API calls with real merchant keys | Allows full end-to-end dispatch and COD cash reconciliation testing offline |
| **Suppliers & POs** | Simple "Stock In" movement type & cost price field on variants | Multi-stage vendor Purchase Orders & Accounts Payable | Keeps v1 focused on retail omnichannel while preserving schema hooks for ERP growth |

# Data Model

## Social Inbox tables (Meta / WhatsApp)

- `social_accounts` — non-secret connected account metadata synced from env (`provider`, `platform` = `FACEBOOK_PAGE|INSTAGRAM|WHATSAPP`, `name`, `external_id`, `username`, `status`, `token_source`). Access tokens stay in server env.
- `social_conversations` — one thread per channel + external thread (`external_thread_id` = post id for comments, customer PSID/IGSID/WA id for DMs), plus manual (`source = MANUAL`) entries. Columns: `account_id`, `external_user_id`, `customer_handle`, `post_url`, `last_message_at`, `last_message_preview`, `last_reply_at`, `assigned_to`, `status` (`NEW|IN_PROGRESS|RESOLVED`).
- `social_messages` — inbound/outbound thread history (`direction`, `sender_name`, `sender_external_id`, `body`, `attachment_url`, `external_id` unique for inbound dedupe, `provider_message_id`, `status` = `RECEIVED|SENT|LOGGED|FAILED`, `error_message`, `author_id`).
- `social_conversation_notes` — internal staff notes.
- `social_events` — webhook delivery log/idempotency guard (`provider`, `event_type`, unique `external_id` = `<eventType>:<commentId|mid|wamid>`, `payload`, `status` = `PROCESSING|PROCESSED|IGNORED|FAILED`, `error`)., ER Diagram & PostgreSQL DDL (`Alpona`)

> **Money Standard**: All monetary columns (`*_poisha`) use `BIGINT` integer poisha (`100 poisha = 1 BDT`). Floating-point arithmetic is banned for currency. Rounding uses **half-up to nearest integer poisha**.

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
  ROLES ||--o{ USERS : assigns
  ROLES ||--o{ ROLE_PERMISSIONS : grants
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : mapped_in
  OUTLETS ||--o{ USERS : scopes_via_outletIds
  CATEGORIES ||--o{ PRODUCTS : contains
  PRODUCTS ||--o{ PRODUCT_IMAGES : has_per_color
  PRODUCTS ||--o{ VARIANTS : defines
  VARIANTS ||--o{ INVENTORY : stocked_in
  OUTLETS ||--o{ INVENTORY : holds
  VARIANTS ||--o{ STOCK_MOVEMENTS : logged_in
  OUTLETS ||--o{ STOCK_MOVEMENTS : occurs_at
  OUTLETS ||--o{ STOCK_TRANSFERS : source_and_dest
  CUSTOMERS ||--o{ ADDRESSES : owns
  CUSTOMERS ||--o{ ORDERS : places
  DELIVERY_ZONES ||--o{ ORDERS : prices_delivery
  COUPONS ||--o{ ORDERS : discounts
  OUTLETS ||--o{ ORDERS : fulfills
  ORDERS ||--o{ ORDER_ITEMS : contains
  VARIANTS ||--o{ ORDER_ITEMS : purchased_as
  ORDERS ||--o{ PAYMENTS : attempted_via
  ORDERS ||--o| INVOICES : billed_by
  ORDERS ||--o{ REFUNDS : credited_by
  ORDERS ||--o| SHIPMENTS : dispatched_via
  USERS ||--o{ AUDIT_LOGS : triggers
  USERS ||--o{ NOTIFICATIONS : receives
```

---

## 2. Normalized Entity Summary (24 Core + 7 Storefront/Growth Tables = 31 Tables)

1. `users` — Staff & customer accounts (`id`, `email`, `phone`, `name`, `role`, `outlet_ids`, `is_active`)
2. `roles` — Declarative roles (`customer`, `sales`, `manager`, `admin`)
3. `permissions` — Canonical `resource:action` registry
4. `outlets` — Physical branches (`DHK-DHN`, `DHK-UTR`, `CTG-GEC`) with invoice prefix & address
5. `categories` — Hierarchical categories (`Men`, `Women`, `Kids` + subcategories)
6. `products` — Bilingual apparel products (`name_en`, `name_bn`, `slug`, `brand`, `fabric`, `base_price_poisha`, `discount_price_poisha`)
7. `product_images` — Color-keyed product gallery (`product_id`, `color_code`, `url`, `sort_order`)
8. `variants` — `color × size` matrix (`sku`, `color_name`, `color_hex`, `size`, `price_override_poisha`, `cost_poisha`)
9. `inventory` — Per-outlet stock (`variant_id`, `outlet_id`, `on_hand`, `reserved`, `reorder_level`)
10. `stock_movements` — Immutable ledger (`before_qty`, `delta`, `after_qty`, `reason`, `reference_type`, `reference_id`, `actor_id`)
11. `stock_transfers` — Inter-outlet transfers (`from_outlet_id`, `to_outlet_id`, `status`, `items_json`, `requested_by`, `approved_by`)
12. `customers` — Shopper CRM (`phone` unique key, `cod_failed_count`, `is_blocked`, `block_reason`, `lifetime_value_poisha`)
13. `addresses` — BD Division → District → Upazila addresses
14. `carts` — Persisted cart keyed by session/customer + `variant_sku`
15. `orders` — Web, POS & F-commerce orders (`channel`, `utm_source`, `payment_status`, `fulfillment_status`, `idempotency_key`, integer totals)
16. `order_items` — Line snapshots (`variant_id`, `sku`, `unit_price_poisha`, `qty`, `line_total_poisha`)
17. `payments` — Multiple payment attempts per order (`provider`, `attempt_status`, `gateway_ref`, `trx_id`, `simulated_outcome`)
18. `invoices` — Auto-numbered per outlet (`OUT01-2026-000123`) with VAT breakdown
19. `refunds` — Partial/full refunds & credit notes
20. `coupons` — Promo rules (`code`, `discount_type`, `min_cart_poisha`, `max_uses`, `expires_at`)
21. `delivery_zones` — Inside Dhaka, Outside Dhaka, Outlet Pickup
22. `shipments` — Pathao / Steadfast / REDX consignment & COD collection status
23. `audit_logs` — Immutable compliance trail
24. `notifications` — Low-stock & order alerts scoped by role/outlet

---

## 3. Proposed PostgreSQL DDL (Future NestJS + Prisma/TypeORM Target)

```sql
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TYPE user_role AS ENUM ('customer', 'sales', 'manager', 'admin');
CREATE TYPE order_channel AS ENUM ('web', 'pos', 'facebook', 'whatsapp', 'instagram', 'phone');
CREATE TYPE order_payment_status AS ENUM (
  'PENDING_PAYMENT', 'COD_PENDING', 'PAID', 'PAYMENT_FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED'
);
CREATE TYPE order_fulfillment_status AS ENUM (
  'pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled', 'returned', 'refunded'
);
CREATE TYPE payment_provider AS ENUM ('bkash', 'sslcommerz', 'cod');
CREATE TYPE payment_attempt_status AS ENUM (
  'INITIATED', 'PENDING', 'SUCCESS', 'FAILED', 'CANCELLED', 'TIMEOUT'
);
CREATE TYPE transfer_status AS ENUM ('requested', 'approved', 'in_transit', 'received', 'rejected');

CREATE TABLE roles (
  name user_role PRIMARY KEY,
  description TEXT NOT NULL,
  max_discount_pct INTEGER NOT NULL DEFAULT 0,
  max_refund_poisha BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE permissions (
  key TEXT PRIMARY KEY,
  description TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_name user_role REFERENCES roles(name) ON DELETE CASCADE,
  permission_key TEXT REFERENCES permissions(key) ON DELETE CASCADE,
  PRIMARY KEY (role_name, permission_key)
);

CREATE TABLE outlets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(16) NOT NULL UNIQUE,
  invoice_prefix VARCHAR(16) NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  division TEXT NOT NULL,
  district TEXT NOT NULL,
  address TEXT NOT NULL,
  phone VARCHAR(20) NOT NULL,
  hours TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  phone VARCHAR(20) NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role user_role NOT NULL DEFAULT 'customer',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE user_outlets (
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  outlet_id UUID REFERENCES outlets(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, outlet_id)
);

CREATE TABLE categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  slug TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES categories(id),
  slug TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  brand TEXT NOT NULL,
  fabric TEXT NOT NULL,
  description_en TEXT NOT NULL,
  description_bn TEXT NOT NULL,
  base_price_poisha BIGINT NOT NULL CHECK (base_price_poisha >= 0),
  discount_price_poisha BIGINT CHECK (discount_price_poisha >= 0),
  rating NUMERIC(2,1) NOT NULL DEFAULT 4.5,
  tags TEXT[] NOT NULL DEFAULT '{}',
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE product_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  color_name TEXT NOT NULL,
  color_hex VARCHAR(7) NOT NULL,
  url TEXT NOT NULL,
  alt_text TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku VARCHAR(64) NOT NULL UNIQUE,
  color_name TEXT NOT NULL,
  color_hex VARCHAR(7) NOT NULL,
  size VARCHAR(16) NOT NULL,
  price_override_poisha BIGINT CHECK (price_override_poisha >= 0),
  cost_poisha BIGINT NOT NULL DEFAULT 0 CHECK (cost_poisha >= 0),
  UNIQUE (product_id, color_name, size)
);

CREATE TABLE inventory (
  variant_id UUID NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  outlet_id UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  on_hand INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  reorder_level INTEGER NOT NULL DEFAULT 5 CHECK (reorder_level >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (variant_id, outlet_id),
  CHECK (reserved <= on_hand)
);

CREATE TABLE stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES variants(id),
  outlet_id UUID NOT NULL REFERENCES outlets(id),
  before_on_hand INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  after_on_hand INTEGER NOT NULL,
  reason TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  actor_id UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_number VARCHAR(32) NOT NULL UNIQUE,
  from_outlet_id UUID NOT NULL REFERENCES outlets(id),
  to_outlet_id UUID NOT NULL REFERENCES outlets(id),
  status transfer_status NOT NULL DEFAULT 'requested',
  notes TEXT,
  requested_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id),
  received_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE stock_transfer_items (
  transfer_id UUID NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES variants(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (transfer_id, variant_id)
);

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone VARCHAR(11) NOT NULL UNIQUE,
  email TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT,
  cod_failed_count INTEGER NOT NULL DEFAULT 0,
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  block_reason TEXT,
  lifetime_value_poisha BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  division TEXT NOT NULL,
  district TEXT NOT NULL,
  upazila TEXT NOT NULL,
  street_line TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE delivery_zones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(32) NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  fee_poisha BIGINT NOT NULL CHECK (fee_poisha >= 0),
  free_above_poisha BIGINT
);

CREATE TABLE coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(32) NOT NULL UNIQUE,
  discount_type VARCHAR(16) NOT NULL CHECK (discount_type IN ('percent', 'fixed_poisha')),
  discount_value INTEGER NOT NULL CHECK (discount_value > 0),
  min_cart_poisha BIGINT NOT NULL DEFAULT 0,
  category_id UUID REFERENCES categories(id),
  max_uses INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_key TEXT NOT NULL UNIQUE,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  coupon_code VARCHAR(32),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cart_items (
  cart_id UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  variant_sku VARCHAR(64) NOT NULL REFERENCES variants(sku),
  qty INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (cart_id, variant_sku)
);

CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number VARCHAR(32) NOT NULL UNIQUE,
  idempotency_key UUID NOT NULL UNIQUE,
  outlet_id UUID NOT NULL REFERENCES outlets(id),
  customer_id UUID NOT NULL REFERENCES customers(id),
  staff_id UUID REFERENCES users(id),
  channel order_channel NOT NULL DEFAULT 'web',
  utm_source TEXT,
  delivery_method VARCHAR(16) NOT NULL CHECK (delivery_method IN ('home_delivery', 'outlet_pickup')),
  delivery_zone_id UUID REFERENCES delivery_zones(id),
  shipping_address_json JSONB NOT NULL,
  delivery_notes TEXT,
  payment_method payment_provider NOT NULL,
  payment_status order_payment_status NOT NULL DEFAULT 'PENDING_PAYMENT',
  fulfillment_status order_fulfillment_status NOT NULL DEFAULT 'pending',
  subtotal_poisha BIGINT NOT NULL,
  discount_poisha BIGINT NOT NULL DEFAULT 0,
  vat_poisha BIGINT NOT NULL DEFAULT 0,
  delivery_fee_poisha BIGINT NOT NULL DEFAULT 0,
  grand_total_poisha BIGINT NOT NULL,
  coupon_code VARCHAR(32),
  reservation_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES variants(id),
  sku VARCHAR(64) NOT NULL,
  product_name TEXT NOT NULL,
  color_name TEXT NOT NULL,
  size VARCHAR(16) NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_poisha BIGINT NOT NULL,
  line_total_poisha BIGINT NOT NULL
);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider payment_provider NOT NULL,
  attempt_status payment_attempt_status NOT NULL DEFAULT 'INITIATED',
  amount_poisha BIGINT NOT NULL,
  gateway_payment_id TEXT,
  trx_id TEXT UNIQUE,
  failure_reason TEXT,
  raw_response_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number VARCHAR(32) NOT NULL UNIQUE,
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  outlet_id UUID NOT NULL REFERENCES outlets(id),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  subtotal_poisha BIGINT NOT NULL,
  discount_poisha BIGINT NOT NULL,
  vat_poisha BIGINT NOT NULL,
  delivery_fee_poisha BIGINT NOT NULL,
  grand_total_poisha BIGINT NOT NULL
);

CREATE TABLE refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_number VARCHAR(32) NOT NULL UNIQUE,
  order_id UUID NOT NULL REFERENCES orders(id),
  amount_poisha BIGINT NOT NULL CHECK (amount_poisha > 0),
  reason TEXT NOT NULL,
  restock_outlet_id UUID REFERENCES outlets(id),
  issued_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  courier_partner VARCHAR(24) NOT NULL CHECK (courier_partner IN ('pathao', 'steadfast', 'redx', 'self_pickup')),
  consignment_id TEXT,
  tracking_status TEXT NOT NULL,
  cod_amount_poisha BIGINT NOT NULL DEFAULT 0,
  cod_reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES users(id),
  actor_role user_role NOT NULL,
  outlet_id UUID REFERENCES outlets(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json JSONB,
  after_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outlet_id UUID REFERENCES outlets(id),
  target_role user_role NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Additional Tables for Storefront Phase 4–6 Features ──

CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE INDEX IF NOT EXISTS idx_products_name_en_trgm ON products USING gin (name_en gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_name_bn_trgm ON products USING gin (name_bn gin_trgm_ops);

CREATE TABLE otp_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone VARCHAR(11) NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_otp_phone_active ON otp_challenges (phone, expires_at);

CREATE TABLE product_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT 'Dhaka',
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  photo_url TEXT,
  verified_purchase BOOLEAN NOT NULL DEFAULT FALSE,
  seller_reply TEXT,
  seller_replied_at TIMESTAMPTZ,
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reviews_product ON product_reviews (product_id, is_hidden, created_at DESC);

CREATE TABLE return_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  requested_action VARCHAR(16) NOT NULL CHECK (requested_action IN ('refund', 'exchange')),
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'completed')),
  notes TEXT,
  photo_urls TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE contact_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  message TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replied', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE newsletter_subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  locale VARCHAR(2) NOT NULL DEFAULT 'en',
  subscribed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE flash_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title_en TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  subtitle_en TEXT NOT NULL,
  subtitle_bn TEXT NOT NULL,
  coupon_code VARCHAR(32) REFERENCES coupons(code) ON DELETE SET NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE loyalty_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  delta_points INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Optional columns to add via migration for Later features:
-- ALTER TABLE products ADD COLUMN unit_label TEXT;         -- e.g. 'meter', 'piece', 'pack of 3'
-- ALTER TABLE products ADD COLUMN unit_count NUMERIC(10,2);
-- ALTER TABLE orders   ADD COLUMN advance_paid_poisha BIGINT NOT NULL DEFAULT 0;
```


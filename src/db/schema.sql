-- Alpona E-Commerce PostgreSQL Schema
-- Safe to run repeatedly: CREATE TABLE IF NOT EXISTS plus idempotent ALTERs
-- upgrade databases created by earlier versions of this schema.

CREATE TABLE IF NOT EXISTS outlets (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  invoice_prefix TEXT,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  city TEXT NOT NULL,
  division TEXT,
  district TEXT,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  hours TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE outlets ADD COLUMN IF NOT EXISTS invoice_prefix TEXT;
ALTER TABLE outlets ADD COLUMN IF NOT EXISTS division TEXT;
ALTER TABLE outlets ADD COLUMN IF NOT EXISTS district TEXT;
ALTER TABLE outlets ADD COLUMN IF NOT EXISTS hours TEXT;

CREATE TABLE IF NOT EXISTS delivery_zones (
  id TEXT PRIMARY KEY,
  code TEXT,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  fee_poisha INTEGER NOT NULL,
  free_threshold_poisha INTEGER NOT NULL DEFAULT 0,
  estimated_days TEXT NOT NULL DEFAULT '2-4 days',
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS code TEXT;

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  description_en TEXT NOT NULL DEFAULT '',
  description_bn TEXT NOT NULL DEFAULT '',
  base_price_poisha INTEGER NOT NULL,
  sale_price_poisha INTEGER,
  cost_poisha INTEGER NOT NULL DEFAULT 0,
  brand TEXT,
  fabric TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  images JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS fabric TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku TEXT UNIQUE NOT NULL,
  color TEXT NOT NULL,
  color_hex TEXT,
  size TEXT NOT NULL,
  price_poisha INTEGER NOT NULL,
  sale_price_poisha INTEGER,
  cost_poisha INTEGER NOT NULL DEFAULT 0,
  image_url TEXT
);

ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS color_hex TEXT;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS image_url TEXT;

CREATE TABLE IF NOT EXISTS inventory (
  id TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  outlet_id TEXT NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  on_hand INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (variant_id, outlet_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL REFERENCES product_variants(id),
  sku TEXT NOT NULL,
  outlet_id TEXT NOT NULL REFERENCES outlets(id),
  before_on_hand INTEGER,
  delta INTEGER NOT NULL,
  after_on_hand INTEGER,
  reason TEXT NOT NULL,
  reference_type TEXT,
  reference_id TEXT,
  actor_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS before_on_hand INTEGER;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS after_on_hand INTEGER;
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS reference_type TEXT;

CREATE TABLE IF NOT EXISTS stock_transfers (
  id TEXT PRIMARY KEY,
  transfer_number TEXT,
  from_outlet_id TEXT NOT NULL REFERENCES outlets(id),
  to_outlet_id TEXT NOT NULL REFERENCES outlets(id),
  items JSONB,
  sku TEXT,
  quantity INTEGER,
  status TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  approved_by TEXT,
  received_by TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS transfer_number TEXT;
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS items JSONB;
ALTER TABLE stock_transfers ALTER COLUMN sku DROP NOT NULL;
ALTER TABLE stock_transfers ALTER COLUMN quantity DROP NOT NULL;
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS approved_by TEXT;
ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS received_by TEXT;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  phone TEXT UNIQUE,
  password_hash TEXT,
  google_sub TEXT,
  facebook_sub TEXT,
  role TEXT NOT NULL CHECK (role IN ('customer', 'sales', 'manager', 'admin')),
  outlet_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
  ON users(google_sub) WHERE google_sub IS NOT NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS facebook_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_facebook_sub
  ON users(facebook_sub) WHERE facebook_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  cod_risk_score INTEGER NOT NULL DEFAULT 0,
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  block_reason TEXT,
  total_orders INTEGER NOT NULL DEFAULT 0,
  total_spent_poisha BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Older schemas made customers.phone UNIQUE NOT NULL, which blocks multiple
-- OAuth-only customers without a phone number.
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_phone_key;
ALTER TABLE customers ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE customers ALTER COLUMN phone SET DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cod_risk_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS total_orders INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS total_spent_poisha BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_user ON customers(user_id);

CREATE TABLE IF NOT EXISTS addresses (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'Home',
  division TEXT NOT NULL,
  district TEXT NOT NULL,
  upazila TEXT NOT NULL,
  street_address TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  is_default BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  points INTEGER NOT NULL,
  reason TEXT NOT NULL,
  order_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  discount_type TEXT NOT NULL,
  value INTEGER NOT NULL,
  min_order_poisha INTEGER NOT NULL DEFAULT 0,
  max_discount_poisha INTEGER,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ
);

ALTER TABLE coupons DROP CONSTRAINT IF EXISTS coupons_discount_type_check;
ALTER TABLE coupons ADD CONSTRAINT coupons_discount_type_check
  CHECK (discount_type IN ('PERCENT', 'FIXED', 'FIXED_POISHA'));

CREATE TABLE IF NOT EXISTS flash_sales (
  id TEXT PRIMARY KEY,
  title_en TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  discount_percent INTEGER NOT NULL,
  product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS promotional_campaigns (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  description_en TEXT,
  description_bn TEXT,
  image_url TEXT NOT NULL DEFAULT '',
  cta_text TEXT NOT NULL DEFAULT 'Shop Now',
  cta_url TEXT NOT NULL DEFAULT '/',
  start_date TIMESTAMPTZ NOT NULL,
  end_date TIMESTAMPTZ NOT NULL,
  display_priority INTEGER NOT NULL DEFAULT 0,
  display_frequency TEXT NOT NULL DEFAULT 'every_visit'
    CHECK (display_frequency IN ('every_visit','once_per_session','once_per_day')),
  autoplay_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  autoplay_interval INTEGER NOT NULL DEFAULT 5000,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_number TEXT UNIQUE NOT NULL,
  outlet_id TEXT NOT NULL REFERENCES outlets(id),
  customer_id TEXT REFERENCES customers(id),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('WEB', 'POS', 'SOCIAL')),
  status TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('BKASH', 'SSLCOMMERZ', 'COD')),
  payment_status TEXT NOT NULL,
  subtotal_poisha INTEGER NOT NULL,
  discount_poisha INTEGER NOT NULL DEFAULT 0,
  vat_poisha INTEGER NOT NULL DEFAULT 0,
  delivery_fee_poisha INTEGER NOT NULL DEFAULT 0,
  grand_total_poisha INTEGER NOT NULL,
  coupon_code TEXT,
  delivery_zone_id TEXT,
  shipping_address JSONB NOT NULL DEFAULT '{}'::jsonb,
  delivery_method TEXT,
  delivery_notes TEXT,
  utm_source TEXT,
  created_by_staff_id TEXT,
  reservation_expires_at BIGINT,
  cod_collected_poisha INTEGER,
  cod_reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  courier_partner TEXT,
  courier_tracking_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_zone_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_method TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_notes TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_source TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by_staff_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS reservation_expires_at BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_collected_poisha INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod_reconciled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_partner TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier_tracking_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT 'system';

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL DEFAULT '',
  variant_id TEXT NOT NULL REFERENCES product_variants(id),
  sku TEXT NOT NULL,
  product_name_en TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL,
  unit_price_poisha INTEGER NOT NULL,
  line_total_poisha INTEGER NOT NULL
);

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS product_id TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS size TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_poisha INTEGER NOT NULL,
  gateway_payment_id TEXT,
  trx_id TEXT UNIQUE,
  failure_reason TEXT,
  raw_response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS failure_reason TEXT;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS raw_response JSONB;

CREATE TABLE IF NOT EXISTS stock_reservations (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  outlet_id TEXT NOT NULL REFERENCES outlets(id),
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  expires_at BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
);

CREATE INDEX IF NOT EXISTS idx_reservations_order ON stock_reservations(order_id);
CREATE INDEX IF NOT EXISTS idx_reservations_status ON stock_reservations(status);

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  credit_note_number TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_poisha INTEGER NOT NULL,
  reason TEXT NOT NULL,
  restock_outlet_id TEXT,
  issued_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  photo_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  seller_reply TEXT,
  is_approved BOOLEAN NOT NULL DEFAULT TRUE,
  verified_purchase BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Verified-buyer badge support for the review moderation workflow.
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS verified_purchase BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_reviews_product_approved ON reviews(product_id, is_approved, created_at DESC);

CREATE TABLE IF NOT EXISTS return_requests (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  request_type TEXT NOT NULL DEFAULT 'RETURN',
  admin_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Return / exchange workflow columns (idempotent upgrades for older databases).
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS request_type TEXT NOT NULL DEFAULT 'RETURN';
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS admin_notes TEXT;
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_return_requests_customer ON return_requests(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_return_requests_order ON return_requests(order_id);

-- One loyalty award/reversal per order keeps ledger writes idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_ledger_order_reason
  ON loyalty_ledger(order_id, reason)
  WHERE order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wishlists (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_role TEXT,
  outlet_id TEXT,
  action TEXT NOT NULL,
  resource TEXT,
  resource_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  details JSONB,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Older audit_logs required entity_type/entity_id NOT NULL; keep both column
-- sets in sync so upgraded and fresh databases behave identically.
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_role TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS outlet_id TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS resource TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS resource_id TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE audit_logs ALTER COLUMN entity_type DROP NOT NULL;
ALTER TABLE audit_logs ALTER COLUMN entity_id DROP NOT NULL;
ALTER TABLE audit_logs ALTER COLUMN details DROP NOT NULL;
ALTER TABLE audit_logs ALTER COLUMN metadata DROP NOT NULL;

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS social_conversations (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  post_url TEXT,
  status TEXT NOT NULL DEFAULT 'NEW',
  assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS social_conversation_notes (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id),
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_social_conversations_updated ON social_conversations(updated_at DESC);

-- Social Inbox (Meta / WhatsApp) integration. Access tokens stay in server env;
-- social_accounts only stores non-secret account metadata.
CREATE TABLE IF NOT EXISTS social_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'META',
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  external_id TEXT NOT NULL,
  username TEXT,
  status TEXT NOT NULL DEFAULT 'CONNECTED',
  token_source TEXT NOT NULL DEFAULT 'ENV',
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, platform, external_id)
);

ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL;
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS external_thread_id TEXT;
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS external_user_id TEXT;
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS customer_handle TEXT;
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ;
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS last_message_preview TEXT;
ALTER TABLE social_conversations ADD COLUMN IF NOT EXISTS last_reply_at TIMESTAMPTZ;

ALTER TABLE social_conversations DROP CONSTRAINT IF EXISTS social_conversations_status_check;
ALTER TABLE social_conversations ADD CONSTRAINT social_conversations_status_check
  CHECK (status IN ('NEW', 'IN_PROGRESS', 'RESOLVED'));
ALTER TABLE social_conversations DROP CONSTRAINT IF EXISTS social_conversations_source_check;
ALTER TABLE social_conversations ADD CONSTRAINT social_conversations_source_check
  CHECK (source IN ('MANUAL', 'META_WEBHOOK'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_social_conversations_thread
  ON social_conversations(channel, external_thread_id)
  WHERE external_thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_social_conversations_status ON social_conversations(status);
CREATE INDEX IF NOT EXISTS idx_social_conversations_channel ON social_conversations(channel);

CREATE TABLE IF NOT EXISTS social_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
  sender_name TEXT,
  sender_external_id TEXT,
  body TEXT NOT NULL DEFAULT '',
  attachment_url TEXT,
  external_id TEXT,
  provider_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'RECEIVED'
    CHECK (status IN ('RECEIVED', 'SENT', 'LOGGED', 'FAILED')),
  error_message TEXT,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_messages_external
  ON social_messages(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_social_messages_conversation
  ON social_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS social_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'META',
  event_type TEXT NOT NULL,
  external_id TEXT,
  account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES social_conversations(id) ON DELETE SET NULL,
  payload JSONB,
  status TEXT NOT NULL DEFAULT 'PROCESSING'
    CHECK (status IN ('PROCESSING', 'PROCESSED', 'IGNORED', 'FAILED')),
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_events_external
  ON social_events(provider, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_social_events_created ON social_events(created_at DESC);

CREATE TABLE IF NOT EXISTS social_canned_replies (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_social_canned_replies_title
  ON social_canned_replies(lower(title));
CREATE TABLE IF NOT EXISTS contact_messages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  subject TEXT NOT NULL DEFAULT 'General inquiry',
  message TEXT NOT NULL,
  branch_id TEXT REFERENCES outlets(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'NEW',
  assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  admin_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade contact_messages created before the inbox workflow existed.
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS subject TEXT NOT NULL DEFAULT 'General inquiry';
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS branch_id TEXT REFERENCES outlets(id) ON DELETE SET NULL;
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'NEW';
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS admin_notes TEXT;
ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE contact_messages DROP CONSTRAINT IF EXISTS contact_messages_status_check;
ALTER TABLE contact_messages ADD CONSTRAINT contact_messages_status_check
  CHECK (status IN ('NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'));

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS otp_records (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

-- Server-side OAuth state (single-use) for the Google and Facebook
-- authorization-code flows. Facebook flows leave code_verifier/nonce empty.
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  nonce TEXT,
  redirect_uri TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Short-lived one-time codes exchanged by the SPA for the app JWT.
CREATE TABLE IF NOT EXISTS oauth_login_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  status_code INTEGER NOT NULL,
  body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_inventory_outlet ON inventory(outlet_id);
CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(customer_phone);
CREATE INDEX IF NOT EXISTS idx_orders_outlet ON orders(outlet_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_order ON payment_attempts(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_status_updated ON payment_attempts(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_gateway_ref ON payment_attempts(gateway_payment_id);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON orders(payment_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status_updated ON orders(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_reservations_active_expiry ON stock_reservations(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_inventory_variant_outlet ON inventory(variant_id, outlet_id);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_expiry ON oauth_login_codes(expires_at);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_contact_messages_status ON contact_messages(status);
CREATE INDEX IF NOT EXISTS idx_contact_messages_branch ON contact_messages(branch_id);
CREATE INDEX IF NOT EXISTS idx_contact_messages_assigned ON contact_messages(assigned_to);
CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON contact_messages(created_at DESC);

CREATE TABLE IF NOT EXISTS cms_sections (
  id TEXT PRIMARY KEY,
  section_type TEXT NOT NULL,
  title_en TEXT NOT NULL DEFAULT '',
  title_bn TEXT NOT NULL DEFAULT '',
  subtitle_en TEXT NOT NULL DEFAULT '',
  subtitle_bn TEXT NOT NULL DEFAULT '',
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  display_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED')),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cms_sections_status_order ON cms_sections (status, display_order);

CREATE TABLE IF NOT EXISTS banners (
  id TEXT PRIMARY KEY,
  title_en TEXT NOT NULL DEFAULT '',
  title_bn TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  description_bn TEXT NOT NULL DEFAULT '',
  desktop_image_url TEXT NOT NULL,
  mobile_image_url TEXT,
  cta_label_en TEXT NOT NULL DEFAULT '',
  cta_label_bn TEXT NOT NULL DEFAULT '',
  cta_url TEXT NOT NULL DEFAULT '/',
  campaign_slug TEXT,
  display_order INTEGER NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_banners_active_order ON banners (is_active, display_order);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description_en TEXT NOT NULL DEFAULT '',
  description_bn TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  discount_type TEXT CHECK (discount_type IN ('PERCENT', 'FIXED')),
  discount_value INTEGER NOT NULL DEFAULT 0,
  coupon_code TEXT,
  included_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  outlet_scope JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_campaigns_status_dates ON campaigns (status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description_en TEXT NOT NULL DEFAULT '',
  description_bn TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  discount_type TEXT CHECK (discount_type IN ('PERCENT', 'FIXED')),
  discount_value INTEGER,
  coupon_code TEXT,
  included_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  included_category_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_category_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  outlet_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_status_dates ON events (status, starts_at, ends_at);

ALTER TABLE categories ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_new_arrival BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_title TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS seo_description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS display_order INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

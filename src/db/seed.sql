-- Alpona E-Commerce canonical seed data.
-- This file is the single source of truth for seed data: DatabaseService runs
-- it when the database is empty (or on explicit reset), and docker-compose
-- mounts it into the Postgres init directory.
-- Default accounts (development only — change in production):
--   admin@alpona.com    / Admin@1234
--   manager@alpona.com  / Manager@1234
--   sales@alpona.com    / Sales@1234
--   rahim@example.com   / Customer@1234

INSERT INTO outlets (id, code, invoice_prefix, name_en, name_bn, city, division, district, address, phone, hours, is_active) VALUES
  ('out-dhanmondi', 'DHN', 'DHN', 'Dhanmondi Flagship', 'ধানমন্ডি ফ্ল্যাগশিপ', 'Dhaka', 'Dhaka', 'Dhaka', 'Road 27, Dhanmondi, Dhaka', '01711000001', '10:00 AM – 9:00 PM', TRUE),
  ('out-gulshan', 'GLS', 'GLS', 'Gulshan Avenue', 'গুলশান এভিনিউ', 'Dhaka', 'Dhaka', 'Dhaka', 'Gulshan 2, Dhaka', '01711000002', '10:00 AM – 9:00 PM', TRUE),
  ('out-ctg', 'CTG', 'CTG', 'Chattogram GEC', 'চট্টগ্রাম জিইসি', 'Chattogram', 'Chattogram', 'Chattogram', 'GEC Circle, Chattogram', '01711000003', '10:00 AM – 9:00 PM', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO delivery_zones (id, code, name_en, name_bn, fee_poisha, free_threshold_poisha, estimated_days, is_active) VALUES
  ('zone-dhaka', 'DHAKA', 'Inside Dhaka', 'ঢাকার ভেতরে', 6000, 300000, '1-2 days', TRUE),
  ('zone-suburb', 'SUBURB', 'Dhaka Suburbs', 'ঢাকার আশেপাশে', 10000, 400000, '2-3 days', TRUE),
  ('zone-outside', 'OUTSIDE', 'Outside Dhaka', 'ঢাকার বাইরে', 13000, 500000, '3-5 days', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO categories (id, slug, name_en, name_bn, parent_id, is_active) VALUES
  ('cat-panjabi', 'panjabi', 'Panjabi', 'পাঞ্জাবি', NULL, TRUE),
  ('cat-saree', 'saree', 'Saree', 'শাড়ি', NULL, TRUE),
  ('cat-kurti', 'kurti', 'Kurti', 'কুর্তি', NULL, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO products (id, slug, category_id, name_en, name_bn, description_en, description_bn, base_price_poisha, sale_price_poisha, cost_poisha, brand, fabric, tags, images, is_active) VALUES
  ('prod-1', 'jamdani-cotton-panjabi', 'cat-panjabi', 'Jamdani Cotton Panjabi', 'জামদানি কটন পাঞ্জাবি', 'Breathable handloom cotton panjabi with subtle jamdani motifs.', 'আরামদায়ক হ্যান্ডলুম কটন পাঞ্জাবি।', 245000, 215000, 130000, 'Alpona', 'Cotton', '["handloom","festive"]'::jsonb, '["https://cdn.alpona.example/products/panjabi-1.webp"]'::jsonb, TRUE),
  ('prod-2', 'tangail-tant-saree', 'cat-saree', 'Tangail Tant Saree', 'টাঙ্গাইল তাঁত শাড়ি', 'Classic Tangail handloom saree with traditional border.', 'ঐতিহ্যবাহী টাঙ্গাইল তাঁতের শাড়ি।', 320000, NULL, 185000, 'Alpona', 'Cotton', '["handloom","saree"]'::jsonb, '["https://cdn.alpona.example/products/saree-1.webp"]'::jsonb, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO product_variants (id, product_id, sku, color, color_hex, size, price_poisha, sale_price_poisha, cost_poisha, image_url) VALUES
  ('var-1', 'prod-1', 'PAN-JAM-NVY-M', 'Navy', '#1B2A4A', 'M', 245000, 215000, 130000, NULL),
  ('var-2', 'prod-1', 'PAN-JAM-NVY-L', 'Navy', '#1B2A4A', 'L', 245000, 215000, 130000, NULL),
  ('var-3', 'prod-2', 'SAR-TAN-RED-OS', 'Crimson', '#B22234', 'Free', 320000, NULL, 185000, NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO inventory (id, variant_id, sku, outlet_id, on_hand, reserved) VALUES
  ('inv-1', 'var-1', 'PAN-JAM-NVY-M', 'out-dhanmondi', 25, 0),
  ('inv-2', 'var-2', 'PAN-JAM-NVY-L', 'out-dhanmondi', 18, 0),
  ('inv-3', 'var-3', 'SAR-TAN-RED-OS', 'out-dhanmondi', 12, 0),
  ('inv-4', 'var-1', 'PAN-JAM-NVY-M', 'out-gulshan', 10, 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, name, email, phone, password_hash, role, outlet_ids, is_active) VALUES
  ('usr-admin', 'System Admin', 'admin@alpona.com', '01700000001', 'ea3559a09ac41f9cdaceb7e9883fe4a7:2f496e3f4a13a13b82621f274e727f4c27501ce36e0b8979d33b813ec12efdf7b370145dab591e77e2aed7ecc659078cbd69db03fcc01ac5aaa7e1150f6a2009', 'admin', '["out-dhanmondi","out-gulshan","out-ctg"]'::jsonb, TRUE),
  ('usr-manager', 'Dhanmondi Manager', 'manager@alpona.com', '01700000002', 'e4882f249bcc4affc7ab38938d89677a:75d643168aac5bdbbb6d90816c83a0c5598c8b309aad9f9daac12d02c6075561527ba1c2790a704a28b279477781d65f43da5f90bc7bde86b180afb9cef16c0f', 'manager', '["out-dhanmondi"]'::jsonb, TRUE),
  ('usr-sales', 'Sales Associate', 'sales@alpona.com', '01700000003', '846d237f7317d5a7f9664ce9c89b9321:380ad8d3536799cf4ee6ecced7c7de5f4efd7aca522a5131ba83f030af3b6980310f3082a58311d594b78500a5f8bded08c2558cf7baa3d31071494976f9a40d', 'sales', '["out-dhanmondi"]'::jsonb, TRUE),
  ('usr-customer', 'Rahim Uddin', 'rahim@example.com', '01712345678', '96173a612fc502d5c8027fedb77dde53:25e41e060e1c8395a34f0a5c21dfe0a5b9a5516f745a253a4bb9a35f1e825ff0b28d398644492332a927c50b116080a58249f111204ebe7f44a896f507e83138', 'customer', '[]'::jsonb, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO customers (id, user_id, name, phone, email, tags, notes, cod_risk_score, is_blocked, block_reason, total_orders, total_spent_poisha) VALUES
  ('cust-1', 'usr-customer', 'Rahim Uddin', '01712345678', 'rahim@example.com', '[]'::jsonb, NULL, 0, FALSE, NULL, 0, 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO coupons (id, code, discount_type, value, min_order_poisha, max_discount_poisha, is_active, expires_at) VALUES
  ('coup-1', 'ALPONA10', 'PERCENT', 10, 100000, 50000, TRUE, NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO flash_sales (id, title_en, title_bn, discount_percent, product_ids, starts_at, ends_at, is_active) VALUES
  ('fs-1', 'Pohela Boishakh Flash Sale', 'পহেলা বৈশাখ ফ্ল্যাশ সেল', 15, '["prod-1"]'::jsonb, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '7 days', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO platform_settings (key, value) VALUES
  ('global', '{"storeName":"Alpona","vatRateBps":750,"vatRatePercent":7.5,"reservationMinutes":15,"reservationTtlMinutes":15,"codEnabled":true,"codFailBlockThreshold":3,"maxQtyPerVariantPerOrder":5,"mockLatencyMsMin":250,"mockLatencyMsMax":700,"failureInjectionRate":0}'::jsonb)
ON CONFLICT (key) DO NOTHING;

INSERT INTO social_canned_replies (id, title, body, created_by) VALUES
  ('stpl-delivery', 'Delivery timeline', 'Thank you for reaching out to Alpona! We deliver nationwide. Dhaka usually arrives in 1-2 days and outside Dhaka in 2-4 days. Which product are you interested in?', 'usr-admin'),
  ('stpl-size', 'Size guidance', 'Happy to help with sizing! Please share your usual size and the product name, and we will confirm the best fit and available stock.', 'usr-admin'),
  ('stpl-payment', 'Payment and COD', 'We accept bKash, Nagad, cards, and cash on delivery. Share your delivery area and we will confirm the total with delivery charge.', 'usr-admin')
ON CONFLICT (id) DO NOTHING;

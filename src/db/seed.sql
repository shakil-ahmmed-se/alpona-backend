-- Alpona E-Commerce Seed Data

INSERT INTO outlets (id, code, name_en, name_bn, city, address, phone, is_active) VALUES
  ('out-dhn', 'DHN', 'Dhanmondi Flagship', 'ধানমন্ডি ফ্ল্যাগশিপ', 'Dhaka', 'House 12, Road 27, Dhanmondi, Dhaka', '+8801711000001', TRUE),
  ('out-ban', 'BAN', 'Banani Studio', 'বনানী স্টুডিও', 'Dhaka', 'Road 11, Block F, Banani, Dhaka', '+8801711000002', TRUE),
  ('out-ctg', 'CTG', 'Chattogram Nasirabad', 'চট্টগ্রাম নাসিরাবাদ', 'Chattogram', 'CDA Avenue, Nasirabad, Chattogram', '+8801711000003', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO delivery_zones (id, name_en, name_bn, fee_poisha, free_threshold_poisha, estimated_days, is_active) VALUES
  ('zone-dhaka', 'Inside Dhaka', 'ঢাকার ভেতরে', 8000, 300000, '1-2 days', TRUE),
  ('zone-outside', 'Outside Dhaka', 'ঢাকার বাইরে', 15000, 500000, '3-5 days', TRUE),
  ('zone-pickup', 'Outlet Pickup', 'আউটলেট পিকআপ', 0, 0, 'Same day', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO categories (id, slug, name_en, name_bn, parent_id, is_active) VALUES
  ('cat-women', 'women', 'Women', 'নারী', NULL, TRUE),
  ('cat-men', 'men', 'Men', 'পুরুষ', NULL, TRUE),
  ('cat-kids', 'kids', 'Kids', 'শিশু', NULL, TRUE),
  ('cat-acc', 'accessories', 'Accessories', 'আনুষাঙ্গিক', NULL, TRUE),
  ('cat-saree', 'saree', 'Saree', 'শাড়ি', 'cat-women', TRUE),
  ('cat-kurti', 'kurti', 'Kurti', 'কুর্তি', 'cat-women', TRUE),
  ('cat-panjabi', 'panjabi', 'Panjabi', 'পাঞ্জাবি', 'cat-men', TRUE),
  ('cat-shirt', 'casual-shirts', 'Casual Shirts', 'ক্যাজুয়াল শার্ট', 'cat-men', TRUE),
  ('cat-kids-cotton', 'kids-cotton', 'Kids Cotton', 'শিশুদের সুতি', 'cat-kids', TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO products (id, slug, category_id, name_en, name_bn, description_en, description_bn, base_price_poisha, sale_price_poisha, cost_poisha, images, is_active) VALUES
  ('prod-1', 'tangail-tant-saree', 'cat-saree', 'Tangail Tant Saree', 'টাঙ্গাইল তাঁত শাড়ি', 'Handwoven Tangail cotton saree with traditional Jamdani border.', 'ঐতিহ্যবাহী জামদানি পাড়সহ হাতে বোনা টাঙ্গাইল সুতি শাড়ি।', 450000, 390000, 250000, '["https://images.unsplash.com/photo-1610030469983-98e550d6193c?w=800"]'::jsonb, TRUE),
  ('prod-2', 'dhakai-jamdani-kurti', 'cat-kurti', 'Dhakai Jamdani Kurti', 'ঢাকাই জামদানি কুর্তি', 'Breathable cotton kurti with subtle Jamdani motifs.', 'হালকা সুতি কুর্তি ও সূক্ষ্ম জামদানি নকশা।', 240000, NULL, 130000, '["https://images.unsplash.com/photo-1583391733956-6c78276477e2?w=800"]'::jsonb, TRUE),
  ('prod-3', 'rajshahi-silk-panjabi', 'cat-panjabi', 'Rajshahi Silk Panjabi', 'রাজশাহী সিল্ক পাঞ্জাবি', 'Festive Rajshahi silk panjabi with minimal embroidery.', 'উৎসবের জন্য রাজশাহী সিল্ক পাঞ্জাবি।', 380000, 340000, 210000, '["https://images.unsplash.com/photo-1597983073493-88cd35cf93b0?w=800"]'::jsonb, TRUE),
  ('prod-4', 'indigo-denim-shirt', 'cat-shirt', 'Indigo Denim Casual Shirt', 'ইন্ডিগো ডেনিম শার্ট', 'Soft-washed indigo cotton denim shirt for everyday wear.', 'প্রতিদিনের পরার জন্য নরম ইন্ডিগো ডেনিম শার্ট।', 195000, NULL, 105000, '["https://images.unsplash.com/photo-1596755094514-f87e34085b2c?w=800"]'::jsonb, TRUE),
  ('prod-5', 'kids-handloom-set', 'cat-kids-cotton', 'Kids Handloom Cotton Set', 'শিশুদের তাঁত সুতি সেট', 'Ultra-soft handloom cotton kurta set for kids.', 'শিশুদের জন্য আরামদায়ক তাঁত সুতি সেট।', 145000, 125000, 80000, '["https://images.unsplash.com/photo-1519238263530-99bdd11df2ea?w=800"]'::jsonb, TRUE),
  ('prod-6', 'muslin-nakshi-saree', 'cat-saree', 'Muslin Nakshi Saree', 'মসলিন নকশি শাড়ি', 'Lightweight muslin saree with hand-stitched nakshi border.', 'হালকা মসলিন শাড়ি ও হাতে সেলাই নকশি পাড়।', 520000, 470000, 290000, '["https://images.unsplash.com/photo-1610030469983-98e550d6193c?w=800"]'::jsonb, TRUE),
  ('prod-7', 'linen-summer-kurti', 'cat-kurti', 'Linen Summer Kurti', 'লিনেন সামার কুর্তি', 'Relaxed-fit breathable linen kurti for warm weather.', 'গরমের জন্য আরামদায়ক লিনেন কুর্তি।', 210000, 185000, 115000, '["https://images.unsplash.com/photo-1583391733956-6c78276477e2?w=800"]'::jsonb, TRUE),
  ('prod-8', 'cotton-chikankari-panjabi', 'cat-panjabi', 'Cotton Chikankari Panjabi', 'সুতি চিকনকারি পাঞ্জাবি', 'Fine cotton panjabi with tonal chikankari work.', 'সূক্ষ্ম সুতি কাপড়ে চিকনকারি কাজের পাঞ্জাবি।', 310000, NULL, 175000, '["https://images.unsplash.com/photo-1597983073493-88cd35cf93b0?w=800"]'::jsonb, TRUE),
  ('prod-9', 'handwoven-cotton-stole', 'cat-acc', 'Handwoven Cotton Stole', 'হাতে বোনা সুতি ওড়না', 'Versatile handloom cotton stole with tassel edges.', 'ট্যাসেল পাড়সহ হাতে বোনা সুতি ওড়না।', 95000, 80000, 45000, '["https://images.unsplash.com/photo-1601924994987-69e26d50dc26?w=800"]'::jsonb, TRUE),
  ('prod-10', 'jute-craft-tote', 'cat-acc', 'Jute Craft Tote Bag', 'পাটের কারুশিল্প টোট ব্যাগ', 'Eco-friendly Bangladeshi golden jute tote with cotton lining.', 'পরিবেশবান্ধব সোনালী পাটের তৈরি টোট ব্যাগ।', 120000, NULL, 60000, '["https://images.unsplash.com/photo-1590874103328-eac38a683ce7?w=800"]'::jsonb, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO product_variants (id, product_id, sku, color, size, price_poisha, sale_price_poisha, cost_poisha) VALUES
  ('var-1', 'prod-1', 'ALP-SAR-RED-OS', 'Crimson Red', 'Free Size', 450000, 390000, 250000),
  ('var-2', 'prod-2', 'ALP-KUR-TEL-M', 'Teal', 'M', 240000, NULL, 130000),
  ('var-3', 'prod-2', 'ALP-KUR-TEL-L', 'Teal', 'L', 240000, NULL, 130000),
  ('var-4', 'prod-3', 'ALP-PNJ-IVR-M', 'Ivory', 'M', 380000, 340000, 210000),
  ('var-5', 'prod-3', 'ALP-PNJ-IVR-L', 'Ivory', 'L', 380000, 340000, 210000),
  ('var-6', 'prod-4', 'ALP-SHT-IND-M', 'Indigo', 'M', 195000, NULL, 105000),
  ('var-7', 'prod-5', 'ALP-KID-YLW-6Y', 'Mustard', '6Y', 145000, 125000, 80000),
  ('var-8', 'prod-6', 'ALP-SAR-GLD-OS', 'Champagne Gold', 'Free Size', 520000, 470000, 290000),
  ('var-9', 'prod-7', 'ALP-KUR-SAG-M', 'Sage', 'M', 210000, 185000, 115000),
  ('var-10', 'prod-8', 'ALP-PNJ-WHT-L', 'Off-White', 'L', 310000, NULL, 175000),
  ('var-11', 'prod-9', 'ALP-ACC-TER-OS', 'Terracotta', 'Free Size', 95000, 80000, 45000),
  ('var-12', 'prod-10', 'ALP-ACC-JUT-OS', 'Natural Jute', 'Free Size', 120000, NULL, 60000)
ON CONFLICT (id) DO NOTHING;

INSERT INTO inventory (id, variant_id, sku, outlet_id, on_hand, reserved) VALUES
  ('inv-1', 'var-1', 'ALP-SAR-RED-OS', 'out-dhn', 18, 0),
  ('inv-2', 'var-2', 'ALP-KUR-TEL-M', 'out-dhn', 25, 0),
  ('inv-3', 'var-3', 'ALP-KUR-TEL-L', 'out-ban', 14, 0),
  ('inv-4', 'var-4', 'ALP-PNJ-IVR-M', 'out-dhn', 20, 0),
  ('inv-5', 'var-5', 'ALP-PNJ-IVR-L', 'out-ctg', 12, 0),
  ('inv-6', 'var-6', 'ALP-SHT-IND-M', 'out-ban', 30, 0),
  ('inv-7', 'var-7', 'ALP-KID-YLW-6Y', 'out-dhn', 16, 0),
  ('inv-8', 'var-8', 'ALP-SAR-GLD-OS', 'out-dhn', 10, 0),
  ('inv-9', 'var-9', 'ALP-KUR-SAG-M', 'out-ban', 22, 0),
  ('inv-10', 'var-10', 'ALP-PNJ-WHT-L', 'out-dhn', 15, 0),
  ('inv-11', 'var-11', 'ALP-ACC-TER-OS', 'out-ctg', 35, 0),
  ('inv-12', 'var-12', 'ALP-ACC-JUT-OS', 'out-dhn', 28, 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO coupons (id, code, discount_type, value, min_order_poisha, max_discount_poisha, is_active) VALUES
  ('coup-1', 'ALPONA10', 'PERCENT', 10, 150000, 50000, TRUE),
  ('coup-2', 'EID500', 'FIXED', 50000, 300000, NULL, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO platform_settings (key, value) VALUES
  ('store', '{"brandName":"Alpona","currency":"BDT","vatRateBps":750,"supportPhone":"+8801711000000"}'::jsonb)
ON CONFLICT (key) DO NOTHING;

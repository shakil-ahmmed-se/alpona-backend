import 'dotenv/config';
import { getPgPool } from './postgres.config';

const CATEGORIES = [
  {
    id: 'cat-panjabi',
    slug: 'panjabi',
    nameEn: 'Panjabi',
    nameBn: 'পাঞ্জাবি',
    parentId: null,
  },
  {
    id: 'cat-saree',
    slug: 'saree',
    nameEn: 'Saree',
    nameBn: 'শাড়ি',
    parentId: null,
  },
  {
    id: 'cat-kurti',
    slug: 'kurti',
    nameEn: 'Kurti',
    nameBn: 'কুর্তি',
    parentId: null,
  },
  {
    id: 'cat-shirt',
    slug: 'shirt',
    nameEn: 'Casual Shirt',
    nameBn: 'ক্যাজুয়াল শার্ট',
    parentId: null,
  },
  {
    id: 'cat-fatua',
    slug: 'fatua',
    nameEn: 'Fatua',
    nameBn: 'ফতুয়া',
    parentId: 'cat-panjabi',
  },
  {
    id: 'cat-jamdani',
    slug: 'jamdani',
    nameEn: 'Jamdani',
    nameBn: 'জামদানি',
    parentId: 'cat-saree',
  },
  {
    id: 'cat-kamiz',
    slug: 'salwar-kamiz',
    nameEn: 'Salwar Kamiz',
    nameBn: 'সালোয়ার কামিজ',
    parentId: null,
  },
  {
    id: 'cat-shawl',
    slug: 'shawl',
    nameEn: 'Winter Shawl',
    nameBn: 'শীতের শাল',
    parentId: null,
  },
  {
    id: 'cat-bag',
    slug: 'jute-bag',
    nameEn: 'Jute & Craft Bags',
    nameBn: 'পাট ও হস্তশিল্প ব্যাগ',
    parentId: null,
  },
  {
    id: 'cat-kids',
    slug: 'kids-wear',
    nameEn: 'Kids Wear',
    nameBn: 'ছোটদের পোশাক',
    parentId: null,
  },
];

const FABRICS = ['Cotton', 'Muslin', 'Silk', 'Linen', 'Khadi', 'Jamdani'];
const COLORS = [
  { name: 'Navy', hex: '#1B2A4A' },
  { name: 'Crimson', hex: '#B22234' },
  { name: 'Natural Jute', hex: '#C8B08A' },
  { name: 'Olive', hex: '#556B2F' },
  { name: 'Charcoal', hex: '#36454F' },
];
const SIZES = ['S', 'M', 'L', 'XL'];
const OUTLETS = ['out-dhanmondi', 'out-gulshan', 'out-ctg'];
const ZONES = ['zone-dhaka', 'zone-suburb', 'zone-outside'];
const ORDER_STATUSES = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PACKED',
  'DISPATCHED',
  'DELIVERED',
  'CANCELLED',
];
const CHANNELS = ['WEB', 'POS', 'SOCIAL'];
const PAYMENT_METHODS = ['COD', 'BKASH', 'SSLCOMMERZ'];

async function main() {
  const pool = getPgPool();
  console.log('Seeding bulk data (50+ per section)...');

  for (const cat of CATEGORIES) {
    await pool.query(
      `INSERT INTO categories (id, slug, name_en, name_bn, parent_id, is_active)
       VALUES ($1, $2, $3, $4, $5, TRUE) ON CONFLICT (id) DO NOTHING`,
      [cat.id, cat.slug, cat.nameEn, cat.nameBn, cat.parentId],
    );
  }

  const productIds: string[] = [];
  const variantRows: {
    id: string;
    productId: string;
    sku: string;
    price: number;
  }[] = [];

  for (let i = 3; i <= 55; i++) {
    const cat = CATEGORIES[i % CATEGORIES.length];
    const fabric = FABRICS[i % FABRICS.length];
    const id = `prod-${i}`;
    const slug = `${cat.slug}-${fabric.toLowerCase()}-edition-${i}`;
    const basePrice = 150000 + (i % 15) * 25000;
    const salePrice = i % 3 === 0 ? basePrice - 20000 : null;
    const costPrice = Math.floor(basePrice * 0.55);

    await pool.query(
      `INSERT INTO products (id, slug, category_id, name_en, name_bn, description_en, description_bn, base_price_poisha, sale_price_poisha, cost_poisha, brand, fabric, tags, images, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Alpona', $11, $12::jsonb, $13::jsonb, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [
        id,
        slug,
        cat.id,
        `${fabric} ${cat.nameEn} #${i}`,
        `${cat.nameBn} কালেকশন #${i}`,
        `Handcrafted ${fabric.toLowerCase()} ${cat.nameEn.toLowerCase()} designed for comfort and everyday elegance.`,
        `আরামদায়ক ${cat.nameBn} ডিজাইন #${i}।`,
        basePrice,
        salePrice,
        costPrice,
        fabric,
        JSON.stringify([
          cat.slug,
          fabric.toLowerCase(),
          i % 2 === 0 ? 'festive' : 'everyday',
        ]),
        JSON.stringify([`https://picsum.photos/seed/${slug}/800/1000`]),
      ],
    );
    productIds.push(id);

    const color = COLORS[i % COLORS.length];
    for (let s = 0; s < 3; s++) {
      const size = SIZES[(i + s) % SIZES.length];
      const varId = `var-${i}-${s + 1}`;
      const sku = `${cat.slug.slice(0, 3).toUpperCase()}-${i}-${size}`;
      await pool.query(
        `INSERT INTO product_variants (id, product_id, sku, color, color_hex, size, price_poisha, sale_price_poisha, cost_poisha, image_url)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL)
         ON CONFLICT (id) DO NOTHING`,
        [
          varId,
          id,
          sku,
          color.name,
          color.hex,
          size,
          basePrice,
          salePrice,
          costPrice,
        ],
      );
      variantRows.push({
        id: varId,
        productId: id,
        sku,
        price: salePrice ?? basePrice,
      });

      for (const outletId of OUTLETS) {
        const invId = `inv-${varId}-${outletId}`;
        await pool.query(
          `INSERT INTO inventory (id, variant_id, sku, outlet_id, on_hand, reserved)
           VALUES ($1, $2, $3, $4, $5, 0)
           ON CONFLICT (id) DO NOTHING`,
          [invId, varId, sku, outletId, 10 + ((i + s) % 30)],
        );
      }
    }
  }

  for (let i = 2; i <= 55; i++) {
    const custId = `cust-${i}`;
    const phone = `0171${String(1000000 + i).slice(1)}`;
    await pool.query(
      `INSERT INTO customers (id, user_id, name, phone, email, tags, notes, cod_risk_score, is_blocked, total_orders, total_spent_poisha)
       VALUES ($1, NULL, $2, $3, $4, '["regular"]'::jsonb, NULL, $5, FALSE, 1, $6)
       ON CONFLICT (id) DO NOTHING`,
      [
        custId,
        `Customer ${i}`,
        phone,
        `customer${i}@example.com`,
        i % 10,
        200000 + i * 1000,
      ],
    );
  }

  for (let i = 1; i <= 55; i++) {
    const ordId = `ord-${i}`;
    const ordNum = `ALP-2026-${String(1000 + i)}`;
    const custId = `cust-${(i % 54) + 1}`;
    const outletId = OUTLETS[i % OUTLETS.length];
    const zoneId = ZONES[i % ZONES.length];
    const status = ORDER_STATUSES[i % ORDER_STATUSES.length];
    const channel = CHANNELS[i % CHANNELS.length];
    const paymentMethod = PAYMENT_METHODS[i % PAYMENT_METHODS.length];
    const variant = variantRows[i % variantRows.length];
    const subtotal = variant.price;
    const deliveryFee = 6000;
    const vat = Math.round(subtotal * 0.075);
    const total = subtotal + deliveryFee + vat;

    await pool.query(
      `INSERT INTO orders (id, order_number, customer_id, customer_name, customer_phone, shipping_address, delivery_zone_id, outlet_id, channel, status, payment_method, payment_status, subtotal_poisha, discount_poisha, delivery_fee_poisha, vat_poisha, grand_total_poisha)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, 0, $14, $15, $16)
       ON CONFLICT (id) DO NOTHING`,
      [
        ordId,
        ordNum,
        custId,
        `Customer ${(i % 54) + 1}`,
        `0171${String(1000000 + (i % 54) + 1).slice(1)}`,
        JSON.stringify({
          addressLine: `House ${i}, Road ${(i % 20) + 1}`,
          city: 'Dhaka',
          division: 'Dhaka',
        }),
        zoneId,
        outletId,
        channel,
        status,
        paymentMethod,
        status === 'DELIVERED' ? 'PAID' : 'UNPAID',
        subtotal,
        deliveryFee,
        vat,
        total,
      ],
    );

    await pool.query(
      `INSERT INTO order_items (id, order_id, product_id, variant_id, sku, product_name_en, color, size, quantity, unit_price_poisha, line_total_poisha)
       VALUES ($1, $2, $3, $4, $5, $6, 'Navy', 'M', 1, $7, $7)
       ON CONFLICT (id) DO NOTHING`,
      [
        `oi-${i}`,
        ordId,
        variant.productId,
        variant.id,
        variant.sku,
        `Product ${variant.productId}`,
        variant.price,
      ],
    );
  }

  for (let i = 1; i <= 55; i++) {
    const prodId = productIds[i % productIds.length];
    await pool.query(
      `INSERT INTO reviews (id, product_id, customer_id, customer_name, rating, comment)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING`,
      [
        `rev-${i}`,
        prodId,
        `cust-${(i % 54) + 1}`,
        `Reviewer ${i}`,
        4 + (i % 2),
        `Great fabric quality and comfortable fit (#${i}).`,
      ],
    );

    const variant = variantRows[i % variantRows.length];
    await pool.query(
      `INSERT INTO stock_movements (id, variant_id, sku, outlet_id, delta, reason, actor_id)
       VALUES ($1, $2, $3, $4, 15, 'RESTOCK', 'usr-admin')
       ON CONFLICT (id) DO NOTHING`,
      [`mov-${i}`, variant.id, variant.sku, OUTLETS[i % OUTLETS.length]],
    );

    await pool.query(
      `INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, details)
       VALUES ($1, 'usr-admin', 'SEED_BULK', 'product', $2, '{}'::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [`aud-${i}`, prodId],
    );
  }

  console.log(
    'Bulk seed completed: 10 categories, 55 products, 165+ variants, 55 customers, 55 orders, 55 reviews, 55 stock movements, 55 audit logs.',
  );
  await pool.end();
}

main().catch((err) => {
  console.error('Bulk seed failed:', err);
  process.exit(1);
});

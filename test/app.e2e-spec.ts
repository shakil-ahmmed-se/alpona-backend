import 'dotenv/config';
import {
  createHmac,
  createSign,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from './../src/app.module';
import { DatabaseService } from './../src/db/database.service';
import { OrdersService } from './../src/modules/orders/orders.service';

describe('Alpona E-Commerce API (e2e)', () => {
  let app: INestApplication;
  let db: DatabaseService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();

    // Start from the canonical Postgres seed every run.
    db = app.get(DatabaseService);
    await db.resetForTests();
  });

  afterAll(async () => {
    // Leave the database on the canonical seed after the suite finishes.
    if (db) await db.resetForTests();
    await app.close();
  });

  it('GET /api/v1/products returns catalog without costPoisha', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/products')
      .expect(200);

    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data[0].costPoisha).toBeUndefined();
    expect(res.body.data[0].variants[0].costPoisha).toBeUndefined();
  });

  it('POST /api/v1/auth/login & RBAC enforcement', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'customer@example.com', password: 'wrong' })
      .expect(401);

    expect(loginRes.body.message).toBeDefined();

    const custLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'rahim@example.com', password: 'Customer@1234' })
      .expect(201);

    const custToken = custLogin.body.accessToken;
    expect(custToken).toBeDefined();

    await request(app.getHttpServer())
      .get('/api/v1/staff')
      .set('Authorization', `Bearer ${custToken}`)
      .expect(403);

    const adminLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'admin@alpona.com', password: 'Admin@1234' })
      .expect(201);
    expect(adminLogin.body.user.role).toBe('admin');

    const salesLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'sales@alpona.com', password: 'Sales@1234' })
      .expect(201);
    const salesToken = salesLogin.body.accessToken;
    // Sales has customer:read (unified 33-key vocabulary) but cannot manage settings.
    await request(app.getHttpServer())
      .get('/api/v1/customers')
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/staff')
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(403);
  });

  it('POST /api/v1/checkout (idempotent) + /payments/verify', async () => {
    const idempKey = 'test-idemp-key-001';
    const payload = {
      outletId: 'out-dhanmondi',
      items: [{ sku: 'PAN-JAM-NVY-M', quantity: 2 }],
      paymentMethod: 'BKASH',
      deliveryZoneId: 'zone-dhaka',
      shippingAddress: {
        name: 'Test Buyer',
        phone: '+8801712345678',
        division: 'Dhaka',
        district: 'Dhaka',
        upazila: 'Dhanmondi',
        streetAddress: 'House 10, Road 5',
      },
    };

    const res1 = await request(app.getHttpServer())
      .post('/api/v1/checkout')
      .set('Idempotency-Key', idempKey)
      .send(payload)
      .expect(201);

    const res2 = await request(app.getHttpServer())
      .post('/api/v1/checkout')
      .set('Idempotency-Key', idempKey)
      .send(payload)
      .expect(201);

    expect(res1.body.order.id).toBe(res2.body.order.id);
    expect(res1.body.paymentAttempt.id).toBeDefined();

    const persisted = await db.one(
      'SELECT key FROM idempotency_keys WHERE key = $1',
      [idempKey],
    );
    expect(persisted?.key).toBe(idempKey);

    const verify = await request(app.getHttpServer())
      .post('/api/v1/payments/verify')
      .send({
        paymentAttemptId: res1.body.paymentAttempt.id,
        trxId: 'TRX-BKASH-99999',
        amountPoisha: res1.body.order.grandTotalPoisha,
      })
      .expect(201);
    expect(verify.body.status).toBe('PAID');
    expect(verify.body.order.status).toBe('CONFIRMED');

    const orderRow = await db.one(
      'SELECT status, payment_status FROM orders WHERE id = $1',
      [res1.body.order.id],
    );
    expect(orderRow.status).toBe('CONFIRMED');
    expect(orderRow.payment_status).toBe('PAID');
  });

  it('validates checkout DTOs and supports free pickup zone in cart validation', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/checkout')
      .send({ outletId: 'out-dhanmondi', items: [], paymentMethod: 'BKASH' })
      .expect(400);

    const cartRes = await request(app.getHttpServer())
      .post('/api/v1/cart/validate')
      .send({
        outletId: 'out-dhanmondi',
        items: [{ sku: 'PAN-JAM-NVY-M', quantity: 1 }],
        deliveryZoneId: 'zone-pickup',
      })
      .expect(201);
    expect(cartRes.body.deliveryFeePoisha).toBe(0);
    expect(cartRes.body.grandTotalPoisha).toBeGreaterThan(0);
  });

  it('completes the server-side Google OAuth flow and blocks staff accounts', async () => {
    const envKeys = [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REDIRECT_URI',
    ] as const;
    const previousEnv = Object.fromEntries(
      envKeys.map((key) => [key, process.env[key]]),
    ) as Record<(typeof envKeys)[number], string | undefined>;

    process.env.GOOGLE_CLIENT_ID = 'e2e-google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'e2e-google-client-secret';
    delete process.env.GOOGLE_REDIRECT_URI;

    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const jwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid: 'e2e-kid',
      alg: 'RS256',
      use: 'sig',
    };
    const signIdToken = (
      claims: Record<string, unknown>,
      key: KeyObject = privateKey,
    ) => {
      const encode = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString('base64url');
      const signingInput = `${encode({
        alg: 'RS256',
        typ: 'JWT',
        kid: 'e2e-kid',
      })}.${encode(claims)}`;
      const signer = createSign('RSA-SHA256');
      signer.update(signingInput);
      return `${signingInput}.${signer.sign(key).toString('base64url')}`;
    };
    const makeClaims = (
      nonce: string,
      overrides: Record<string, unknown> = {},
    ) => {
      const nowSeconds = Math.floor(Date.now() / 1000);
      return {
        iss: 'https://accounts.google.com',
        aud: 'e2e-google-client-id',
        sub: 'google-sub-e2e-buyer',
        email: 'google.buyer@example.com',
        email_verified: true,
        name: 'Google Buyer',
        nonce,
        iat: nowSeconds,
        exp: nowSeconds + 3600,
        ...overrides,
      };
    };

    let nextIdToken = '';
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (url === 'https://oauth2.googleapis.com/token') {
            expect(String(init?.body)).toContain('code=valid-google-code');
            expect(String(init?.body)).toContain(
              'client_secret=e2e-google-client-secret',
            );
            return new Response(
              JSON.stringify({
                id_token: nextIdToken,
                access_token: 'google-access-token',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
            return new Response(JSON.stringify({ keys: [jwk] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          throw new Error(`Unexpected fetch during Google OAuth test: ${url}`);
        },
      );

    try {
      // 1. Start: redirects to Google with PKCE + state stored server-side.
      const start = await request(app.getHttpServer())
        .get('/api/v1/auth/google/start')
        .expect(302);
      const authorizeUrl = new URL(start.headers.location);
      expect(authorizeUrl.origin + authorizeUrl.pathname).toBe(
        'https://accounts.google.com/o/oauth2/v2/auth',
      );
      expect(authorizeUrl.searchParams.get('client_id')).toBe(
        'e2e-google-client-id',
      );
      expect(authorizeUrl.searchParams.get('response_type')).toBe('code');
      expect(authorizeUrl.searchParams.get('scope')).toContain('openid');
      expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe(
        'S256',
      );
      expect(authorizeUrl.searchParams.get('redirect_uri')).toMatch(
        /\/api\/v1\/auth\/google\/callback$/,
      );
      const state = authorizeUrl.searchParams.get('state') as string;
      const stateRow = await db.one(
        'SELECT * FROM oauth_states WHERE state = $1',
        [state],
      );
      expect(stateRow).toBeDefined();
      expect(stateRow.code_verifier).toBeTruthy();
      expect(stateRow.nonce).toBe(authorizeUrl.searchParams.get('nonce'));

      // 2. Callback: exchanges code, verifies id_token, redirects to SPA with one-time code.
      nextIdToken = signIdToken(makeClaims(stateRow.nonce));
      const callback = await request(app.getHttpServer())
        .get('/api/v1/auth/google/callback')
        .query({ code: 'valid-google-code', state })
        .expect(302);
      const frontendRedirect = new URL(callback.headers.location);
      expect(frontendRedirect.pathname).toBe('/auth');
      expect(frontendRedirect.searchParams.get('google_error')).toBeNull();
      const oneTimeCode = frontendRedirect.searchParams.get('google_code');
      expect(oneTimeCode).toBeTruthy();
      const stateAfter = await db.one(
        'SELECT * FROM oauth_states WHERE state = $1',
        [state],
      );
      expect(stateAfter).toBeUndefined();

      // 3. Exchange one-time code for the app JWT; replay must fail.
      const exchanged = await request(app.getHttpServer())
        .post('/api/v1/auth/google/exchange')
        .send({ code: oneTimeCode })
        .expect(201);
      expect(exchanged.body.accessToken).toBeDefined();
      expect(exchanged.body.user.email).toBe('google.buyer@example.com');
      expect(exchanged.body.user.role).toBe('customer');
      const createdUser = await db.one(
        'SELECT * FROM users WHERE LOWER(email) = LOWER($1)',
        ['google.buyer@example.com'],
      );
      expect(createdUser.google_sub).toBe('google-sub-e2e-buyer');
      const createdCustomer = await db.one(
        'SELECT * FROM customers WHERE user_id = $1',
        [createdUser.id],
      );
      expect(createdCustomer).toBeDefined();

      await request(app.getHttpServer())
        .post('/api/v1/auth/google/exchange')
        .send({ code: oneTimeCode })
        .expect(401);

      // 4. Staff emails are refused through Google login.
      const staffStart = await request(app.getHttpServer())
        .get('/api/v1/auth/google/start')
        .expect(302);
      const staffAuthorizeUrl = new URL(staffStart.headers.location);
      const staffState = staffAuthorizeUrl.searchParams.get('state') as string;
      const staffStateRow = await db.one(
        'SELECT * FROM oauth_states WHERE state = $1',
        [staffState],
      );
      nextIdToken = signIdToken(
        makeClaims(staffStateRow.nonce, {
          sub: 'google-sub-e2e-staff',
          email: 'admin@alpona.com',
          name: 'System Admin',
        }),
      );
      const staffCallback = await request(app.getHttpServer())
        .get('/api/v1/auth/google/callback')
        .query({ code: 'valid-google-code', state: staffState })
        .expect(302);
      const staffRedirect = new URL(staffCallback.headers.location);
      expect(staffRedirect.searchParams.get('google_error')).toBe(
        'staff_not_allowed',
      );
    } finally {
      fetchSpy.mockRestore();
      for (const key of envKeys) {
        const value = previousEnv[key];
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it('expires unpaid online orders and releases their reserved stock', async () => {
    const ordersService = app.get(OrdersService);
    const stockBefore = await db.one(
      'SELECT reserved FROM inventory WHERE variant_id = $1 AND outlet_id = $2',
      ['var-1', 'out-dhanmondi'],
    );
    const reservedBefore = Number(stockBefore.reserved);

    const checkoutRes = await request(app.getHttpServer())
      .post('/api/v1/checkout')
      .send({
        outletId: 'out-dhanmondi',
        items: [{ sku: 'PAN-JAM-NVY-M', quantity: 1 }],
        paymentMethod: 'BKASH',
        deliveryZoneId: 'zone-dhaka',
        shippingAddress: {
          name: 'Expiry Test',
          phone: '01712345678',
          division: 'Dhaka',
          district: 'Dhaka',
          upazila: 'Dhanmondi',
          streetAddress: 'House 1, Road 1',
        },
      })
      .expect(201);
    const orderId = checkoutRes.body.order.id as string;

    const stockAfterCheckout = await db.one(
      'SELECT reserved FROM inventory WHERE variant_id = $1 AND outlet_id = $2',
      ['var-1', 'out-dhanmondi'],
    );
    expect(Number(stockAfterCheckout.reserved)).toBe(reservedBefore + 1);

    const reservation = await db.one(
      "SELECT * FROM stock_reservations WHERE order_id = $1 AND status = 'ACTIVE'",
      [orderId],
    );
    expect(reservation).toBeDefined();
    await db.query(
      'UPDATE stock_reservations SET expires_at = $1 WHERE id = $2',
      [Date.now() - 1000, reservation.id],
    );

    const sweep = await ordersService.expireStaleReservations();
    expect(sweep.expiredOrders).toBeGreaterThanOrEqual(1);

    const order = await db.one('SELECT * FROM orders WHERE id = $1', [orderId]);
    expect(order.status).toBe('CANCELLED');
    expect(order.payment_status).toBe('EXPIRED');

    const reservationAfter = await db.one(
      'SELECT status FROM stock_reservations WHERE id = $1',
      [reservation.id],
    );
    expect(reservationAfter.status).toBe('EXPIRED');

    const stockAfterSweep = await db.one(
      'SELECT reserved FROM inventory WHERE variant_id = $1 AND outlet_id = $2',
      ['var-1', 'out-dhanmondi'],
    );
    expect(Number(stockAfterSweep.reserved)).toBe(reservedBefore);
  });

  it('contact messages: validates public submissions, persists them, and enforces branch-scoped inbox access', async () => {
    const server = app.getHttpServer();
    const login = async (email: string, password: string) => {
      const res = await request(server)
        .post('/api/v1/auth/login')
        .send({ emailOrPhone: email, password })
        .expect(201);
      return res.body.accessToken as string;
    };
    const adminToken = await login('admin@alpona.com', 'Admin@1234');
    const managerToken = await login('manager@alpona.com', 'Manager@1234');
    const salesToken = await login('sales@alpona.com', 'Sales@1234');
    const customerToken = await login('rahim@example.com', 'Customer@1234');

    const payload = {
      name: 'Nusrat Rahman',
      email: 'nusrat@example.com',
      phone: '01712345678',
      subject: 'Kurti size exchange',
      message:
        'I would like to exchange a kurti purchased at the Dhanmondi outlet.',
      branchId: 'out-dhanmondi',
    };

    // Validation & whitelist enforcement (each attempt uses a fresh client IP
    // so the submission rate limit does not interfere with the assertions).
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.1')
      .send({ ...payload, email: 'not-an-email' })
      .expect(400);
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.2')
      .send({ ...payload, phone: '12345' })
      .expect(400);
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.3')
      .send({ ...payload, name: '' })
      .expect(400);
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.4')
      .send({ ...payload, message: 'short' })
      .expect(400);
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.5')
      .send({ ...payload, branchId: 'out-missing' })
      .expect(400);
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.6')
      .send({ ...payload, isAdmin: true })
      .expect(400);
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.7')
      .send({ ...payload, subject: 'x' })
      .expect(400);

    const dhanmondi = await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.11')
      .send(payload)
      .expect(201);
    expect(dhanmondi.body.id).toMatch(/^msg-/);
    expect(dhanmondi.body.status).toBe('NEW');
    expect(dhanmondi.body.createdAt).toBeDefined();
    expect(dhanmondi.body.adminNotes).toBeUndefined();
    expect(dhanmondi.body.assignedTo).toBeUndefined();

    // Accidental double submission of the same message is rejected, not duplicated.
    await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.12')
      .send(payload)
      .expect(409);

    const ctg = await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.13')
      .send({
        ...payload,
        email: 'ctg.buyer@example.com',
        subject: 'Chattogram pickup',
        message:
          'Can I collect my online order from the Chattogram GEC outlet?',
        branchId: 'out-ctg',
      })
      .expect(201);

    const globalMsg = await request(server)
      .post('/api/v1/contact-messages')
      .set('X-Forwarded-For', '10.9.0.14')
      .send({
        name: 'Online Buyer',
        email: 'online.buyer@example.com',
        phone: '+8801812345678',
        subject: 'Online order question',
        message:
          'Does the jamdani panjabi have a matching fabric swatch available?',
      })
      .expect(201);

    const stored = await db.rows(
      'SELECT * FROM contact_messages WHERE id = ANY($1::text[])',
      [[dhanmondi.body.id, ctg.body.id, globalMsg.body.id]],
    );
    expect(stored).toHaveLength(3);
    expect(stored.find((r) => r.id === dhanmondi.body.id).branch_id).toBe(
      'out-dhanmondi',
    );
    expect(stored.find((r) => r.id === globalMsg.body.id).branch_id).toBeNull();

    // Public users cannot read the inbox.
    await request(server).get('/api/v1/contact-messages').expect(401);
    await request(server)
      .get(`/api/v1/contact-messages/${dhanmondi.body.id}`)
      .expect(401);
    await request(server)
      .get('/api/v1/contact-messages')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(403);
    await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/status`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ status: 'RESOLVED' })
      .expect(403);

    // Sales and branch managers only see their own branch.
    const salesList = await request(server)
      .get('/api/v1/contact-messages')
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(200);
    expect(salesList.body.total).toBe(1);
    expect(salesList.body.items[0].id).toBe(dhanmondi.body.id);
    expect(salesList.body.items[0].branchNameEn).toBe('Dhanmondi Flagship');
    expect(salesList.body.summary).toEqual({
      total: 1,
      new: 1,
      inProgress: 0,
      resolved: 0,
      closed: 0,
    });

    await request(server)
      .get(`/api/v1/contact-messages/${ctg.body.id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(403);
    await request(server)
      .get(`/api/v1/contact-messages/${globalMsg.body.id}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(403);
    await request(server)
      .get('/api/v1/contact-messages?branchId=out-ctg')
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(403);
    await request(server)
      .get('/api/v1/contact-messages?branchId=UNASSIGNED')
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(403);
    await request(server)
      .get(`/api/v1/contact-messages/${ctg.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // Admin sees every branch plus unassigned messages, with search/filter/pagination.
    const adminAll = await request(server)
      .get('/api/v1/contact-messages')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminAll.body.total).toBe(3);
    expect(adminAll.body.summary.total).toBe(3);
    expect(adminAll.body.summary.new).toBe(3);

    const adminCtg = await request(server)
      .get('/api/v1/contact-messages?branchId=out-ctg')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminCtg.body.total).toBe(1);
    expect(adminCtg.body.items[0].id).toBe(ctg.body.id);

    const adminUnassigned = await request(server)
      .get('/api/v1/contact-messages?branchId=UNASSIGNED')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminUnassigned.body.total).toBe(1);
    expect(adminUnassigned.body.items[0].branchId).toBeNull();

    const adminSearch = await request(server)
      .get('/api/v1/contact-messages?query=chattogram')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminSearch.body.total).toBe(1);

    const adminPage = await request(server)
      .get('/api/v1/contact-messages?page=1&pageSize=2')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminPage.body.items).toHaveLength(2);
    expect(adminPage.body.totalPages).toBe(2);
    expect(adminPage.body.page).toBe(1);

    await request(server)
      .get('/api/v1/contact-messages?from=not-a-date')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
    await request(server)
      .get('/api/v1/contact-messages?status=UNKNOWN')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);

    // Status updates, internal notes and assignment.
    const inProgress = await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/status`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ status: 'IN_PROGRESS' })
      .expect(200);
    expect(inProgress.body.status).toBe('IN_PROGRESS');
    expect(inProgress.body.updatedAt).toBeDefined();

    await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/status`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ status: 'NOT_A_STATUS' })
      .expect(400);

    const notes = await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/notes`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ adminNotes: 'Called customer; exchange approved for Saturday.' })
      .expect(200);
    expect(notes.body.adminNotes).toBe(
      'Called customer; exchange approved for Saturday.',
    );

    // Sales cannot assign; managers can assign within their branch scope.
    await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/assign`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ assignedTo: 'usr-sales' })
      .expect(403);

    const assigned = await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/assign`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ assignedTo: 'usr-sales' })
      .expect(200);
    expect(assigned.body.assignedTo).toBe('usr-sales');
    expect(assigned.body.assignedToName).toBe('Sales Associate');

    // Assigning to staff outside the message's branch is rejected.
    await request(server)
      .patch(`/api/v1/contact-messages/${ctg.body.id}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: 'usr-manager' })
      .expect(400);
    await request(server)
      .patch(`/api/v1/contact-messages/${ctg.body.id}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: 'usr-customer' })
      .expect(400);
    await request(server)
      .patch(`/api/v1/contact-messages/${dhanmondi.body.id}/assign`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ assignedTo: null })
      .expect(200);

    // An admin can route a global (unbranched) message to a branch manager;
    // the assignee can then work it, while other branches still cannot see it.
    const routed = await request(server)
      .patch(`/api/v1/contact-messages/${globalMsg.body.id}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: 'usr-manager' })
      .expect(200);
    expect(routed.body.assignedTo).toBe('usr-manager');
    const managerList = await request(server)
      .get('/api/v1/contact-messages')
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(200);
    expect(managerList.body.total).toBe(2);
    await request(server)
      .get(`/api/v1/contact-messages/${globalMsg.body.id}`)
      .set('Authorization', `Bearer ${salesToken}`)
      .expect(403);

    // The stored admin notes never leak through the public submission response.
    const auditRows = await db.rows(
      "SELECT action FROM audit_logs WHERE resource = 'contact_message' AND resource_id = $1",
      [dhanmondi.body.id],
    );
    expect(auditRows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'contact:status',
        'contact:notes',
        'contact:assign',
      ]),
    );
  });

  it('signs in admin, manager, sales and customer accounts with role-scoped RBAC', async () => {
    const server = app.getHttpServer();
    const accounts = [
      {
        role: 'admin',
        email: 'admin@alpona.com',
        password: 'Admin@1234',
        outlets: ['out-dhanmondi', 'out-gulshan', 'out-ctg'],
      },
      {
        role: 'manager',
        email: 'manager@alpona.com',
        password: 'Manager@1234',
        outlets: ['out-dhanmondi'],
      },
      {
        role: 'sales',
        email: 'sales@alpona.com',
        password: 'Sales@1234',
        outlets: ['out-dhanmondi'],
      },
      {
        role: 'customer',
        email: 'rahim@example.com',
        password: 'Customer@1234',
        outlets: [],
      },
    ] as const;
    const tokens: Record<string, string> = {};

    for (const [index, account] of accounts.entries()) {
      const login = await request(server)
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `10.77.0.${index + 1}`)
        .send({ emailOrPhone: account.email, password: account.password })
        .expect(201);
      expect(login.body.accessToken).toBeTruthy();
      expect(login.body.user).toMatchObject({
        email: account.email,
        role: account.role,
      });
      expect([...login.body.user.outletIds].sort()).toEqual(
        [...account.outlets].sort(),
      );
      tokens[account.role] = login.body.accessToken;

      const me = await request(server)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(200);
      expect(me.body).toMatchObject({
        email: account.email,
        role: account.role,
      });
    }

    // Email field alias and wrong-password rejection.
    await request(server)
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', '10.77.0.21')
      .send({ email: 'sales@alpona.com', password: 'Sales@1234' })
      .expect(201);
    await request(server)
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', '10.77.0.22')
      .send({ emailOrPhone: 'admin@alpona.com', password: 'not-the-password' })
      .expect(401);
    await request(server).get('/api/v1/auth/me').expect(401);

    // Staff directory is admin-only (settings:users:manage).
    const staffAccess: Record<string, number> = {
      admin: 200,
      manager: 403,
      sales: 403,
      customer: 403,
    };
    // Customers CRM is available to all three staff roles (customer:read).
    const customerAccess: Record<string, number> = {
      admin: 200,
      manager: 200,
      sales: 200,
      customer: 403,
    };
    // Contact inbox is branch-scoped staff-only (contact:read).
    const inboxAccess: Record<string, number> = {
      admin: 200,
      manager: 200,
      sales: 200,
      customer: 403,
    };

    for (const account of accounts) {
      const auth = `Bearer ${tokens[account.role]}`;
      await request(server)
        .get('/api/v1/staff')
        .set('Authorization', auth)
        .expect(staffAccess[account.role]);
      await request(server)
        .get('/api/v1/customers')
        .set('Authorization', auth)
        .expect(customerAccess[account.role]);
      await request(server)
        .get('/api/v1/contact-messages')
        .set('Authorization', auth)
        .expect(inboxAccess[account.role]);

      // Assignment is admin/manager only (contact:assign). Allowed roles pass
      // the permission gate and hit the 404 for the unknown message id.
      await request(server)
        .patch('/api/v1/contact-messages/msg-does-not-exist/assign')
        .set('Authorization', auth)
        .send({ assignedTo: 'usr-sales' })
        .expect(
          account.role === 'admin' || account.role === 'manager' ? 404 : 403,
        );

      // Status updates: staff roles reach the 404, customers are forbidden.
      await request(server)
        .patch('/api/v1/contact-messages/msg-does-not-exist/status')
        .set('Authorization', auth)
        .send({ status: 'IN_PROGRESS' })
        .expect(account.role === 'customer' ? 403 : 404);
    }

    // Only admin can look into another outlet's inbox (manager/sales are scoped to Dhanmondi).
    await request(server)
      .get('/api/v1/contact-messages?branchId=out-ctg')
      .set('Authorization', `Bearer ${tokens.admin}`)
      .expect(200);
    for (const role of ['manager', 'sales'] as const) {
      await request(server)
        .get('/api/v1/contact-messages?branchId=out-ctg')
        .set('Authorization', `Bearer ${tokens[role]}`)
        .expect(403);
    }

    await request(server)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${tokens.customer}`)
      .expect(201);
  });

  it('completes the server-side Facebook OAuth flow, links customers and blocks staff accounts', async () => {
    const envKeys = [
      'FACEBOOK_APP_ID',
      'FACEBOOK_APP_SECRET',
      'FACEBOOK_CALLBACK_URL',
      'FACEBOOK_GRAPH_VERSION',
    ] as const;
    const previousEnv = Object.fromEntries(
      envKeys.map((key) => [key, process.env[key]]),
    ) as Record<(typeof envKeys)[number], string | undefined>;

    process.env.FACEBOOK_APP_ID = 'e2e-facebook-app-id';
    process.env.FACEBOOK_APP_SECRET = 'e2e-facebook-app-secret';
    process.env.FACEBOOK_CALLBACK_URL =
      'http://localhost:4000/api/v1/auth/facebook/callback';
    delete process.env.FACEBOOK_GRAPH_VERSION;

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    let nextProfile: { id: string; name?: string; email?: string } = {
      id: 'fb-e2e-buyer',
      name: 'Facebook Buyer',
      email: 'facebook.buyer@example.com',
    };
    let tokenValid = true;
    let debugAppId = 'e2e-facebook-app-id';
    let tokenExchangeError: string | null = null;

    const expectedProof = createHmac('sha256', 'e2e-facebook-app-secret')
      .update('fb-e2e-access-token')
      .digest('hex');

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url,
          );
          if (
            url.origin === 'https://graph.facebook.com' &&
            url.pathname === '/v23.0/oauth/access_token'
          ) {
            if (tokenExchangeError) {
              return json(
                {
                  error: {
                    message: tokenExchangeError,
                    type: 'OAuthException',
                    code: 100,
                  },
                },
                400,
              );
            }
            expect(url.searchParams.get('code')).toBe('valid-facebook-code');
            expect(url.searchParams.get('client_id')).toBe(
              'e2e-facebook-app-id',
            );
            expect(url.searchParams.get('client_secret')).toBe(
              'e2e-facebook-app-secret',
            );
            expect(url.searchParams.get('redirect_uri')).toBe(
              'http://localhost:4000/api/v1/auth/facebook/callback',
            );
            return json({
              access_token: 'fb-e2e-access-token',
              token_type: 'bearer',
            });
          }
          if (
            url.origin === 'https://graph.facebook.com' &&
            url.pathname === '/v23.0/debug_token'
          ) {
            expect(url.searchParams.get('input_token')).toBe(
              'fb-e2e-access-token',
            );
            expect(url.searchParams.get('access_token')).toBe(
              'e2e-facebook-app-id|e2e-facebook-app-secret',
            );
            return json({
              data: {
                app_id: debugAppId,
                is_valid: tokenValid,
                user_id: nextProfile.id,
                type: 'USER',
                scopes: ['email', 'public_profile'],
              },
            });
          }
          if (
            url.origin === 'https://graph.facebook.com' &&
            url.pathname === '/v23.0/me'
          ) {
            expect(url.searchParams.get('fields')).toBe('id,name,email');
            expect(url.searchParams.get('access_token')).toBe(
              'fb-e2e-access-token',
            );
            expect(url.searchParams.get('appsecret_proof')).toBe(expectedProof);
            return json(nextProfile);
          }
          throw new Error(
            `Unexpected fetch during Facebook OAuth test: ${url.toString()}`,
          );
        },
      );

    const startFlow = async () => {
      const start = await request(app.getHttpServer())
        .get('/api/v1/auth/facebook/start')
        .expect(302);
      const authorizeUrl = new URL(start.headers.location);
      const state = authorizeUrl.searchParams.get('state') as string;
      const stateRow = await db.one(
        'SELECT * FROM oauth_states WHERE state = $1',
        [state],
      );
      return { authorizeUrl, state, stateRow };
    };
    const callbackWith = (query: Record<string, string>) =>
      request(app.getHttpServer())
        .get('/api/v1/auth/facebook/callback')
        .query(query)
        .expect(302);

    try {
      // 1. Start: redirects to the Facebook consent screen with state stored server-side.
      const first = await startFlow();
      expect(`${first.authorizeUrl.origin}${first.authorizeUrl.pathname}`).toBe(
        'https://www.facebook.com/v23.0/dialog/oauth',
      );
      expect(first.authorizeUrl.searchParams.get('client_id')).toBe(
        'e2e-facebook-app-id',
      );
      expect(first.authorizeUrl.searchParams.get('response_type')).toBe('code');
      expect(first.authorizeUrl.searchParams.get('scope')).toBe(
        'email,public_profile',
      );
      expect(first.authorizeUrl.searchParams.get('redirect_uri')).toBe(
        'http://localhost:4000/api/v1/auth/facebook/callback',
      );
      expect(first.stateRow).toBeDefined();
      expect(Number(first.stateRow.expires_at)).toBeGreaterThan(Date.now());
      expect(first.stateRow.redirect_uri).toBe(
        'http://localhost:4000/api/v1/auth/facebook/callback',
      );

      // 2. Callback: exchanges the code, verifies the token/profile, returns a one-time SPA code.
      const callback = await callbackWith({
        code: 'valid-facebook-code',
        state: first.state,
      });
      const frontendRedirect = new URL(callback.headers.location);
      expect(frontendRedirect.origin).toBe('http://localhost:3001');
      expect(frontendRedirect.pathname).toBe('/auth');
      expect(frontendRedirect.searchParams.get('facebook_error')).toBeNull();
      const oneTimeCode = frontendRedirect.searchParams.get('facebook_code');
      expect(oneTimeCode).toBeTruthy();
      const stateAfter = await db.one(
        'SELECT * FROM oauth_states WHERE state = $1',
        [first.state],
      );
      expect(stateAfter).toBeUndefined();

      // 3. Exchange the one-time code for the app JWT; replay must fail.
      const exchanged = await request(app.getHttpServer())
        .post('/api/v1/auth/facebook/exchange')
        .send({ code: oneTimeCode })
        .expect(201);
      expect(exchanged.body.accessToken).toBeTruthy();
      expect(exchanged.body.user.email).toBe('facebook.buyer@example.com');
      expect(exchanged.body.user.role).toBe('customer');
      const createdUser = await db.one(
        'SELECT * FROM users WHERE LOWER(email) = LOWER($1)',
        ['facebook.buyer@example.com'],
      );
      expect(createdUser.facebook_sub).toBe('fb-e2e-buyer');
      expect(createdUser.google_sub).toBeNull();
      expect(createdUser.role).toBe('customer');
      const createdCustomer = await db.one(
        'SELECT * FROM customers WHERE user_id = $1',
        [createdUser.id],
      );
      expect(createdCustomer).toBeDefined();
      const me = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${exchanged.body.accessToken}`)
        .expect(200);
      expect(me.body.email).toBe('facebook.buyer@example.com');

      await request(app.getHttpServer())
        .post('/api/v1/auth/facebook/exchange')
        .send({ code: oneTimeCode })
        .expect(401);
      await request(app.getHttpServer())
        .post('/api/v1/auth/facebook/exchange')
        .send({ code: '' })
        .expect(400);

      // 4. Returning Facebook user: same account is reused, not duplicated.
      nextProfile = {
        id: 'fb-e2e-buyer',
        name: 'Facebook Buyer Updated',
        email: 'Facebook.Buyer@Example.COM',
      };
      const second = await startFlow();
      const secondCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: second.state,
      });
      const secondCode = new URL(
        secondCallback.headers.location,
      ).searchParams.get('facebook_code');
      const secondExchange = await request(app.getHttpServer())
        .post('/api/v1/auth/facebook/exchange')
        .send({ code: secondCode })
        .expect(201);
      expect(secondExchange.body.user.id).toBe(createdUser.id);
      const linkedRows = await db.rows(
        'SELECT id FROM users WHERE facebook_sub = $1',
        ['fb-e2e-buyer'],
      );
      expect(linkedRows).toHaveLength(1);

      // 5. Invalid, replayed and missing state are rejected.
      const invalidState = await callbackWith({
        code: 'valid-facebook-code',
        state: 'unknown-state',
      });
      expect(
        new URL(invalidState.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('invalid_state');
      const replayedState = await callbackWith({
        code: 'valid-facebook-code',
        state: first.state,
      });
      expect(
        new URL(replayedState.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('invalid_state');
      const noState = await callbackWith({ code: 'valid-facebook-code' });
      expect(
        new URL(noState.headers.location).searchParams.get('facebook_error'),
      ).toBe('invalid_state');

      // 6. User cancellation (denied consent) is reported distinctly and clears state.
      const deniedStart = await startFlow();
      const denied = await callbackWith({
        error: 'access_denied',
        error_reason: 'user_denied',
        state: deniedStart.state,
      });
      expect(
        new URL(denied.headers.location).searchParams.get('facebook_error'),
      ).toBe('access_denied');
      expect(
        await db.one('SELECT * FROM oauth_states WHERE state = $1', [
          deniedStart.state,
        ]),
      ).toBeUndefined();

      // 7. Missing authorization code.
      const missingCodeStart = await startFlow();
      const missingCode = await callbackWith({ state: missingCodeStart.state });
      expect(
        new URL(missingCode.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('missing_code');

      // 8. Staff emails are refused through Facebook login.
      nextProfile = {
        id: 'fb-e2e-staff',
        name: 'System Admin',
        email: 'admin@alpona.com',
      };
      const staffStart = await startFlow();
      const staffCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: staffStart.state,
      });
      expect(
        new URL(staffCallback.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('staff_not_allowed');
      const staffLinked = await db.one(
        'SELECT * FROM users WHERE facebook_sub = $1',
        ['fb-e2e-staff'],
      );
      expect(staffLinked).toBeUndefined();

      // 9. Facebook accounts without an email are refused with a clear reason.
      nextProfile = { id: 'fb-e2e-noemail', name: 'No Email' };
      const noEmailStart = await startFlow();
      const noEmailCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: noEmailStart.state,
      });
      expect(
        new URL(noEmailCallback.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('email_unavailable');

      // 10. Tokens that are invalid or belong to another app are rejected.
      tokenValid = false;
      nextProfile = {
        id: 'fb-e2e-bad',
        email: 'bad.token@example.com',
        name: 'Bad Token',
      };
      const invalidTokenStart = await startFlow();
      const invalidTokenCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: invalidTokenStart.state,
      });
      expect(
        new URL(invalidTokenCallback.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('facebook_auth_failed');
      tokenValid = true;
      debugAppId = 'some-other-app';
      const wrongAppStart = await startFlow();
      const wrongAppCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: wrongAppStart.state,
      });
      expect(
        new URL(wrongAppCallback.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('facebook_auth_failed');
      debugAppId = 'e2e-facebook-app-id';

      // 11. Authorization-code exchange failures surface as a generic Facebook error.
      tokenExchangeError = 'Code has expired';
      const expiredCodeStart = await startFlow();
      const expiredCodeCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: expiredCodeStart.state,
      });
      expect(
        new URL(expiredCodeCallback.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('facebook_auth_failed');
      tokenExchangeError = null;

      // 12. Unconfigured server redirects to the SPA with a not_configured marker.
      delete process.env.FACEBOOK_APP_ID;
      const unconfiguredStart = await request(app.getHttpServer())
        .get('/api/v1/auth/facebook/start')
        .expect(302);
      expect(
        new URL(unconfiguredStart.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('not_configured');
      const unconfiguredCallback = await callbackWith({
        code: 'valid-facebook-code',
        state: 'any-state',
      });
      expect(
        new URL(unconfiguredCallback.headers.location).searchParams.get(
          'facebook_error',
        ),
      ).toBe('not_configured');
    } finally {
      fetchSpy.mockRestore();
      for (const key of envKeys) {
        const value = previousEnv[key];
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it('payment workflow: bKash failure/retry, idempotent verification, COD and duplicate transaction protection', async () => {
    const server = app.getHttpServer();
    const stockOf = async () => {
      const row = await db.one(
        "SELECT on_hand, reserved FROM inventory WHERE variant_id = 'var-1' AND outlet_id = 'out-dhanmondi'",
      );
      return { onHand: Number(row.on_hand), reserved: Number(row.reserved) };
    };
    const checkout = async (
      paymentMethod: 'BKASH' | 'COD' | 'SSLCOMMERZ',
      quantity = 1,
    ) => {
      const res = await request(server)
        .post('/api/v1/checkout')
        .set('Idempotency-Key', `pay-e2e-${randomUUID()}`)
        .send({
          outletId: 'out-dhanmondi',
          items: [{ sku: 'PAN-JAM-NVY-M', quantity }],
          paymentMethod,
          deliveryZoneId: 'zone-dhaka',
          shippingAddress: {
            name: 'Payment E2E Buyer',
            phone: '01712345678',
            division: 'Dhaka',
            district: 'Dhaka',
            upazila: 'Dhanmondi',
            streetAddress: 'House 7, Road 2',
          },
        })
        .expect(201);
      return res.body as {
        order: {
          id: string;
          status: string;
          paymentStatus: string;
          paymentMethod: string;
          grandTotalPoisha: number;
        };
        paymentAttempt?: {
          id: string;
          status: string;
          method: string;
          amountPoisha: number;
        };
      };
    };

    // --- bKash order: checkout holds stock without deducting it. ---
    const base = await stockOf();
    const order1 = await checkout('BKASH', 1);
    expect(order1.order.status).toBe('PENDING_PAYMENT');
    expect(order1.order.paymentStatus).toBe('UNPAID');
    expect(order1.order.paymentMethod).toBe('BKASH');
    expect(order1.paymentAttempt?.status).toBe('INITIATED');
    expect(order1.paymentAttempt?.amountPoisha).toBe(
      order1.order.grandTotalPoisha,
    );
    const attempt1Id = order1.paymentAttempt!.id;
    const afterCheckout = await stockOf();
    expect(afterCheckout).toEqual({
      onHand: base.onHand,
      reserved: base.reserved + 1,
    });

    // Payment initiation returns the (sandbox) gateway redirect details.
    const initiated = await request(server)
      .post('/api/v1/payments/initiate')
      .send({ orderId: order1.order.id })
      .expect(201);
    expect(initiated.body.paymentAttemptId).toBe(attempt1Id);
    expect(initiated.body.gatewayPaymentId).toMatch(/^GW-/);
    expect(initiated.body.redirectUrl).toContain(
      'sandbox.gateway.alpona.example/pay/',
    );
    const initiatedRow = await db.one(
      'SELECT * FROM payment_attempts WHERE id = $1',
      [attempt1Id],
    );
    expect(initiatedRow.status).toBe('PENDING_GATEWAY');

    // Guard rails: wrong order / amount are rejected without touching the attempt.
    await request(server)
      .post('/api/v1/payments/verify')
      .send({
        paymentAttemptId: attempt1Id,
        orderId: 'ord-not-this-one',
        outcome: 'success',
      })
      .expect(400);
    await request(server)
      .post('/api/v1/payments/verify')
      .send({
        paymentAttemptId: attempt1Id,
        orderId: order1.order.id,
        amountPoisha: order1.order.grandTotalPoisha + 1,
        outcome: 'success',
      })
      .expect(400);
    await request(server).post('/api/v1/payments/verify').send({}).expect(400);
    await request(server)
      .post('/api/v1/payments/initiate')
      .send({})
      .expect(400);
    await request(server)
      .post('/api/v1/payments/initiate')
      .send({ orderId: 'ord-missing' })
      .expect(404);

    // Failed wallet payment: attempt FAILED, order stays pending, stock still held.
    const failed = await request(server)
      .post('/api/v1/payments/verify')
      .send({ paymentAttemptId: attempt1Id, outcome: 'insufficient_balance' })
      .expect(201);
    expect(failed.body.status).toBe('FAILED');
    expect(failed.body.reason).toBe('insufficient_balance');
    expect(failed.body.trxId).toBeNull();
    expect(failed.body.order.paymentStatus).toBe('UNPAID');
    const failedRow = await db.one(
      'SELECT * FROM payment_attempts WHERE id = $1',
      [attempt1Id],
    );
    expect(failedRow.status).toBe('FAILED');
    expect(failedRow.trx_id).toBeNull();
    expect(await stockOf()).toEqual(afterCheckout);

    // Retry creates a fresh attempt and cancels the failed/pending ones.
    const retried = await request(server)
      .post('/api/v1/payments/retry')
      .send({ orderId: order1.order.id, paymentMethod: 'BKASH' })
      .expect(201);
    const attempt2Id = retried.body.attempt.id as string;
    expect(attempt2Id).not.toBe(attempt1Id);
    expect(retried.body.attempt.status).toBe('INITIATED');
    expect(retried.body.order.paymentMethod).toBe('BKASH');
    const oldAttempt = await db.one(
      'SELECT status FROM payment_attempts WHERE id = $1',
      [attempt1Id],
    );
    // The failed attempt stays in the history as FAILED; only open attempts are cancelled on retry.
    expect(oldAttempt.status).toBe('FAILED');
    expect(await stockOf()).toEqual(afterCheckout);

    const reinitiated = await request(server)
      .post('/api/v1/payments/initiate')
      .send({ orderId: order1.order.id })
      .expect(201);
    expect(reinitiated.body.paymentAttemptId).toBe(attempt2Id);
    expect(reinitiated.body.gatewayPaymentId).toMatch(/^GW-/);

    // Successful verification: PAID + CONFIRMED, reservation committed into a stock deduction.
    const trxId = `TRX-E2E-${randomUUID().slice(0, 8)}`;
    const paid = await request(server)
      .post('/api/v1/payments/verify')
      .send({ paymentAttemptId: attempt2Id, trxId, outcome: 'success' })
      .expect(201);
    expect(paid.body.status).toBe('PAID');
    expect(paid.body.trxId).toBe(trxId);
    expect(paid.body.order.status).toBe('CONFIRMED');
    expect(paid.body.order.paymentStatus).toBe('PAID');
    const orderRow = await db.one(
      'SELECT status, payment_status FROM orders WHERE id = $1',
      [order1.order.id],
    );
    expect(orderRow).toMatchObject({
      status: 'CONFIRMED',
      payment_status: 'PAID',
    });
    const reservationRow = await db.one(
      'SELECT status FROM stock_reservations WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [order1.order.id],
    );
    expect(reservationRow.status).toBe('COMMITTED');
    const afterPaid = await stockOf();
    expect(afterPaid).toEqual({
      onHand: base.onHand - 1,
      reserved: base.reserved,
    });
    const movementsAfterPaid = await db.rows(
      "SELECT delta, reason FROM stock_movements WHERE reference_id = $1 AND reason = 'ORDER_DEDUCT'",
      [order1.order.id],
    );
    expect(movementsAfterPaid).toHaveLength(1);
    expect(Number(movementsAfterPaid[0].delta)).toBe(-1);

    // Replaying verification is idempotent: no second stock deduction.
    const replay = await request(server)
      .post('/api/v1/payments/verify')
      .send({ paymentAttemptId: attempt2Id, trxId, outcome: 'success' })
      .expect(201);
    expect(replay.body.status).toBe('PAID');
    expect(replay.body.trxId).toBe(trxId);
    expect(await stockOf()).toEqual(afterPaid);
    const movementsAfterReplay = await db.rows(
      "SELECT id FROM stock_movements WHERE reference_id = $1 AND reason = 'ORDER_DEDUCT'",
      [order1.order.id],
    );
    expect(movementsAfterReplay).toHaveLength(1);

    // A second order cannot reuse the same gateway transaction id.
    const order2 = await checkout('BKASH', 1);
    await request(server)
      .post('/api/v1/payments/initiate')
      .send({ orderId: order2.order.id })
      .expect(201);
    await request(server)
      .post('/api/v1/payments/verify')
      .send({
        paymentAttemptId: order2.paymentAttempt!.id,
        trxId,
        outcome: 'success',
      })
      .expect(400);
    const order2Row = await db.one(
      'SELECT status, payment_status FROM orders WHERE id = $1',
      [order2.order.id],
    );
    expect(order2Row).toMatchObject({
      status: 'PENDING_PAYMENT',
      payment_status: 'UNPAID',
    });

    // Paid orders cannot be retried.
    await request(server)
      .post('/api/v1/payments/retry')
      .send({ orderId: order1.order.id, paymentMethod: 'BKASH' })
      .expect(400);

    // --- Direct Cash on Delivery checkout: confirmed immediately, stock deducted. ---
    const beforeCod = await stockOf();
    const cod = await checkout('COD', 1);
    expect(cod.order.status).toBe('CONFIRMED');
    expect(cod.order.paymentStatus).toBe('UNPAID');
    expect(cod.order.paymentMethod).toBe('COD');
    expect(cod.paymentAttempt).toBeUndefined();
    expect(await stockOf()).toEqual({
      onHand: beforeCod.onHand - 1,
      reserved: beforeCod.reserved,
    });
    const codAttempts = await db.rows(
      'SELECT id FROM payment_attempts WHERE order_id = $1',
      [cod.order.id],
    );
    expect(codAttempts).toHaveLength(0);

    // --- Switching an unpaid online order to COD converts its reservation. ---
    const beforeSwitch = await stockOf();
    const onlineForCod = await checkout('BKASH', 2);
    expect((await stockOf()).reserved).toBe(beforeSwitch.reserved + 2);
    const switched = await request(server)
      .post('/api/v1/payments/retry')
      .send({ orderId: onlineForCod.order.id, paymentMethod: 'COD' })
      .expect(201);
    expect(switched.body.attempt).toBeNull();
    expect(switched.body.order.paymentMethod).toBe('COD');
    expect(switched.body.order.paymentStatus).toBe('UNPAID');
    expect(switched.body.order.status).toBe('CONFIRMED');
    expect(await stockOf()).toEqual({
      onHand: beforeSwitch.onHand - 2,
      reserved: beforeSwitch.reserved,
    });
    const switchedMovements = await db.rows(
      "SELECT delta FROM stock_movements WHERE reference_id = $1 AND reason = 'ORDER_DEDUCT'",
      [onlineForCod.order.id],
    );
    expect(switchedMovements).toHaveLength(1);
    expect(Number(switchedMovements[0].delta)).toBe(-2);
    const cancelledAttempt = await db.one(
      'SELECT status FROM payment_attempts WHERE id = $1',
      [onlineForCod.paymentAttempt!.id],
    );
    expect(cancelledAttempt.status).toBe('CANCELLED');

    // Unsupported retry method is rejected by DTO validation.
    await request(server)
      .post('/api/v1/payments/retry')
      .send({ orderId: cod.order.id, paymentMethod: 'PAYPAL' })
      .expect(400);
  });

  it('payment workflow: SSLCommerz gateway initiation, webhook validation and redirect outcomes', async () => {
    const server = app.getHttpServer();
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const stockOf = async () => {
      const row = await db.one(
        "SELECT on_hand, reserved FROM inventory WHERE variant_id = 'var-1' AND outlet_id = 'out-dhanmondi'",
      );
      return { onHand: Number(row.on_hand), reserved: Number(row.reserved) };
    };

    const base = await stockOf();
    const checkout = await request(server)
      .post('/api/v1/checkout')
      .set('Idempotency-Key', `ssl-e2e-${randomUUID()}`)
      .send({
        outletId: 'out-dhanmondi',
        items: [{ sku: 'PAN-JAM-NVY-M', quantity: 1 }],
        paymentMethod: 'SSLCOMMERZ',
        deliveryZoneId: 'zone-dhaka',
        shippingAddress: {
          name: 'SSLCommerz E2E Buyer',
          phone: '01712345678',
          division: 'Dhaka',
          district: 'Dhaka',
          upazila: 'Dhanmondi',
          streetAddress: 'House 9, Road 3',
        },
      })
      .expect(201);
    const order = checkout.body.order as {
      id: string;
      status: string;
      paymentStatus: string;
      grandTotalPoisha: number;
    };
    const attemptId = checkout.body.paymentAttempt.id as string;
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(checkout.body.paymentAttempt.method).toBe('SSLCOMMERZ');

    let validationAmount = (order.grandTotalPoisha / 100).toFixed(2);
    let validationStatus = 'VALID';
    let processedTranId = attemptId;
    let initiateCalls = 0;
    let validateCalls = 0;

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (url === 'https://sandbox.sslcommerz.com/gwprocess/v4/api.php') {
            initiateCalls += 1;
            const body = String(init?.body ?? '');
            expect(body).toContain(`tran_id=${attemptId}`);
            expect(body).toContain(
              `total_amount=${(order.grandTotalPoisha / 100).toFixed(2)}`,
            );
            expect(body).toContain('store_id=');
            expect(body).toContain('cus_phone=01712345678');
            expect(body).toContain('success_url=');
            return json({
              status: 'SUCCESS',
              GatewayPageURL:
                'https://sandbox.sslcommerz.com/EasyCheckOut/test-e2e-session',
              sessionkey: 'e2e-session-key-001',
            });
          }
          if (
            url.startsWith(
              'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php',
            )
          ) {
            validateCalls += 1;
            const parsed = new URL(url);
            expect(parsed.searchParams.get('store_id')).toBeTruthy();
            expect(parsed.searchParams.get('store_passwd')).toBeTruthy();
            expect(parsed.searchParams.get('val_id')).toBe('val-e2e-001');
            return json({
              status: validationStatus,
              tran_id: processedTranId,
              amount: validationAmount,
              currency: 'BDT',
              bank_tran_id: 'BANK-E2E-001',
              val_id: 'val-e2e-001',
            });
          }
          throw new Error(
            `Unexpected fetch during SSLCommerz e2e test: ${url}`,
          );
        },
      );

    try {
      // Initiate calls the sandbox gateway process API and stores the session key.
      const initiated = await request(server)
        .post('/api/v1/payments/initiate')
        .send({ orderId: order.id })
        .expect(201);
      expect(initiateCalls).toBe(1);
      expect(initiated.body).toEqual({
        paymentAttemptId: attemptId,
        gatewayPaymentId: 'e2e-session-key-001',
        redirectUrl:
          'https://sandbox.sslcommerz.com/EasyCheckOut/test-e2e-session',
      });
      const attemptRow = await db.one(
        'SELECT * FROM payment_attempts WHERE id = $1',
        [attemptId],
      );
      expect(attemptRow.status).toBe('PENDING_GATEWAY');
      expect(attemptRow.gateway_payment_id).toBe('e2e-session-key-001');

      // Webhook validation guards.
      await request(server)
        .post('/api/v1/webhooks/sslcommerz')
        .send({})
        .expect(400);

      validationAmount = '1.00';
      await request(server)
        .post('/api/v1/webhooks/sslcommerz')
        .send({ val_id: 'val-e2e-001' })
        .expect(400);
      validationAmount = (order.grandTotalPoisha / 100).toFixed(2);

      validationStatus = 'INVALID';
      await request(server)
        .post('/api/v1/webhooks/sslcommerz')
        .send({ val_id: 'val-e2e-001' })
        .expect(400);
      validationStatus = 'VALID';

      // A webhook for an unknown transaction id is rejected.
      processedTranId = 'pay-unknown';
      await request(server)
        .post('/api/v1/webhooks/sslcommerz')
        .send({ val_id: 'val-e2e-001' })
        .expect(404);
      processedTranId = attemptId;

      // None of the rejected webhooks changed the order.
      const unpaid = await db.one(
        'SELECT status, payment_status FROM orders WHERE id = $1',
        [order.id],
      );
      expect(unpaid).toMatchObject({
        status: 'PENDING_PAYMENT',
        payment_status: 'UNPAID',
      });
      expect(await stockOf()).toEqual({
        onHand: base.onHand,
        reserved: base.reserved + 1,
      });

      // Valid webhook: validates with SSLCommerz, marks PAID/CONFIRMED and deducts stock.
      const webhook = await request(server)
        .post('/api/v1/webhooks/sslcommerz')
        .send({ val_id: 'val-e2e-001' })
        .expect(201);
      expect(webhook.body.status).toBe('PAID');
      expect(webhook.body.orderId).toBe(order.id);
      expect(webhook.body.trxId).toBe('BANK-E2E-001');
      const paid = await db.one(
        'SELECT status, payment_status FROM orders WHERE id = $1',
        [order.id],
      );
      expect(paid).toMatchObject({
        status: 'CONFIRMED',
        payment_status: 'PAID',
      });
      expect(await stockOf()).toEqual({
        onHand: base.onHand - 1,
        reserved: base.reserved,
      });
      const paidAttempt = await db.one(
        'SELECT status, trx_id FROM payment_attempts WHERE id = $1',
        [attemptId],
      );
      expect(paidAttempt).toMatchObject({
        status: 'PAID',
        trx_id: 'BANK-E2E-001',
      });

      // Browser redirect outcomes sent back to the SPA checkout.
      const success = await request(server)
        .get('/api/v1/payments/sslcommerz/success')
        .query({ val_id: 'val-e2e-001' })
        .expect(302);
      const successUrl = new URL(success.headers.location);
      expect(successUrl.origin).toBe('http://localhost:3001');
      expect(successUrl.pathname).toBe('/checkout');
      expect(successUrl.searchParams.get('payment')).toBe('success');
      // The raw order id is never leaked in the browser URL; a signed,
      // short-lived one-time token is exchanged for the paid order instead.
      expect(successUrl.searchParams.get('orderId')).toBeNull();
      const resultToken = successUrl.searchParams.get('resultToken');
      expect(resultToken).toBeTruthy();

      // The static `orders/payment-result` route must be reachable without a
      // bearer token (it must not be shadowed by `orders/:id`).
      const paymentResult = await request(server)
        .get('/api/v1/orders/payment-result')
        .query({ token: resultToken })
        .expect(200);
      expect(paymentResult.body.id).toBe(order.id);
      expect(paymentResult.body.paymentStatus).toBe('PAID');

      await request(server)
        .get('/api/v1/orders/payment-result')
        .query({ token: 'not-a-valid-token' })
        .expect(404);
      await request(server).get('/api/v1/orders/payment-result').expect(404);

      const pending = await request(server)
        .get('/api/v1/payments/sslcommerz/success')
        .expect(302);
      const pendingUrl = new URL(pending.headers.location);
      expect(pendingUrl.searchParams.get('payment')).toBe('pending');
      expect(pendingUrl.searchParams.get('resultToken')).toBeNull();

      for (const outcome of ['fail', 'cancel'] as const) {
        const res = await request(server)
          .get(`/api/v1/payments/sslcommerz/${outcome}`)
          .expect(302);
        const url = new URL(res.headers.location);
        expect(url.pathname).toBe('/checkout');
        expect(url.searchParams.get('payment')).toBe(outcome);
        expect(url.searchParams.get('resultToken')).toBeNull();
        expect(url.searchParams.get('orderId')).toBeNull();
      }

      // The redirect replay uses the idempotent path: stock is not deducted twice.
      expect(await stockOf()).toEqual({
        onHand: base.onHand - 1,
        reserved: base.reserved,
      });
      expect(validateCalls).toBeGreaterThanOrEqual(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('public order tracking validates input, accepts +880 phones, and rate-limits abuse', async () => {
    const order = await db.one(
      `SELECT order_number, customer_phone
       FROM orders
       WHERE customer_phone IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 1`,
    );
    expect(order).toBeTruthy();

    // Invalid query parameters are rejected before touching the database.
    await request(app.getHttpServer())
      .get('/api/v1/orders/track')
      .query({ orderNumber: order.order_number, phone: 'not-a-phone' })
      .expect(400);
    await request(app.getHttpServer()).get('/api/v1/orders/track').expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/orders/track/cancel')
      .send({ orderNumber: order.order_number, phone: '123' })
      .expect(400);

    // Tracking works without a bearer token and accepts +880 input.
    const tracked = await request(app.getHttpServer())
      .get('/api/v1/orders/track')
      .set('X-Forwarded-For', '203.0.113.10')
      .query({
        orderNumber: order.order_number,
        phone: `+88${order.customer_phone}`,
      })
      .expect(200);
    expect(tracked.body.order.orderNumber).toBe(order.order_number);

    // A wrong phone for a real order number yields 404 (no enumeration leak).
    await request(app.getHttpServer())
      .get('/api/v1/orders/track')
      .set('X-Forwarded-For', '203.0.113.11')
      .query({ orderNumber: order.order_number, phone: '01719999999' })
      .expect(404);

    // Public tracking is rate limited per IP.
    let limited: request.Response | null = null;
    for (let i = 0; i < 25; i += 1) {
      const res = await request(app.getHttpServer())
        .get('/api/v1/orders/track')
        .set('X-Forwarded-For', '203.0.113.12')
        .query({ orderNumber: order.order_number, phone: '01719999999' });
      if (res.status === 429) {
        limited = res;
        break;
      }
    }
    expect(limited?.status).toBe(429);
    expect(String(limited?.body?.message)).toMatch(/Too many requests/);
  });

  describe('Social Inbox (Meta webhooks, replies, RBAC, social selling)', () => {
    const metaGraphVersion = process.env.META_GRAPH_VERSION?.trim() || 'v23.0';
    const metaEnvKeys = [
      'META_APP_SECRET',
      'META_WEBHOOK_VERIFY_TOKEN',
      'META_PAGE_ID',
      'META_PAGE_ACCESS_TOKEN',
      'META_PAGE_NAME',
      'META_IG_BUSINESS_ACCOUNT_ID',
      'META_IG_ACCESS_TOKEN',
      'META_IG_USERNAME',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
      'FACEBOOK_APP_SECRET',
    ] as const;
    let savedEnv: Record<string, string | undefined> = {};
    let adminToken = '';
    let managerToken = '';
    let salesToken = '';
    let customerToken = '';

    let loginSeq = 0;
    const login = async (emailOrPhone: string, password: string) => {
      loginSeq += 1;
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `198.51.100.${loginSeq}`)
        .send({ emailOrPhone, password })
        .expect(201);
      return res.body.accessToken as string;
    };

    const signedWebhook = (payload: unknown, secret: string) => {
      const raw = JSON.stringify(payload);
      const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
      return request(app.getHttpServer())
        .post('/api/v1/webhooks/meta')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', signature)
        .send(raw);
    };

    beforeAll(async () => {
      savedEnv = {};
      for (const key of metaEnvKeys) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
      adminToken = await login('admin@alpona.com', 'Admin@1234');
      managerToken = await login('manager@alpona.com', 'Manager@1234');
      salesToken = await login('sales@alpona.com', 'Sales@1234');
      customerToken = await login('rahim@example.com', 'Customer@1234');
    });

    afterAll(() => {
      for (const key of metaEnvKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    });

    it('reports integration status without leaking secrets and enforces RBAC', async () => {
      process.env.META_APP_SECRET = 'e2e-app-secret';
      const status = await request(app.getHttpServer())
        .get('/api/v1/social-inbox/status')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(status.body.metaConfigured).toBe(false);
      expect(status.body.webhookConfigured).toBe(false);
      expect(status.body.webhookMissing).toEqual(['META_WEBHOOK_VERIFY_TOKEN']);
      expect(JSON.stringify(status.body)).not.toContain('e2e-app-secret');
      expect(
        status.body.channels.find((c: any) => c.channel === 'MESSENGER')
          .missing,
      ).toEqual(['META_PAGE_ID', 'META_PAGE_ACCESS_TOKEN']);

      await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .post('/api/v1/social-inbox/accounts/sync')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .post('/api/v1/social-inbox/accounts/sync')
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(403);
      const synced = await request(app.getHttpServer())
        .post('/api/v1/social-inbox/accounts/sync')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(201);
      expect(Array.isArray(synced.body.accounts)).toBe(true);
      expect(synced.body.status.mockMode).toBe(false);
    });

    it('verifies the Meta webhook challenge and rejects bad tokens or signatures', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/webhooks/meta')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'anything',
          'hub.challenge': 'c1',
        })
        .expect(503);

      process.env.META_WEBHOOK_VERIFY_TOKEN = 'verify-challenge-token';
      await request(app.getHttpServer())
        .get('/api/v1/webhooks/meta')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'wrong',
          'hub.challenge': 'c1',
        })
        .expect(403);
      await request(app.getHttpServer())
        .get('/api/v1/webhooks/meta')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'verify-challenge-token',
          'hub.challenge': 'challenge-123',
        })
        .expect(200)
        .expect('challenge-123');

      process.env.META_APP_SECRET = 'e2e-app-secret';
      const payload = { object: 'page', entry: [] };
      await request(app.getHttpServer())
        .post('/api/v1/webhooks/meta')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', 'sha256=deadbeef')
        .send(JSON.stringify(payload))
        .expect(401);
      await request(app.getHttpServer())
        .post('/api/v1/webhooks/meta')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify(payload))
        .expect(401);
    });

    it('ingests Meta comments/DMs idempotently and replies via the Graph API', async () => {
      process.env.META_APP_SECRET = 'e2e-app-secret';
      process.env.META_PAGE_ID = 'page-e2e-1';
      process.env.META_PAGE_ACCESS_TOKEN = 'page-e2e-token';
      process.env.META_PAGE_NAME = 'Alpona E2E Page';
      process.env.META_IG_BUSINESS_ACCOUNT_ID = 'ig-e2e-1';
      process.env.META_IG_USERNAME = 'alpona_e2e';
      process.env.WHATSAPP_PHONE_NUMBER_ID = 'wa-e2e-1';
      process.env.WHATSAPP_ACCESS_TOKEN = 'wa-e2e-token';

      const commentId = `e2e-cmt-${randomUUID().slice(0, 8)}`;
      const fbPayload = {
        object: 'page',
        entry: [
          {
            id: 'page-e2e-1',
            time: 1767000000,
            changes: [
              {
                field: 'feed',
                value: {
                  item: 'comment',
                  verb: 'add',
                  comment_id: commentId,
                  post_id: 'e2e-post-1',
                  from: { id: 'fb-user-1', name: 'E2E Customer' },
                  message: 'Is this panjabi available in XL?',
                },
              },
            ],
          },
        ],
      };
      const first = await signedWebhook(fbPayload, 'e2e-app-secret').expect(
        200,
      );
      expect(first.body).toMatchObject({
        received: true,
        receivedEvents: 1,
        processed: 1,
        duplicates: 0,
        failed: 0,
      });
      const duplicate = await signedWebhook(fbPayload, 'e2e-app-secret').expect(
        200,
      );
      expect(duplicate.body).toMatchObject({ processed: 0, duplicates: 1 });

      const list = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ channel: 'FACEBOOK_COMMENT', query: 'E2E Customer' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(list.body.items).toHaveLength(1);
      const conversation = list.body.items[0];
      expect(conversation).toMatchObject({
        channel: 'FACEBOOK_COMMENT',
        source: 'META_WEBHOOK',
        customerName: 'E2E Customer',
        accountName: 'Alpona E2E Page',
        status: 'NEW',
      });

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/social-inbox/${conversation.id}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(detail.body.messages).toHaveLength(1);
      expect(detail.body.messages[0]).toMatchObject({
        direction: 'INBOUND',
        externalId: commentId,
        body: 'Is this panjabi available in XL?',
      });

      // Reply through Graph API using a mocked fetch.
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ id: 'meta-reply-100' }),
      } as unknown as Response);
      try {
        const replied = await request(app.getHttpServer())
          .post(`/api/v1/social-inbox/${conversation.id}/reply`)
          .set('Authorization', `Bearer ${salesToken}`)
          .send({ message: 'Yes! XL is in stock at Dhanmondi.' })
          .expect(201);
        expect(replied.body.delivery).toBe('meta');
        expect(replied.body.message).toMatchObject({
          direction: 'OUTBOUND',
          status: 'SENT',
          providerMessageId: 'meta-reply-100',
          authorName: 'Sales Associate',
        });
        expect(replied.body.conversation.status).toBe('IN_PROGRESS');

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(
          `https://graph.facebook.com/${metaGraphVersion}/${encodeURIComponent(commentId)}/comments`,
        );
        const sent = JSON.parse(String(init.body));
        expect(sent).toMatchObject({
          message: 'Yes! XL is in stock at Dhanmondi.',
          access_token: 'page-e2e-token',
        });
        expect(sent.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
      } finally {
        fetchSpy.mockRestore();
      }

      // Messenger ingestion creates a separate thread and can be assigned.
      const messengerPayload = {
        object: 'page',
        entry: [
          {
            id: 'page-e2e-1',
            time: 1767000500000,
            messaging: [
              {
                sender: { id: 'psid-e2e-9', name: 'Messenger Buyer' },
                recipient: { id: 'page-e2e-1' },
                timestamp: 1767000500000,
                message: {
                  mid: `e2e-mid-${randomUUID().slice(0, 8)}`,
                  text: 'Need delivery to Khulna',
                },
              },
            ],
          },
        ],
      };
      await signedWebhook(messengerPayload, 'e2e-app-secret').expect(200);
      const messengerList = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ channel: 'MESSENGER', query: 'Messenger Buyer' })
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(messengerList.body.items).toHaveLength(1);
      const messengerConversation = messengerList.body.items[0];

      // Sales cannot assign; manager can assign and resolve.
      await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/${messengerConversation.id}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ assignedTo: 'usr-manager' })
        .expect(403);
      const assigned = await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/${messengerConversation.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ assignedTo: 'usr-manager', status: 'IN_PROGRESS' })
        .expect(200);
      expect(assigned.body).toMatchObject({
        status: 'IN_PROGRESS',
        assignedTo: 'usr-manager',
      });
      expect(assigned.body.assignedToName).toBeTruthy();

      // Webhook reply with missing Meta configuration fails gracefully.
      delete process.env.META_PAGE_ACCESS_TOKEN;
      const notConfigured = await request(app.getHttpServer())
        .post(`/api/v1/social-inbox/${messengerConversation.id}/reply`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ message: 'Will this send?' })
        .expect(503);
      expect(String(notConfigured.body.message)).toContain(
        'META_PAGE_ACCESS_TOKEN',
      );

      // ...but staff can still record the reply as manually delivered.
      const loggedOnly = await request(app.getHttpServer())
        .post(`/api/v1/social-inbox/${messengerConversation.id}/reply`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ message: 'Will this send?', deliveryMode: 'LOG_ONLY' })
        .expect(201);
      expect(loggedOnly.body.delivery).toBe('manual');
      expect(loggedOnly.body.message.status).toBe('LOGGED');
      process.env.META_PAGE_ACCESS_TOKEN = 'page-e2e-token';
    });

    it('supports manual conversations, notes, product lookup and suggested replies', async () => {
      const created = await request(app.getHttpServer())
        .post('/api/v1/social-inbox')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({
          channel: 'INSTAGRAM_DM',
          customerName: 'Manual Lead',
          subject: 'Wedding saree enquiry',
          message: 'Do you have a red silk saree for a wedding?',
        })
        .expect(201);
      expect(created.body).toMatchObject({ source: 'MANUAL', status: 'NEW' });
      const id = created.body.id;

      const manualReply = await request(app.getHttpServer())
        .post(`/api/v1/social-inbox/${id}/reply`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ message: 'We will share photos shortly.' })
        .expect(201);
      expect(manualReply.body.delivery).toBe('manual');
      expect(manualReply.body.message.status).toBe('LOGGED');

      const note = await request(app.getHttpServer())
        .post(`/api/v1/social-inbox/${id}/notes`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ note: 'Customer prefers crimson red.' })
        .expect(201);
      expect(note.body.note).toBe('Customer prefers crimson red.');

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/social-inbox/${id}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(detail.body.messages.map((m: any) => m.direction)).toEqual([
        'INBOUND',
        'OUTBOUND',
      ]);
      expect(detail.body.notes).toHaveLength(1);

      const products = await request(app.getHttpServer())
        .get('/api/v1/social-inbox/products')
        .query({ query: 'panjabi', limit: 3 })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(products.body.length).toBeGreaterThan(0);
      expect(products.body[0]).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          nameEn: expect.any(String),
          pricePoisha: expect.any(Number),
          totalAvailable: expect.any(Number),
          productUrl: expect.stringMatching(/\/products\//),
          suggestedReply: expect.stringContaining('http'),
          variants: expect.any(Array),
        }),
      );

      const bn = await request(app.getHttpServer())
        .get('/api/v1/social-inbox/products')
        .query({ query: 'panjabi', limit: 1, locale: 'bn' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(bn.body[0].suggestedReply).toMatch(/[ঀ-৿]/);

      await request(app.getHttpServer())
        .get('/api/v1/social-inbox/products')
        .query({ query: 'a' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(400);
      await request(app.getHttpServer())
        .get('/api/v1/social-inbox/products')
        .query({ query: 'panjabi' })
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/${id}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({})
        .expect(400);
    });

    it('tracks conversations awaiting reply and filters the queue', async () => {
      const created = await request(app.getHttpServer())
        .post('/api/v1/social-inbox')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({
          channel: 'MESSENGER',
          customerName: 'Awaiting Filter Lead',
          subject: 'Needs a reply',
          message: 'Is the black kurti available?',
        })
        .expect(201);
      expect(created.body.awaitingReply).toBe(true);
      const id = created.body.id;

      const awaiting = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ awaitingReply: 'true', query: 'Awaiting Filter Lead' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(awaiting.body.items).toHaveLength(1);
      expect(awaiting.body.items[0]).toMatchObject({
        id,
        awaitingReply: true,
        status: 'NEW',
      });
      expect(awaiting.body.summary.awaitingReply).toBeGreaterThanOrEqual(1);

      const replied = await request(app.getHttpServer())
        .post(`/api/v1/social-inbox/${id}/reply`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ message: 'Yes, it is in stock.' })
        .expect(201);
      expect(replied.body.conversation.awaitingReply).toBe(false);

      const afterReply = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ awaitingReply: 'true', query: 'Awaiting Filter Lead' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(afterReply.body.items).toHaveLength(0);

      const stillListed = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ query: 'Awaiting Filter Lead' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(stillListed.body.items[0].awaitingReply).toBe(false);

      // A fresh webhook comment creates another awaiting-reply conversation
      // until staff records or sends a reply.
      const commentId = `e2e-await-${randomUUID().slice(0, 8)}`;
      await signedWebhook(
        {
          object: 'page',
          entry: [
            {
              id: 'page-e2e-1',
              time: 1767000900,
              changes: [
                {
                  field: 'feed',
                  value: {
                    item: 'comment',
                    verb: 'add',
                    comment_id: commentId,
                    post_id: 'e2e-post-await',
                    from: {
                      id: 'fb-user-await',
                      name: 'Webhook Awaiting Lead',
                    },
                    message: 'Do you have this in maroon?',
                  },
                },
              ],
            },
          ],
        },
        'e2e-app-secret',
      ).expect(200);
      const webhookAwaiting = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ awaitingReply: 'true', query: 'Webhook Awaiting Lead' })
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(webhookAwaiting.body.items).toHaveLength(1);
      const webhookConversation = webhookAwaiting.body.items[0];
      expect(webhookConversation).toMatchObject({
        source: 'META_WEBHOOK',
        status: 'NEW',
        awaitingReply: true,
      });

      const loggedReply = await request(app.getHttpServer())
        .post(`/api/v1/social-inbox/${webhookConversation.id}/reply`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          message: 'We will check and confirm.',
          deliveryMode: 'LOG_ONLY',
        })
        .expect(201);
      expect(loggedReply.body.message.status).toBe('LOGGED');
      expect(loggedReply.body.conversation.awaitingReply).toBe(false);
      const goneFromAwaiting = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ awaitingReply: 'true', query: 'Webhook Awaiting Lead' })
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(goneFromAwaiting.body.items).toHaveLength(0);
    });

    it('retries failed outbound replies through the Graph API', async () => {
      const list = await request(app.getHttpServer())
        .get('/api/v1/social-inbox')
        .query({ channel: 'FACEBOOK_COMMENT', query: 'E2E Customer' })
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(list.body.items.length).toBeGreaterThan(0);
      const conversationId = list.body.items[0].id;

      const failureSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        json: async () => ({
          error: { message: 'Temporary Graph outage' },
        }),
      } as unknown as Response);
      let failedMessageId = '';
      try {
        const failed = await request(app.getHttpServer())
          .post(`/api/v1/social-inbox/${conversationId}/reply`)
          .set('Authorization', `Bearer ${salesToken}`)
          .send({ message: 'Please retry this reply after the outage.' })
          .expect(502);
        failedMessageId = failed.body.failedMessageId;
        expect(failedMessageId).toBeTruthy();
        expect(String(failed.body.message)).toContain('Temporary Graph outage');
      } finally {
        failureSpy.mockRestore();
      }

      const detail = await request(app.getHttpServer())
        .get(`/api/v1/social-inbox/${conversationId}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      const failedRow = detail.body.messages.find(
        (m: any) => m.id === failedMessageId,
      );
      expect(failedRow).toMatchObject({
        direction: 'OUTBOUND',
        status: 'FAILED',
        body: 'Please retry this reply after the outage.',
      });
      expect(failedRow.errorMessage).toContain('Temporary Graph outage');
      const inboundComment = [...detail.body.messages]
        .reverse()
        .find((m: any) => m.direction === 'INBOUND');

      await request(app.getHttpServer())
        .post(
          `/api/v1/social-inbox/${conversationId}/messages/${failedMessageId}/retry`,
        )
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .post(
          `/api/v1/social-inbox/${conversationId}/messages/smsg-does-not-exist/retry`,
        )
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(404);
      await request(app.getHttpServer())
        .post(
          `/api/v1/social-inbox/${conversationId}/messages/${inboundComment.id}/retry`,
        )
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(400);

      // Missing credentials block the retry cleanly and keep the failed row.
      delete process.env.META_PAGE_ACCESS_TOKEN;
      try {
        const unconfigured = await request(app.getHttpServer())
          .post(
            `/api/v1/social-inbox/${conversationId}/messages/${failedMessageId}/retry`,
          )
          .set('Authorization', `Bearer ${salesToken}`)
          .expect(503);
        expect(String(unconfigured.body.message)).toContain(
          'META_PAGE_ACCESS_TOKEN',
        );
      } finally {
        process.env.META_PAGE_ACCESS_TOKEN = 'page-e2e-token';
      }

      const successSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ id: 'meta-retry-200' }),
      } as unknown as Response);
      try {
        const retried = await request(app.getHttpServer())
          .post(
            `/api/v1/social-inbox/${conversationId}/messages/${failedMessageId}/retry`,
          )
          .set('Authorization', `Bearer ${salesToken}`)
          .expect(201);
        expect(retried.body.delivery).toBe('meta');
        expect(retried.body.message).toMatchObject({
          id: failedMessageId,
          direction: 'OUTBOUND',
          status: 'SENT',
          providerMessageId: 'meta-retry-200',
          errorMessage: null,
          body: 'Please retry this reply after the outage.',
          authorName: 'Sales Associate',
        });
        expect(retried.body.conversation.status).toBe('IN_PROGRESS');
        expect(retried.body.conversation.awaitingReply).toBe(false);

        expect(successSpy).toHaveBeenCalledTimes(1);
        const [url, init] = successSpy.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(
          `https://graph.facebook.com/${metaGraphVersion}/${encodeURIComponent(inboundComment.externalId)}/comments`,
        );
        const sent = JSON.parse(String(init.body));
        expect(sent).toMatchObject({
          message: 'Please retry this reply after the outage.',
          access_token: 'page-e2e-token',
        });
      } finally {
        successSpy.mockRestore();
      }

      const secondRetry = await request(app.getHttpServer())
        .post(
          `/api/v1/social-inbox/${conversationId}/messages/${failedMessageId}/retry`,
        )
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(400);
      expect(String(secondRetry.body.message)).toContain('Only failed');
    });

    it('manages canned reply templates with validation and RBAC', async () => {
      const seeded = await request(app.getHttpServer())
        .get('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(Array.isArray(seeded.body)).toBe(true);
      expect(seeded.body.length).toBeGreaterThanOrEqual(3);
      const deliveryTemplate = seeded.body.find(
        (tpl: any) => tpl.title === 'Delivery timeline',
      );
      expect(deliveryTemplate).toMatchObject({
        createdBy: 'usr-admin',
        createdByName: 'System Admin',
      });
      expect(deliveryTemplate.body).toContain('nationwide');

      await request(app.getHttpServer())
        .get('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .post('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ title: 'Nope', body: 'Not allowed' })
        .expect(403);

      const created = await request(app.getHttpServer())
        .post('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({
          title: '  Wholesale enquiry  ',
          body: '  Thanks for your interest! Our team will share wholesale pricing shortly.  ',
        })
        .expect(201);
      expect(created.body).toMatchObject({
        title: 'Wholesale enquiry',
        body: 'Thanks for your interest! Our team will share wholesale pricing shortly.',
        createdBy: 'usr-sales',
        createdByName: 'Sales Associate',
      });
      const templateId = created.body.id;

      await request(app.getHttpServer())
        .post('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ title: '   ', body: 'Body' })
        .expect(400);
      await request(app.getHttpServer())
        .post('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ title: 'Title', body: '   ' })
        .expect(400);
      await request(app.getHttpServer())
        .post('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ title: 'x'.repeat(81), body: 'Body' })
        .expect(400);

      const updated = await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ title: '  Wholesale pricing  ' })
        .expect(200);
      expect(updated.body).toMatchObject({
        id: templateId,
        title: 'Wholesale pricing',
        body: 'Thanks for your interest! Our team will share wholesale pricing shortly.',
      });
      await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({})
        .expect(400);
      await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ body: '   ' })
        .expect(400);
      await request(app.getHttpServer())
        .patch('/api/v1/social-inbox/templates/stpl-missing')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ title: 'Missing' })
        .expect(404);
      await request(app.getHttpServer())
        .patch(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ title: 'Nope' })
        .expect(403);

      await request(app.getHttpServer())
        .delete(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
      const deleted = await request(app.getHttpServer())
        .delete(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(deleted.body).toEqual({ deleted: true, id: templateId });

      const afterDelete = await request(app.getHttpServer())
        .get('/api/v1/social-inbox/templates')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(afterDelete.body.some((tpl: any) => tpl.id === templateId)).toBe(
        false,
      );
      await request(app.getHttpServer())
        .delete(`/api/v1/social-inbox/templates/${templateId}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(404);
    });
  });

  describe('Customer engagement (reviews, returns, newsletter, loyalty, email)', () => {
    let adminToken = '';
    let managerToken = '';
    let salesToken = '';
    let customerToken = '';
    let loginSeq = 0;

    const login = async (emailOrPhone: string, password: string) => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `203.0.113.${loginSeq++}`)
        .send({ emailOrPhone, password })
        .expect(201);
      return res.body.accessToken as string;
    };

    const placeCodOrder = async (outletId = 'out-dhanmondi') => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/checkout')
        .send({
          outletId,
          items: [{ sku: 'PAN-JAM-NVY-M', quantity: 1 }],
          paymentMethod: 'COD',
          deliveryZoneId: 'zone-dhaka',
          shippingAddress: {
            name: 'Rahim Uddin',
            phone: '01712345678',
            division: 'Dhaka',
            district: 'Dhaka',
            upazila: 'Dhanmondi',
            streetAddress: 'House 10, Road 5',
          },
        })
        .expect(201);
      return res.body.order as {
        id: string;
        orderNumber: string;
        grandTotalPoisha: number;
        status: string;
      };
    };

    const advanceOrder = async (
      orderId: string,
      token: string,
      statuses: string[],
    ) => {
      for (const status of statuses) {
        await request(app.getHttpServer())
          .patch(`/api/v1/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${token}`)
          .send({ status })
          .expect(200);
      }
    };

    let deliveredOrder: {
      id: string;
      orderNumber: string;
      grandTotalPoisha: number;
    };
    let gulshanDeliveredOrder: {
      id: string;
      orderNumber: string;
      grandTotalPoisha: number;
    };

    beforeAll(async () => {
      adminToken = await login('admin@alpona.com', 'Admin@1234');
      managerToken = await login('manager@alpona.com', 'Manager@1234');
      salesToken = await login('sales@alpona.com', 'Sales@1234');
      customerToken = await login('rahim@example.com', 'Customer@1234');

      deliveredOrder = await placeCodOrder('out-dhanmondi');
      await advanceOrder(deliveredOrder.id, salesToken, [
        'PACKED',
        'DISPATCHED',
        'DELIVERED',
      ]);

      gulshanDeliveredOrder = await placeCodOrder('out-gulshan');
      await advanceOrder(gulshanDeliveredOrder.id, adminToken, [
        'PACKED',
        'DISPATCHED',
        'DELIVERED',
      ]);
    });

    it('reviews: create with verified-buyer flag, duplicate guard, moderation, seller reply and RBAC', async () => {
      const initialPublic = await request(app.getHttpServer())
        .get('/api/v1/reviews')
        .query({ productId: 'prod-1' })
        .expect(200);
      expect(Array.isArray(initialPublic.body)).toBe(true);
      expect(initialPublic.body.length).toBe(0);

      const invalidRating = await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          productId: 'prod-1',
          rating: 6,
          comment: 'Rating out of range',
        })
        .expect(400);
      expect(invalidRating.body).toBeDefined();

      await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ productId: 'prod-1', rating: 5, comment: 'a' })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          productId: 'prod-1',
          rating: 5,
          comment: 'Too many photos',
          photoUrls: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
        })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          productId: 'prod-1',
          rating: 5,
          comment: 'Valid comment',
          unknownField: true,
        })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .send({ productId: 'prod-1', rating: 5, comment: 'No auth' })
        .expect(401);

      const created = await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          productId: 'prod-1',
          rating: 5,
          comment: '  Excellent handloom finish  ',
        })
        .expect(201);
      expect(created.body).toMatchObject({
        productId: 'prod-1',
        customerName: 'Rahim Uddin',
        rating: 5,
        comment: 'Excellent handloom finish',
        isApproved: true,
        verifiedPurchase: true,
        photoUrls: [],
      });
      const reviewId = created.body.id as string;

      const duplicate = await request(app.getHttpServer())
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          productId: 'prod-1',
          rating: 4,
          comment: 'Second review attempt',
        })
        .expect(409);
      expect(String(duplicate.body.message)).toMatch(/already reviewed/i);

      const publicList = await request(app.getHttpServer())
        .get('/api/v1/reviews')
        .query({ productId: 'prod-1' })
        .expect(200);
      expect(publicList.body).toHaveLength(1);
      expect(publicList.body[0].id).toBe(reviewId);

      await request(app.getHttpServer())
        .get('/api/v1/reviews/admin')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .get('/api/v1/reviews/admin')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(403);

      const adminList = await request(app.getHttpServer())
        .get('/api/v1/reviews/admin')
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(adminList.body.some((r: any) => r.id === reviewId)).toBe(true);
      expect(adminList.body[0].productName).toBeTruthy();

      const hidden = await request(app.getHttpServer())
        .patch(`/api/v1/reviews/${reviewId}/approval`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ isApproved: false })
        .expect(200);
      expect(hidden.body.isApproved).toBe(false);

      const afterHide = await request(app.getHttpServer())
        .get('/api/v1/reviews')
        .query({ productId: 'prod-1' })
        .expect(200);
      expect(afterHide.body).toHaveLength(0);

      const pendingOnly = await request(app.getHttpServer())
        .get('/api/v1/reviews/admin')
        .query({ status: 'pending' })
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(pendingOnly.body.some((r: any) => r.id === reviewId)).toBe(true);

      await request(app.getHttpServer())
        .patch(`/api/v1/reviews/${reviewId}/approval`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ isApproved: true })
        .expect(200);

      await request(app.getHttpServer())
        .post(`/api/v1/reviews/${reviewId}/reply`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ reply: '   ' })
        .expect(400);
      await request(app.getHttpServer())
        .post(`/api/v1/reviews/${reviewId}/reply`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ reply: 'Not allowed' })
        .expect(403);

      const replied = await request(app.getHttpServer())
        .post(`/api/v1/reviews/${reviewId}/reply`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ reply: '  Thank you for shopping with Alpona!  ' })
        .expect(201);
      expect(replied.body.sellerReply).toBe(
        'Thank you for shopping with Alpona!',
      );

      const afterReply = await request(app.getHttpServer())
        .get('/api/v1/reviews')
        .query({ productId: 'prod-1' })
        .expect(200);
      expect(afterReply.body[0].sellerReply).toBe(
        'Thank you for shopping with Alpona!',
      );

      await request(app.getHttpServer())
        .delete(`/api/v1/reviews/${reviewId}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(403);
      const deleted = await request(app.getHttpServer())
        .delete(`/api/v1/reviews/${reviewId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(deleted.body).toEqual({ deleted: true });
      await request(app.getHttpServer())
        .delete(`/api/v1/reviews/${reviewId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });

    it('returns: eligibility, ownership, duplicate guard, transitions, outlet scoping and audit trail', async () => {
      const undelivered = await placeCodOrder('out-dhanmondi');
      await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ orderId: undelivered.id, reason: 'Order is not delivered yet' })
        .expect(400);

      await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ orderId: deliveredOrder.id, reason: 'ab' })
        .expect(400);
      await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          orderId: deliveredOrder.id,
          reason: 'Invalid type value',
          requestType: 'REFUND',
        })
        .expect(400);

      const foreignReturn = await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({
          orderId: deliveredOrder.id,
          reason: 'Staff cannot claim ownership',
        })
        .expect(403);
      expect(foreignReturn.body).toBeDefined();

      const created = await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          orderId: deliveredOrder.id,
          reason: 'Size is too small for me',
          requestType: 'RETURN',
        })
        .expect(201);
      expect(created.body).toMatchObject({
        orderId: deliveredOrder.id,
        orderNumber: deliveredOrder.orderNumber,
        customerName: 'Rahim Uddin',
        type: 'RETURN',
        status: 'REQUESTED',
        reason: 'Size is too small for me',
      });
      const returnId = created.body.id as string;

      const duplicate = await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ orderId: deliveredOrder.id, reason: 'Second active request' })
        .expect(409);
      expect(String(duplicate.body.message)).toMatch(/already exists/i);

      const customerList = await request(app.getHttpServer())
        .get('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(customerList.body.some((r: any) => r.id === returnId)).toBe(true);

      const salesList = await request(app.getHttpServer())
        .get('/api/v1/returns')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(salesList.body.some((r: any) => r.id === returnId)).toBe(true);

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ status: 'APPROVED' })
        .expect(403);

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'REFUNDED' })
        .expect(400);

      const underReview = await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'UNDER_REVIEW', adminNotes: 'Checking product photos' })
        .expect(200);
      expect(underReview.body).toMatchObject({
        status: 'UNDER_REVIEW',
        adminNotes: 'Checking product photos',
      });

      const approved = await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'APPROVED' })
        .expect(200);
      expect(approved.body.status).toBe('APPROVED');
      expect(approved.body.adminNotes).toBe('Checking product photos');

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'EXCHANGED' })
        .expect(400);

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'PICKUP_SCHEDULED' })
        .expect(200);
      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'RECEIVED' })
        .expect(200);
      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'REFUND_PENDING' })
        .expect(200);
      const refunded = await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'REFUNDED', adminNotes: 'Refunded via bKash' })
        .expect(200);
      expect(refunded.body).toMatchObject({
        status: 'REFUNDED',
        adminNotes: 'Refunded via bKash',
      });

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${returnId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'APPROVED' })
        .expect(400);

      const audits = await db.rows(
        `SELECT action FROM audit_logs
         WHERE action = 'RETURN_STATUS_UPDATE' AND resource_id = $1`,
        [returnId],
      );
      expect(audits.length).toBeGreaterThanOrEqual(6);

      // Exchange flow at a different outlet: Dhanmondi staff must not see or update it.
      const exchange = await request(app.getHttpServer())
        .post('/api/v1/returns')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          orderId: gulshanDeliveredOrder.id,
          reason: 'Would like a different colour',
          requestType: 'EXCHANGE',
        })
        .expect(201);
      expect(exchange.body.type).toBe('EXCHANGE');
      const exchangeId = exchange.body.id as string;

      const salesScoped = await request(app.getHttpServer())
        .get('/api/v1/returns')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(200);
      expect(salesScoped.body.some((r: any) => r.id === exchangeId)).toBe(
        false,
      );

      const adminScoped = await request(app.getHttpServer())
        .get('/api/v1/returns')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(adminScoped.body.some((r: any) => r.id === exchangeId)).toBe(true);

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${exchangeId}/status`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ status: 'APPROVED' })
        .expect(403);

      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${exchangeId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'APPROVED' })
        .expect(200);
      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${exchangeId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'REFUND_PENDING' })
        .expect(400);
      await request(app.getHttpServer())
        .patch(`/api/v1/returns/${exchangeId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'EXCHANGE_PENDING' })
        .expect(200);
      const exchanged = await request(app.getHttpServer())
        .patch(`/api/v1/returns/${exchangeId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'EXCHANGED' })
        .expect(200);
      expect(exchanged.body.status).toBe('EXCHANGED');
    });

    it('newsletter: subscribe, duplicate flag, validation and admin RBAC', async () => {
      const sub = await request(app.getHttpServer())
        .post('/api/v1/newsletter')
        .send({ email: '  Reader.One@Example.com ' })
        .expect(201);
      expect(sub.body).toMatchObject({
        email: 'reader.one@example.com',
        alreadySubscribed: false,
      });
      const subId = sub.body.id as string;

      const repeat = await request(app.getHttpServer())
        .post('/api/v1/newsletter')
        .send({ email: 'READER.ONE@example.com' })
        .expect(201);
      expect(repeat.body).toMatchObject({
        id: subId,
        email: 'reader.one@example.com',
        alreadySubscribed: true,
      });

      await request(app.getHttpServer())
        .post('/api/v1/newsletter')
        .send({ email: 'not-an-email' })
        .expect(400);
      await request(app.getHttpServer())
        .post('/api/v1/newsletter')
        .send({ email: `${'a'.repeat(250)}@example.com` })
        .expect(400);
      await request(app.getHttpServer())
        .post('/api/v1/newsletter')
        .send({ email: 'valid@example.com', extra: 'nope' })
        .expect(400);

      const adminList = await request(app.getHttpServer())
        .get('/api/v1/newsletter/admin')
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(adminList.body).toHaveLength(1);
      expect(adminList.body[0].id).toBe(subId);
      expect(adminList.body[0].alreadySubscribed).toBeUndefined();

      await request(app.getHttpServer())
        .get('/api/v1/newsletter/admin')
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(403);
      await request(app.getHttpServer())
        .delete(`/api/v1/newsletter/admin/${subId}`)
        .set('Authorization', `Bearer ${salesToken}`)
        .expect(403);

      const deleted = await request(app.getHttpServer())
        .delete(`/api/v1/newsletter/admin/${subId}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
      expect(deleted.body).toEqual({ deleted: true });

      const afterDelete = await request(app.getHttpServer())
        .get('/api/v1/newsletter/admin')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(afterDelete.body).toHaveLength(0);
      await request(app.getHttpServer())
        .delete(`/api/v1/newsletter/admin/${subId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });

    it('loyalty: COD collection awards points once, /loyalty/me sums ledger, refund reverses', async () => {
      const initial = await request(app.getHttpServer())
        .get('/api/v1/loyalty/me')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      const baselinePoints = Number(initial.body.points);
      const baselineEntries = initial.body.entries.length as number;
      expect(Array.isArray(initial.body.entries)).toBe(true);

      await request(app.getHttpServer()).get('/api/v1/loyalty/me').expect(401);

      const order = await placeCodOrder('out-dhanmondi');
      const expectedPoints = Math.floor(order.grandTotalPoisha / 10000);
      expect(expectedPoints).toBeGreaterThan(0);

      // COD is not paid yet: no points until collection.
      const beforeCollect = await request(app.getHttpServer())
        .get('/api/v1/loyalty/me')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(beforeCollect.body.points).toBe(baselinePoints);

      await request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/collect-cod`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ amountPoisha: order.grandTotalPoisha })
        .expect(403);

      const collected = await request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/collect-cod`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ amountPoisha: order.grandTotalPoisha })
        .expect(201);
      expect(collected.body.paymentStatus).toBe('PAID');

      const afterCollect = await request(app.getHttpServer())
        .get('/api/v1/loyalty/me')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(afterCollect.body.points).toBe(baselinePoints + expectedPoints);
      expect(afterCollect.body.entries).toHaveLength(baselineEntries + 1);
      const paidEntry = afterCollect.body.entries.find(
        (e: any) => e.orderId === order.id && e.reason === 'ORDER_PAID',
      );
      expect(paidEntry).toBeDefined();
      expect(paidEntry.points).toBe(expectedPoints);

      // Collecting/settling the same order again must not double-credit.
      await request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/collect-cod`)
        .set('Authorization', `Bearer ${salesToken}`)
        .send({})
        .expect(201);
      const afterRepeat = await request(app.getHttpServer())
        .get('/api/v1/loyalty/me')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(afterRepeat.body.points).toBe(baselinePoints + expectedPoints);
      expect(afterRepeat.body.entries).toHaveLength(baselineEntries + 1);

      // Full refund reverses the awarded points once.
      const refund = await request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          amountPoisha: order.grandTotalPoisha,
          reason: 'E2E full refund',
          restock: true,
        })
        .expect(201);
      expect(refund.body).toBeDefined();

      const afterRefund = await request(app.getHttpServer())
        .get('/api/v1/loyalty/me')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(afterRefund.body.points).toBe(baselinePoints);
      expect(afterRefund.body.entries).toHaveLength(baselineEntries + 2);
      const refundEntry = afterRefund.body.entries.find(
        (e: any) => e.orderId === order.id && e.reason === 'ORDER_REFUNDED',
      );
      expect(refundEntry).toBeDefined();
      expect(refundEntry.points).toBe(-expectedPoints);

      // Second full refund must be rejected (already fully refunded), ledger stays unchanged.
      await request(app.getHttpServer())
        .post(`/api/v1/orders/${order.id}/refund`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ amountPoisha: 100, reason: 'Duplicate refund attempt' })
        .expect(400);
      const afterDupRefund = await request(app.getHttpServer())
        .get('/api/v1/loyalty/me')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);
      expect(afterDupRefund.body.points).toBe(baselinePoints);
      expect(afterDupRefund.body.entries).toHaveLength(baselineEntries + 2);
    });

    it('email notifications: safe status payload, RBAC, test endpoint and log-mode delivery', async () => {
      const savedEnv = {
        MAIL_PROVIDER: process.env.MAIL_PROVIDER,
        MAIL_LOG_ONLY: process.env.MAIL_LOG_ONLY,
        RESEND_API_KEY: process.env.RESEND_API_KEY,
        MAIL_API_KEY: process.env.MAIL_API_KEY,
        MAIL_FROM: process.env.MAIL_FROM,
      };
      delete process.env.MAIL_PROVIDER;
      delete process.env.MAIL_LOG_ONLY;
      delete process.env.RESEND_API_KEY;
      delete process.env.MAIL_API_KEY;
      try {
        const status = await request(app.getHttpServer())
          .get('/api/v1/notifications/email/status')
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200);
        expect(status.body).toEqual({
          enabled: false,
          mode: 'disabled',
          provider: 'disabled',
          from: '',
        });
        expect(JSON.stringify(status.body)).not.toMatch(
          /apiKey|resend|secret/i,
        );

        for (const token of [managerToken, salesToken, customerToken]) {
          await request(app.getHttpServer())
            .get('/api/v1/notifications/email/status')
            .set('Authorization', `Bearer ${token}`)
            .expect(403);
          await request(app.getHttpServer())
            .post('/api/v1/notifications/email/test')
            .set('Authorization', `Bearer ${token}`)
            .send({ to: 'qa@example.com' })
            .expect(403);
        }

        await request(app.getHttpServer())
          .post('/api/v1/notifications/email/test')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ to: 'not-an-email' })
          .expect(400);

        const disabledSend = await request(app.getHttpServer())
          .post('/api/v1/notifications/email/test')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ to: 'qa@example.com' })
          .expect(201);
        expect(disabledSend.body).toMatchObject({
          ok: false,
          mode: 'disabled',
        });

        process.env.MAIL_PROVIDER = 'log';
        const logStatus = await request(app.getHttpServer())
          .get('/api/v1/notifications/email/status')
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200);
        expect(logStatus.body).toMatchObject({
          enabled: true,
          mode: 'log',
          provider: 'log',
          from: 'Alpona <no-reply@alpona.local>',
        });

        const logSend = await request(app.getHttpServer())
          .post('/api/v1/notifications/email/test')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ to: 'qa@example.com' })
          .expect(201);
        expect(logSend.body).toMatchObject({ ok: true, mode: 'log' });
      } finally {
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  });
});

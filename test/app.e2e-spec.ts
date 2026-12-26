import 'dotenv/config';
import { createSign, generateKeyPairSync, type KeyObject } from 'crypto';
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
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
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
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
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
      });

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
      expect(stateRow.nonce).toBe(
        authorizeUrl.searchParams.get('nonce'),
      );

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
      message: 'I would like to exchange a kurti purchased at the Dhanmondi outlet.',
      branchId: 'out-dhanmondi',
    };

    // Validation & whitelist enforcement (each attempt uses a fresh client IP
    // so the submission rate limit does not interfere with the assertions).
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.1').send({ ...payload, email: 'not-an-email' }).expect(400);
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.2').send({ ...payload, phone: '12345' }).expect(400);
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.3').send({ ...payload, name: '' }).expect(400);
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.4').send({ ...payload, message: 'short' }).expect(400);
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.5').send({ ...payload, branchId: 'out-missing' }).expect(400);
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.6').send({ ...payload, isAdmin: true }).expect(400);
    await request(server).post('/api/v1/contact-messages').set('X-Forwarded-For', '10.9.0.7').send({ ...payload, subject: 'x' }).expect(400);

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
        message: 'Can I collect my online order from the Chattogram GEC outlet?',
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
        message: 'Does the jamdani panjabi have a matching fabric swatch available?',
      })
      .expect(201);

    const stored = await db.rows(
      'SELECT * FROM contact_messages WHERE id = ANY($1::text[])',
      [[dhanmondi.body.id, ctg.body.id, globalMsg.body.id]],
    );
    expect(stored).toHaveLength(3);
    expect(stored.find((r) => r.id === dhanmondi.body.id).branch_id).toBe('out-dhanmondi');
    expect(stored.find((r) => r.id === globalMsg.body.id).branch_id).toBeNull();

    // Public users cannot read the inbox.
    await request(server).get('/api/v1/contact-messages').expect(401);
    await request(server).get(`/api/v1/contact-messages/${dhanmondi.body.id}`).expect(401);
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
    expect(notes.body.adminNotes).toBe('Called customer; exchange approved for Saturday.');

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
      expect.arrayContaining(['contact:status', 'contact:notes', 'contact:assign']),
    );
  });
});

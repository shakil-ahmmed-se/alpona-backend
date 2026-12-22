import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from './../src/app.module';

describe('Alpona E-Commerce API (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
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

    await request(app.getHttpServer())
      .post('/api/v1/payments/verify')
      .send({
        paymentAttemptId: res1.body.paymentAttempt.id,
        trxId: 'TRX-BKASH-99999',
        amountPoisha: res1.body.order.grandTotalPoisha,
      })
      .expect(201);
  });
});

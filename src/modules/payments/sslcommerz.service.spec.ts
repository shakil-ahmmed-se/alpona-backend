import { SslCommerzService } from './sslcommerz.service';

describe('SslCommerzService', () => {
  const service = new SslCommerzService();
  const originalFetch = global.fetch;
  beforeEach(() => {
    process.env.SSLCOMMERZ_STORE_ID = 'test-store';
    process.env.SSLCOMMERZ_STORE_PASSWORD = 'test-password';
    process.env.SSLCOMMERZ_IS_LIVE = 'false';
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns the gateway URL for a successful sandbox response', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'SUCCESS',
          GatewayPageURL: 'https://sandbox.sslcommerz.com/pay',
          sessionkey: 'sess-1',
        }),
        { status: 200 },
      ),
    ) as typeof fetch;
    await expect(
      service.initiate({
        tranId: 'pay-1',
        amount: 100,
        currency: 'BDT',
        productName: 'Panjabi',
        customerName: 'Rahim',
        customerPhone: '01711111111',
        customerAddress: 'Dhaka',
        customerCity: 'Dhaka',
      }),
    ).resolves.toEqual({
      gatewayUrl: 'https://sandbox.sslcommerz.com/pay',
      sessionKey: 'sess-1',
    });
  });

  it('surfaces gateway rejection reasons', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'FAILED',
          failedreason: 'Invalid store password',
        }),
        { status: 200 },
      ),
    ) as typeof fetch;
    await expect(
      service.initiate({
        tranId: 'pay-1',
        amount: 100,
        currency: 'BDT',
        productName: 'Panjabi',
        customerName: 'Rahim',
        customerPhone: '01711111111',
        customerAddress: 'Dhaka',
        customerCity: 'Dhaka',
      }),
    ).rejects.toThrow('Invalid store password');
  });

  it('rejects malformed gateway responses', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        new Response('<html>error</html>', { status: 200 }),
      ) as typeof fetch;
    await expect(
      service.initiate({
        tranId: 'pay-1',
        amount: 100,
        currency: 'BDT',
        productName: 'Panjabi',
        customerName: 'Rahim',
        customerPhone: '01711111111',
        customerAddress: 'Dhaka',
        customerCity: 'Dhaka',
      }),
    ).rejects.toThrow('invalid response');
  });
});

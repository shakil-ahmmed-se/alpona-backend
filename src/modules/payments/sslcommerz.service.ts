import { Injectable, ServiceUnavailableException } from '@nestjs/common';

type PaymentStartInput = {
  tranId: string;
  amount: number;
  currency: string;
  productName: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  customerCity: string;
  customerEmail?: string;
};

@Injectable()
export class SslCommerzService {
  private get configured() {
    return Boolean(
      process.env.SSLCOMMERZ_STORE_ID && process.env.SSLCOMMERZ_STORE_PASSWORD,
    );
  }

  private get baseUrl() {
    return String(process.env.SSLCOMMERZ_IS_LIVE).toLowerCase() === 'true'
      ? 'https://securepay.sslcommerz.com'
      : 'https://sandbox.sslcommerz.com';
  }

  private requireConfig() {
    if (!this.configured)
      throw new ServiceUnavailableException('SSLCommerz is not configured');
  }

  async initiate(input: PaymentStartInput) {
    this.requireConfig();
    const backend = (
      process.env.BACKEND_URL || 'http://localhost:4000'
    ).replace(/\/$/, '');
    const frontend = (
      process.env.FRONTEND_URL ||
      process.env.FRONTEND_ORIGIN ||
      'http://localhost:3001'
    )
      .split(',')[0]
      .replace(/\/$/, '');
    const body = new URLSearchParams({
      store_id: process.env.SSLCOMMERZ_STORE_ID!,
      store_passwd: process.env.SSLCOMMERZ_STORE_PASSWORD!,
      total_amount: input.amount.toFixed(2),
      currency: input.currency,
      tran_id: input.tranId,
      success_url: `${backend}/api/v1/payments/sslcommerz/success`,
      fail_url: `${backend}/api/v1/payments/sslcommerz/fail`,
      cancel_url: `${backend}/api/v1/payments/sslcommerz/cancel`,
      ipn_url: `${backend}/api/v1/payments/webhooks/sslcommerz`,
      product_name: input.productName,
      product_category: 'clothing',
      product_profile: 'physical-goods',
      cus_name: input.customerName,
      cus_phone: input.customerPhone,
      cus_add1: input.customerAddress || 'Dhaka',
      cus_city: input.customerCity || 'Dhaka',
      cus_postcode: '1000',
      cus_country: 'Bangladesh',
      cus_email: input.customerEmail || 'customer@example.com',
      shipping_method: 'NO',
      num_of_item: '1',
    });
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/gwprocess/v4/api.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `SSLCommerz is unreachable: ${error instanceof Error ? error.message : 'network error'}`,
      );
    }
    const raw = await response.text();
    if (!response.ok)
      throw new ServiceUnavailableException(
        `SSLCommerz initiation failed (${response.status})`,
      );
    let result: {
      status?: string;
      GatewayPageURL?: string;
      failedreason?: string;
      sessionkey?: string;
    };
    try {
      result = JSON.parse(raw) as typeof result;
    } catch {
      throw new ServiceUnavailableException(
        `SSLCommerz returned an invalid response${raw ? `: ${raw.slice(0, 180)}` : ''}`,
      );
    }
    if (result.status !== 'SUCCESS' || !result.GatewayPageURL)
      throw new ServiceUnavailableException(
        result.failedreason || 'SSLCommerz did not return a gateway URL',
      );
    return { gatewayUrl: result.GatewayPageURL, sessionKey: result.sessionkey };
  }

  async validate(valId: string) {
    this.requireConfig();
    const query = new URLSearchParams({
      store_id: process.env.SSLCOMMERZ_STORE_ID!,
      store_passwd: process.env.SSLCOMMERZ_STORE_PASSWORD!,
      val_id: valId,
    });
    const response = await fetch(
      `${this.baseUrl}/validator/api/validationserverAPI.php?${query}`,
      { signal: AbortSignal.timeout(15000) },
    );
    if (!response.ok)
      throw new ServiceUnavailableException('SSLCommerz validation failed');
    return (await response.json()) as {
      status?: string;
      tran_id?: string;
      amount?: string;
      currency?: string;
      bank_tran_id?: string;
      val_id?: string;
      [key: string]: unknown;
    };
  }
}

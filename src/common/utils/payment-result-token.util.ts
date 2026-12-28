import { createHmac, timingSafeEqual } from 'crypto';
import { getJwtSecret } from './jwt-secret.util';
const secret = () => getJwtSecret();
export function signPaymentResultToken(orderId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ orderId, exp: Date.now() + 10 * 60 * 1000 }),
  ).toString('base64url');
  return `${payload}.${createHmac('sha256', secret()).update(payload).digest('base64url')}`;
}
export function verifyPaymentResultToken(token: string): string | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', secret()).update(payload).digest();
  const actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return null;
  try {
    const v = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      orderId?: string;
      exp?: number;
    };
    return v.orderId && v.exp && v.exp > Date.now() ? v.orderId : null;
  } catch {
    return null;
  }
}

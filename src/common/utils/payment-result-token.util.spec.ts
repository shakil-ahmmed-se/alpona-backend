import {
  signPaymentResultToken,
  verifyPaymentResultToken,
} from './payment-result-token.util';

describe('payment-result-token', () => {
  it('signs and verifies a short-lived order token', () => {
    const token = signPaymentResultToken('ord-test-1');
    expect(verifyPaymentResultToken(token)).toBe('ord-test-1');
  });

  it('rejects tampered tokens', () => {
    const token = signPaymentResultToken('ord-test-1');
    const tampered = `${token.slice(0, -1)}x`;
    expect(verifyPaymentResultToken(tampered)).toBeNull();
  });

  it('rejects malformed tokens', () => {
    expect(verifyPaymentResultToken('invalid')).toBeNull();
    expect(verifyPaymentResultToken('a.b.c')).toBeNull();
  });
});

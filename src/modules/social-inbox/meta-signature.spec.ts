import { computeMetaSignature, verifyMetaSignature } from './meta-signature';

describe('Meta webhook signature', () => {
  const secret = 'test-meta-app-secret';
  const rawBody = Buffer.from(
    JSON.stringify({ object: 'page', entry: [{ id: 'page-1', changes: [] }] }),
    'utf8',
  );

  it('computes the sha256-prefixed HMAC Meta sends in X-Hub-Signature-256', () => {
    const signature = computeMetaSignature(rawBody, secret);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifyMetaSignature(rawBody, signature, secret)).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets, and missing headers', () => {
    const signature = computeMetaSignature(rawBody, secret);
    const tampered = Buffer.from(
      rawBody.toString('utf8').replace('page-1', 'page-2'),
    );
    expect(verifyMetaSignature(tampered, signature, secret)).toBe(false);
    expect(verifyMetaSignature(rawBody, signature, 'other-secret')).toBe(false);
    expect(verifyMetaSignature(rawBody, undefined, secret)).toBe(false);
    expect(verifyMetaSignature(rawBody, 'sha256=deadbeef', secret)).toBe(false);
    expect(verifyMetaSignature(rawBody, signature, '')).toBe(false);
  });
});

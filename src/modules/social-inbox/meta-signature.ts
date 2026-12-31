import { createHmac, timingSafeEqual } from 'crypto';

export const META_SIGNATURE_HEADER = 'x-hub-signature-256';

/** Computes the `X-Hub-Signature-256` value Meta uses for webhook payloads. */
export function computeMetaSignature(
  rawBody: string | Buffer,
  appSecret: string,
): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

/** Constant-time verification of a Meta webhook signature header. */
export function verifyMetaSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const provided = Buffer.from(signatureHeader.trim(), 'utf8');
  const expected = Buffer.from(
    computeMetaSignature(rawBody, appSecret),
    'utf8',
  );
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

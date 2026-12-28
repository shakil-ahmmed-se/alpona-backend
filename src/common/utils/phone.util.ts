import { BadRequestException } from '@nestjs/common';

/**
 * Normalizes Bangladesh phone numbers to 11 digits: 01XXXXXXXXX
 * Strips spaces, dashes, and +88 / 88 prefix.
 */
export function normalizeBdPhone(raw: string): string {
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      'Invalid Bangladesh phone number. Expected 11 digits starting with 01[3-9].',
    );
  }
  const cleaned = raw.replace(/[\s\-()]/g, '');
  let normalized = cleaned;
  if (normalized.startsWith('+88')) {
    normalized = normalized.slice(3);
  } else if (normalized.startsWith('88') && normalized.length === 13) {
    normalized = normalized.slice(2);
  }
  if (!/^01[3-9]\d{8}$/.test(normalized)) {
    throw new BadRequestException(
      'Invalid Bangladesh phone number. Expected 11 digits starting with 01[3-9].',
    );
  }
  return normalized;
}

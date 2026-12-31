import type {
  ReturnRequestStatus,
  ReturnRequestType,
} from '../../../db/database.types';

/**
 * Allowed return/exchange workflow transitions. Terminal states (REJECTED,
 * CANCELLED, REFUNDED, EXCHANGED) have no outgoing transitions.
 */
export const RETURN_TRANSITIONS: Record<
  ReturnRequestStatus,
  ReturnRequestStatus[]
> = {
  REQUESTED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'],
  UNDER_REVIEW: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: [
    'PICKUP_SCHEDULED',
    'RECEIVED',
    'REFUND_PENDING',
    'EXCHANGE_PENDING',
    'CANCELLED',
  ],
  PICKUP_SCHEDULED: ['RECEIVED', 'CANCELLED'],
  RECEIVED: ['REFUND_PENDING', 'EXCHANGE_PENDING'],
  REFUND_PENDING: ['REFUNDED', 'CANCELLED'],
  REFUNDED: [],
  EXCHANGE_PENDING: ['EXCHANGED', 'CANCELLED'],
  EXCHANGED: [],
  REJECTED: [],
  CANCELLED: [],
};

const RETURN_ONLY_TARGETS = new Set<ReturnRequestStatus>([
  'REFUND_PENDING',
  'REFUNDED',
]);
const EXCHANGE_ONLY_TARGETS = new Set<ReturnRequestStatus>([
  'EXCHANGE_PENDING',
  'EXCHANGED',
]);

/** Returns true when moving `from` -> `to` is valid for the request type. */
export function isReturnTransitionAllowed(
  type: ReturnRequestType,
  from: ReturnRequestStatus,
  to: ReturnRequestStatus,
): boolean {
  if (from === to) return true;
  if (type === 'EXCHANGE' && RETURN_ONLY_TARGETS.has(to)) return false;
  if (type === 'RETURN' && EXCHANGE_ONLY_TARGETS.has(to)) return false;
  return (RETURN_TRANSITIONS[from] ?? []).includes(to);
}

/** Statuses that still count as an "active" request for duplicate checks. */
export const ACTIVE_RETURN_STATUSES: ReturnRequestStatus[] = [
  'REQUESTED',
  'UNDER_REVIEW',
  'APPROVED',
  'PICKUP_SCHEDULED',
  'RECEIVED',
  'REFUND_PENDING',
  'EXCHANGE_PENDING',
];

import {
  ACTIVE_RETURN_STATUSES,
  isReturnTransitionAllowed,
} from './return-transition.util';

describe('return transition rules', () => {
  it('allows the happy-path return workflow', () => {
    expect(isReturnTransitionAllowed('RETURN', 'REQUESTED', 'APPROVED')).toBe(
      true,
    );
    expect(isReturnTransitionAllowed('RETURN', 'APPROVED', 'RECEIVED')).toBe(
      true,
    );
    expect(
      isReturnTransitionAllowed('RETURN', 'RECEIVED', 'REFUND_PENDING'),
    ).toBe(true);
    expect(
      isReturnTransitionAllowed('RETURN', 'REFUND_PENDING', 'REFUNDED'),
    ).toBe(true);
  });

  it('allows the happy-path exchange workflow', () => {
    expect(
      isReturnTransitionAllowed('EXCHANGE', 'APPROVED', 'EXCHANGE_PENDING'),
    ).toBe(true);
    expect(
      isReturnTransitionAllowed('EXCHANGE', 'EXCHANGE_PENDING', 'EXCHANGED'),
    ).toBe(true);
  });

  it('rejects skipping steps and leaving terminal states', () => {
    expect(isReturnTransitionAllowed('RETURN', 'REQUESTED', 'REFUNDED')).toBe(
      false,
    );
    expect(isReturnTransitionAllowed('RETURN', 'REFUNDED', 'REQUESTED')).toBe(
      false,
    );
    expect(isReturnTransitionAllowed('RETURN', 'REJECTED', 'APPROVED')).toBe(
      false,
    );
    expect(isReturnTransitionAllowed('RETURN', 'EXCHANGED', 'REFUNDED')).toBe(
      false,
    );
  });

  it('prevents return-only refund steps on exchanges and vice versa', () => {
    expect(
      isReturnTransitionAllowed('EXCHANGE', 'APPROVED', 'REFUND_PENDING'),
    ).toBe(false);
    expect(
      isReturnTransitionAllowed('EXCHANGE', 'EXCHANGE_PENDING', 'REFUNDED'),
    ).toBe(false);
    expect(
      isReturnTransitionAllowed('RETURN', 'APPROVED', 'EXCHANGE_PENDING'),
    ).toBe(false);
    expect(
      isReturnTransitionAllowed('RETURN', 'RECEIVED', 'EXCHANGED'),
    ).toBe(false);
  });

  it('allows re-saving the same status (notes-only update)', () => {
    expect(isReturnTransitionAllowed('RETURN', 'REQUESTED', 'REQUESTED')).toBe(
      true,
    );
    expect(
      isReturnTransitionAllowed('EXCHANGE', 'EXCHANGED', 'EXCHANGED'),
    ).toBe(true);
  });

  it('keeps active duplicate statuses aligned with the workflow', () => {
    expect(ACTIVE_RETURN_STATUSES).toContain('REQUESTED');
    expect(ACTIVE_RETURN_STATUSES).toContain('EXCHANGE_PENDING');
    expect(ACTIVE_RETURN_STATUSES).not.toContain('REJECTED');
    expect(ACTIVE_RETURN_STATUSES).not.toContain('CANCELLED');
    expect(ACTIVE_RETURN_STATUSES).not.toContain('REFUNDED');
    expect(ACTIVE_RETURN_STATUSES).not.toContain('EXCHANGED');
  });
});

# Payment Flow, State Machines & Inventory Consistency (`Alpona`)

---

## 1. `PaymentProvider` Contract

Every gateway (`MockBkashProvider`, `MockSslCommerzProvider`, `CodProvider`, and future live NestJS adapters) implements the unified contract:

```ts
export interface PaymentProvider {
  readonly code: 'bkash' | 'sslcommerz' | 'cod';
  initiate(input: InitiatePaymentInput): Promise<InitiatePaymentResult>;
  verify(input: VerifyPaymentInput): Promise<VerifyPaymentResult>;
  refund(input: RefundPaymentInput): Promise<RefundPaymentResult>;
}
```

---

## 2. State Machines (Enforced in Code)

### 2.1 Order Payment Status
```text
PENDING_PAYMENT ──▶ PAID            (via online verify() == SUCCESS)
PENDING_PAYMENT ──▶ PAYMENT_FAILED  (via verify() == FAILED | TIMEOUT)
PENDING_PAYMENT ──▶ CANCELLED       (via user/staff cancel)
PENDING_PAYMENT ──▶ EXPIRED         (via 15-min reservation TTL expiry)
PAYMENT_FAILED  ──▶ PENDING_PAYMENT (via "Retry payment" creating a new attempt)
COD_PENDING     ──▶ PAID            (via staff "Mark COD Collected")
COD_PENDING     ──▶ CANCELLED       (via pre-ship cancel)
PAID            ──▶ REFUNDED        (via full refund credit note)
```

### 2.2 Payment Attempt Status
```text
INITIATED ──▶ PENDING ──▶ SUCCESS
                      ├──▶ FAILED   (Insufficient balance / Wrong PIN / Network error)
                      ├──▶ CANCELLED (User cancelled on gateway)
                      └──▶ TIMEOUT   (Gateway 30s timeout; triggers Query fallback)
```

---

## 3. Atomic & Idempotent Inventory Consistency

1. **Reserve on Checkout Start**:
   - Available stock = `on_hand - reserved`.
   - Before order creation, `InventoryReservationEngine.reserve()` verifies `available >= qty` for every line item in the chosen outlet. If any item lacks stock (including concurrent buyer race), the whole reservation aborts cleanly with zero partial mutations.
   - Reservation sets `order.reservationExpiresAt = now + 15 minutes` and increments `inventory.reserved += qty`.
2. **Deduct on Verified `SUCCESS` (Idempotent)**:
   - When `verify()` confirms `SUCCESS` (with matching `amountPoisha` and unique `trxId`), `InventoryReservationEngine.commitDeduction()` checks if `order.paymentStatus === 'PAID'` or `processedAttemptIds.has(attemptId)`.
   - If already processed, it **returns immediately without modifying stock** (idempotency invariant).
   - Otherwise, in one atomic step: `inventory.reserved -= qty`, `inventory.on_hand -= qty`, `order.paymentStatus = 'PAID'`, `order.fulfillmentStatus = 'confirmed'`, and a `stock_movements` ledger row (`reason: 'sale'`) is appended.
3. **Release on `FAILED` / `CANCELLED` / `TIMEOUT` / `EXPIRED`**:
   - If the user clicks **"Retry Payment"**, the existing reservation window can be re-validated if stock is still held, or re-reserved if expired.
   - If the reservation expires or the user cancels / switches away, `InventoryReservationEngine.release()` decrements `inventory.reserved -= qty` (clamped safely) and transitions `order.paymentStatus`.
4. **Restock on Cancel / Return**:
   - Cancelling a `PAID` or `COD_PENDING` order before `shipped` or processing a return increments `inventory.on_hand += qty` at the originating outlet and writes a `stock_movements` row (`reason: 'return' | 'cancel_restock'`).

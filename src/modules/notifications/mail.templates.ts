export interface MailContent {
  subject: string;
  text: string;
  html: string;
}

const BRAND_DARK = '#242424';
const BRAND_WINE = '#7C1F1A';
const BRAND_MUTED = '#686868';
const BRAND_BG = '#F7F6F3';
const BRAND_BORDER = '#E8E6E2';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Formats poisha as BDT with grouping, e.g. 215000 -> "BDT 2,150.00". */
export function formatBdt(poisha: number): string {
  const safe = Number.isFinite(poisha) ? Math.max(0, Math.round(poisha)) : 0;
  const taka = (safe / 100).toFixed(2);
  const [whole, fraction] = taka.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `BDT ${grouped}.${fraction}`;
}

function layout(
  brand: string,
  heading: string,
  paragraphs: string[],
  footerNote: string,
): string {
  const body = paragraphs
    .map(
      (text) =>
        `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:${BRAND_DARK};">${escapeHtml(text)}</p>`,
    )
    .join('');
  return [
    `<!doctype html><html><body style="margin:0;padding:24px;background:${BRAND_BG};font-family:Arial,Helvetica,sans-serif;">`,
    `<div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid ${BRAND_BORDER};border-radius:12px;overflow:hidden;">`,
    `<div style="background:${BRAND_WINE};padding:20px 24px;color:#FFFFFF;font-size:20px;font-weight:700;letter-spacing:0.08em;">${escapeHtml(brand)}</div>`,
    `<div style="padding:24px;">`,
    `<h1 style="margin:0 0 16px;font-size:18px;line-height:1.35;color:${BRAND_DARK};">${escapeHtml(heading)}</h1>`,
    body,
    `</div>`,
    `<div style="padding:14px 24px;border-top:1px solid ${BRAND_BORDER};font-size:12px;color:${BRAND_MUTED};">${escapeHtml(footerNote)}</div>`,
    `</div></body></html>`,
  ].join('');
}

function plain(lines: string[]): string {
  return lines.filter(Boolean).join('\n');
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  PENDING_PAYMENT: 'Pending payment',
  CONFIRMED: 'Confirmed',
  PACKED: 'Packed',
  DISPATCHED: 'Shipped',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  RETURNED: 'Returned',
  REFUNDED: 'Refunded',
};

export function orderStatusLabel(status: string): string {
  return ORDER_STATUS_LABELS[String(status ?? '').toUpperCase()] ?? status;
}

const RETURN_STATUS_LABELS: Record<string, string> = {
  REQUESTED: 'Requested',
  UNDER_REVIEW: 'Under review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PICKUP_SCHEDULED: 'Pickup scheduled',
  RECEIVED: 'Item received',
  REFUND_PENDING: 'Refund pending',
  REFUNDED: 'Refunded',
  EXCHANGE_PENDING: 'Exchange pending',
  EXCHANGED: 'Exchanged',
  CANCELLED: 'Cancelled',
};

export function returnStatusLabel(status: string): string {
  return RETURN_STATUS_LABELS[String(status ?? '').toUpperCase()] ?? status;
}

export function welcomeEmail(input: {
  name: string;
  appName: string;
  frontendUrl: string;
}): MailContent {
  const greeting = input.name?.trim() || 'there';
  const subject = `Welcome to ${input.appName}`;
  const paragraphs = [
    `Hello ${greeting},`,
    `Your ${input.appName} account is ready. Browse handloom favourites, track your orders, and collect loyalty points on every paid order.`,
    `Start shopping: ${input.frontendUrl}`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(
      input.appName,
      subject,
      paragraphs.slice(0, 2),
      `Visit us at ${input.frontendUrl}`,
    ),
  };
}

export function orderConfirmationEmail(input: {
  orderNumber: string;
  customerName: string;
  grandTotalPoisha: number;
  paymentMethod: string;
  paymentStatus: string;
  appName: string;
  frontendUrl: string;
}): MailContent {
  const subject = `Order ${input.orderNumber} confirmed`;
  const total = formatBdt(input.grandTotalPoisha);
  const paragraphs = [
    `Hello ${input.customerName?.trim() || 'there'},`,
    `Thank you for shopping with ${input.appName}. We received order ${input.orderNumber} for ${total} (${input.paymentMethod}, ${input.paymentStatus}).`,
    input.paymentStatus === 'PAID'
      ? 'Your payment is confirmed and we are preparing your parcel.'
      : 'Please complete the payment if you have not done so yet. We will confirm your parcel once payment is received.',
    `Track your order: ${input.frontendUrl}/track`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(
      input.appName,
      subject,
      paragraphs.slice(0, 3),
      `Track your order at ${input.frontendUrl}/track`,
    ),
  };
}

export function paymentReceivedEmail(input: {
  orderNumber: string;
  customerName: string;
  grandTotalPoisha: number;
  trxId?: string;
  appName: string;
  frontendUrl: string;
}): MailContent {
  const subject = `Payment received for order ${input.orderNumber}`;
  const total = formatBdt(input.grandTotalPoisha);
  const paragraphs = [
    `Hello ${input.customerName?.trim() || 'there'},`,
    `We have received ${total} for order ${input.orderNumber}${input.trxId ? ` (transaction ${input.trxId})` : ''}. Your order is now confirmed.`,
    `Loyalty points for this order will appear in your account once the payment is processed.`,
    `View your order: ${input.frontendUrl}/track`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(
      input.appName,
      subject,
      paragraphs.slice(0, 3),
      `Track your order at ${input.frontendUrl}/track`,
    ),
  };
}

export function orderStatusEmail(input: {
  orderNumber: string;
  customerName: string;
  fromStatus: string;
  toStatus: string;
  appName: string;
  frontendUrl: string;
}): MailContent {
  const toLabel = orderStatusLabel(input.toStatus);
  const subject = `Order ${input.orderNumber} is now ${toLabel}`;
  const paragraphs = [
    `Hello ${input.customerName?.trim() || 'there'},`,
    `Your order ${input.orderNumber} has moved from ${orderStatusLabel(input.fromStatus)} to ${toLabel}.`,
    input.toStatus === 'DELIVERED'
      ? 'We hope you love your purchase. You can now request a size exchange or return from your account.'
      : `Track the latest status: ${input.frontendUrl}/track`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(
      input.appName,
      subject,
      paragraphs.slice(0, 3),
      `Alpona order updates`,
    ),
  };
}

export function returnStatusEmail(input: {
  returnId: string;
  orderNumber?: string;
  customerName: string;
  type: 'RETURN' | 'EXCHANGE';
  status: string;
  adminNotes?: string;
  appName: string;
}): MailContent {
  const label = returnStatusLabel(input.status);
  const kind = input.type === 'EXCHANGE' ? 'Exchange' : 'Return';
  const orderRef = input.orderNumber ? ` for order ${input.orderNumber}` : '';
  const subject = `${kind} request ${input.returnId}${orderRef}: ${label}`;
  const paragraphs = [
    `Hello ${input.customerName?.trim() || 'there'},`,
    `Your ${kind.toLowerCase()} request ${input.returnId}${orderRef} is now marked "${label}".`,
    input.adminNotes ? `Note from our team: ${input.adminNotes}` : '',
    `If you have any questions, simply reply to this email.`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(
      input.appName,
      subject,
      paragraphs.filter(Boolean),
      `Alpona customer care`,
    ),
  };
}

export function newsletterWelcomeEmail(input: {
  email: string;
  appName: string;
  frontendUrl: string;
}): MailContent {
  const subject = `You're on the ${input.appName} list`;
  const paragraphs = [
    `Thanks for subscribing with ${input.email}.`,
    `You'll be the first to hear about new handloom collections, festive drops, and subscriber-only offers from ${input.appName}.`,
    `Browse the latest arrivals: ${input.frontendUrl}`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(
      input.appName,
      subject,
      paragraphs.slice(1, 2),
      `You received this email because ${input.email} subscribed at ${input.frontendUrl}.`,
    ),
  };
}

export function testEmail(input: {
  appName: string;
  frontendUrl: string;
}): MailContent {
  const subject = `${input.appName} email delivery test`;
  const paragraphs = [
    `This is a test message confirming that ${input.appName} email notifications are configured.`,
    `Storefront: ${input.frontendUrl}`,
  ];
  return {
    subject,
    text: plain(paragraphs),
    html: layout(input.appName, subject, paragraphs, `Alpona notifications`),
  };
}

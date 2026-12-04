import { createHmac, timingSafeEqual } from 'node:crypto';
import { AccessError } from '../identity/credentials.ts';

export interface PaymentObservation {
  orderId: string;
  sessionId: string;
  paymentId: string | null;
  status: 'open' | 'paid' | 'expired' | 'failed';
  amount: number;
  currency: string;
  url: string | null;
}

export interface PaymentProvider {
  create(order: { id: string; eventId: string; reservationId: string; amount: number; currency: string }): Promise<PaymentObservation>;
  retrieve(sessionId: string): Promise<PaymentObservation>;
  expire(sessionId: string): Promise<void>;
  refund(paymentId: string): Promise<'pending' | 'succeeded' | 'failed'>;
}

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const sessionId = /^cs_test_[a-zA-Z0-9]+$/;
const paymentId = /^pi_[a-zA-Z0-9]+$/;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

function checkoutUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  const url = new URL(value);
  if (url.origin !== 'https://checkout.stripe.com' || url.username || url.password) throw new Error('Invalid Stripe Checkout URL');
  return url.href;
}

function observe(value: unknown, eventType?: string): PaymentObservation {
  const row = object(value);
  const id = row.id;
  const order = row.client_reference_id;
  const currency = row.currency;
  const amount = row.amount_total;
  const payment = row.payment_intent;
  if (row.livemode !== false || row.mode !== 'payment' || typeof id !== 'string' || !sessionId.test(id) ||
      typeof order !== 'string' || !uuid.test(order) || object(row.metadata).order_id !== order ||
      typeof currency !== 'string' || !/^[a-z]{3}$/.test(currency) || typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) || amount < 0 || (payment !== null && (typeof payment !== 'string' || !paymentId.test(payment))) ||
      !['open', 'complete', 'expired'].includes(String(row.status)) || !['paid', 'unpaid', 'no_payment_required'].includes(String(row.payment_status))) {
    throw new Error('Invalid Stripe Checkout Session');
  }
  const status = row.payment_status === 'paid' && payment ? 'paid' : row.status === 'expired' ? 'expired'
    : eventType === 'checkout.session.async_payment_failed' ? 'failed' : 'open';
  return { orderId: order, sessionId: id, paymentId: payment as string | null, status, amount, currency: currency.toUpperCase(),
    url: !eventType && row.status === 'open' ? checkoutUrl(row.url) : null };
}

const checkoutEvents = new Set(['checkout.session.completed', 'checkout.session.expired',
  'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed']);

export function verifyStripeEvent(raw: Buffer, signature: unknown, secret: string, now = Math.floor(Date.now() / 1000)) {
  const invalid = () => new AccessError(400, 'invalid_webhook_signature');
  if (typeof signature !== 'string' || signature.length > 4096) throw invalid();
  const parts = signature.split(',').map((part) => part.trim());
  const times = parts.filter((value) => /^t=\d+$/.test(value));
  const time = Number(times[0]?.slice(2));
  if (times.length !== 1 || !Number.isSafeInteger(time) || Math.abs(now - time) > 300) throw invalid();
  const expected = createHmac('sha256', secret).update(`${time}.`).update(raw).digest();
  if (!parts.some((part) => /^v1=[\da-f]{64}$/i.test(part) && timingSafeEqual(expected, Buffer.from(part.slice(3), 'hex')))) throw invalid();
  try {
    const event = object(JSON.parse(raw.toString('utf8')));
    if (event.livemode !== false || event.account != null || event.context != null) throw new AccessError(400, 'invalid_webhook_scope');
    if (typeof event.id !== 'string' || !/^evt_[a-zA-Z0-9]+$/.test(event.id) || typeof event.type !== 'string') throw new Error();
    if (!checkoutEvents.has(event.type)) return { id: event.id, observation: null };
    const session = object(object(event.data).object);
    // The account can host unrelated Stripe Checkout integrations.
    if (object(session.metadata).order_id == null) return { id: event.id, observation: null };
    return { id: event.id, observation: observe(session, event.type) };
  } catch (error) {
    if (error instanceof AccessError) throw error;
    throw new AccessError(400, 'invalid_webhook_event');
  }
}

export class StripeRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Stripe returned HTTP ${status}`);
    this.status = status;
  }
}

export function stripeProvider(key: string, origin: string, transport = fetch): PaymentProvider {
  if (!/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(key)) throw new Error('Stripe Checkout requires a test-mode secret key');
  async function request(path: string, params?: URLSearchParams, idempotency?: string) {
    const headers = new Headers({ Authorization: `Bearer ${key}`, 'Stripe-Version': '2026-11-18.endive' });
    if (idempotency) headers.set('Idempotency-Key', idempotency);
    const response = await transport(`https://api.stripe.com/v1/${path}`, {
      method: params ? 'POST' : 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(6000), ...(params ? { body: params } : {}),
    });
    if (!response.ok) throw new StripeRequestError(response.status);
    return response.json() as Promise<unknown>;
  }

  return {
    async create(order) {
      const page = `${origin}/checkout/${order.eventId}/${order.reservationId}`;
      const params = new URLSearchParams({ mode: 'payment', success_url: page, cancel_url: page,
        client_reference_id: order.id, 'metadata[order_id]': order.id, 'allowed_payment_method_types[0]': 'card',
        'adaptive_pricing[enabled]': 'false',
        'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': order.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': String(order.amount), 'line_items[0][price_data][product_data][name]': 'EventSeat tickets',
      });
      return observe(await request('checkout/sessions', params, `checkout-${order.id}`));
    },
    async retrieve(id) {
      if (!sessionId.test(id)) throw new Error('Invalid Checkout Session ID');
      return observe(await request(`checkout/sessions/${id}`));
    },
    async expire(id) {
      if (!sessionId.test(id)) throw new Error('Invalid Checkout Session ID');
      await request(`checkout/sessions/${id}/expire`, new URLSearchParams(), `expire-${id}`);
    },
    async refund(id) {
      if (!paymentId.test(id)) throw new Error('Invalid PaymentIntent ID');
      const page = object(await request(`refunds?payment_intent=${id}&limit=100`));
      const existing = Array.isArray(page.data) ? page.data.map(object).find((refund) =>
        object(refund.metadata).eventseat_recovery === id) : undefined;
      const refund = existing ?? object(await request('refunds', new URLSearchParams({ payment_intent: id,
        'metadata[eventseat_recovery]': id }), `refund-${id}`));
      if (refund.status === 'succeeded') return 'succeeded';
      if (refund.status === 'pending' || refund.status === 'requires_action') return 'pending';
      return 'failed';
    },
  };
}

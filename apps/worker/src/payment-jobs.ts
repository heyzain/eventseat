import type { Pool } from 'pg';
import type { PaymentProvider } from '../../../packages/core/src/commerce/stripe.ts';
import { StripeRequestError } from '../../../packages/core/src/commerce/stripe.ts';
import { paymentStore } from '../../../packages/db/src/payment-store.ts';

export function paymentJobs(pool: Pool, gateway: PaymentProvider, ticketKey: string) {
  const store = paymentStore(pool, ticketKey);

  async function orders() {
    const candidates = await store.claimOrders();
    await settle(candidates.map(async (order) => {
      if (order.provider_session_id) {
        let session = await gateway.retrieve(order.provider_session_id);
        if (session.orderId !== order.id) throw new Error('Checkout Session order mismatch');
        if (session.status === 'open' && !order.eligible && session.url) {
          await gateway.expire(session.sessionId).catch((error) => {
            if (!(error instanceof StripeRequestError) || error.status !== 400) throw error;
          });
          session = await gateway.retrieve(session.sessionId);
          if (session.orderId !== order.id) throw new Error('Checkout Session order mismatch');
        }
        await store.observe(session);
        return;
      }
      if (!order.eligible && !order.recoverable) {
        await store.stopOrder(order.id);
        return;
      }
      try {
        const session = await gateway.create({ id: order.id, eventId: order.event_id, reservationId: order.reservation_id,
          amount: Number(order.total_minor), currency: order.currency });
        if (session.orderId !== order.id) throw new Error('Checkout Session order mismatch');
        const matches = session.amount === Number(order.total_minor) && session.currency === order.currency;
        const available = await store.attach(order.id, session.sessionId, matches ? session.url : null);
        if (session.status === 'open' && session.url && !available) {
          await gateway.expire(session.sessionId);
        }
        await store.observe(session);
      } catch (error) {
        if (error instanceof StripeRequestError && error.status === 400) await store.stopOrder(order.id);
        else throw error;
      }
    }), 'Stripe Checkout reconciliation deferred.');
  }

  async function events() {
    await settle((await store.claimEvents()).map(async ({ provider_event_id: id, observation }) => {
      await store.observe(observation);
      await store.finishEvent(id);
    }), 'Stripe webhook processing deferred.');
  }

  async function refunds() {
    await settle((await store.claimRefunds()).map(async ({ provider_payment_id: id }) => {
      const result = await gateway.refund(id);
      if (result === 'pending') return;
      await store.finishRefund(id, result === 'succeeded' ? 'REFUNDED' : 'REFUND_FAILED');
      if (result === 'failed') process.stderr.write('Stripe capture recovery requires manual review.\n');
    }), 'Stripe refund recovery deferred.');
  }

  return { orders, events, refunds };
}

async function settle(work: Promise<unknown>[], message: string) {
  const results = await Promise.allSettled(work);
  if (results.some(({ status }) => status === 'rejected')) process.stderr.write(`${message}\n`);
}

export function startPaymentJobs(pool: Pool, gateway: PaymentProvider, ticketKey: string) {
  const jobs = paymentJobs(pool, gateway, ticketKey);
  const running = new Map<keyof typeof jobs, Promise<void>>();
  const timer = setInterval(() => {
    for (const name of ['orders', 'events', 'refunds'] as const) {
      if (running.has(name)) continue;
      running.set(name, jobs[name]().catch(() => { process.stderr.write('Payment job polling deferred.\n'); })
        .finally(() => { running.delete(name); }));
    }
  }, 1000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await Promise.all(running.values());
  };
}

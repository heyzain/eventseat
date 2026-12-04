import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';

test('Stripe webhook verification authenticates exact bytes and rejects live or connected-account events', async () => {
  const { verifyStripeEvent } = await import('../../packages/core/src/commerce/stripe.ts');
  const secret = 'whsec_fixture';
  const now = 1_800_000_000;
  const orderId = randomUUID();
  const session = { id: 'cs_test_valid', mode: 'payment', status: 'complete', payment_status: 'unpaid',
    livemode: false, client_reference_id: orderId, metadata: { order_id: orderId }, currency: 'usd', amount_total: 700, payment_intent: 'pi_A' };
  const event = { id: 'evt_valid', livemode: false, type: 'checkout.session.completed', data: { object: session } };
  function sign(body, time = now) {
    return `t=${time},v1=${createHmac('sha256', secret).update(`${time}.`).update(body).digest('hex')}`;
  }
  const raw = Buffer.from(JSON.stringify(event));
  assert.deepEqual(verifyStripeEvent(raw, sign(raw), secret, now), {
    id: 'evt_valid', observation: { orderId, sessionId: 'cs_test_valid', paymentId: 'pi_A', status: 'open', amount: 700, currency: 'USD', url: null },
  });
  assert.throws(() => verifyStripeEvent(Buffer.concat([raw, Buffer.from(' ')]), sign(raw), secret, now), { code: 'invalid_webhook_signature' });
  assert.throws(() => verifyStripeEvent(raw, sign(raw, now - 301), secret, now), { code: 'invalid_webhook_signature' });
  for (const extra of [{ livemode: true }, { account: 'acct_other' }]) {
    const invalid = Buffer.from(JSON.stringify({ ...event, ...extra }));
    assert.throws(() => verifyStripeEvent(invalid, sign(invalid), secret, now), { code: 'invalid_webhook_scope' });
  }
});

test('ticket signing config rejects an empty or short explicit key', async () => {
  const { ticketSigningKey } = await import('../../packages/core/src/commerce/credential.ts');
  const existingKey = 'a'.repeat(32);
  assert.equal(ticketSigningKey(undefined, existingKey), existingKey);
  assert.throws(() => ticketSigningKey('', existingKey), /at least 32 bytes/);
  assert.throws(() => ticketSigningKey('too short', existingKey), /at least 32 bytes/);
});

test('Stripe session create retries use the same test request and only server-quoted money', async () => {
  const { stripeProvider } = await import('../../packages/core/src/commerce/stripe.ts');
  const origin = 'http://127.0.0.1:3000';
  const order = { id: randomUUID(), eventId: randomUUID(), reservationId: randomUUID(), amount: 2500, currency: 'USD' };
  const requests = [];
  const provider = stripeProvider('sk_test_fixture', origin, async (url, options) => {
    requests.push({ url, key: options.headers.get('idempotency-key'), form: options.body.toString() });
    if (requests.length === 1) throw Error('connection lost');
    return Response.json({ id: 'cs_test_fixture', mode: 'payment', status: 'open', payment_status: 'unpaid',
      amount_total: 2500, currency: 'usd', payment_intent: null, client_reference_id: order.id,
      metadata: { order_id: order.id }, livemode: false, url: 'https://checkout.stripe.com/c/pay/fixture' });
  });
  assert.throws(() => stripeProvider('sk_live_fixture', origin), /test-mode/);
  await assert.rejects(provider.create(order), /connection lost/);
  assert.equal((await provider.create(order)).status, 'open');
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].url, 'https://api.stripe.com/v1/checkout/sessions');
  const params = new URLSearchParams(requests[0].form);
  assert.equal(params.get('allowed_payment_method_types[0]'), 'card');
  assert.equal(params.has('payment_method_types[0]'), false);
  assert.equal(params.get('adaptive_pricing[enabled]'), 'false');
  assert.equal(params.get('line_items[0][price_data][unit_amount]'), '2500');
  assert.equal(params.get('client_reference_id'), order.id);
  assert.equal(params.get('success_url'), `${origin}/checkout/${order.eventId}/${order.reservationId}`);
});

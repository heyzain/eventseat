import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { migrateDatabase } from '../../packages/db/src/migrate.ts';
import { venueStore } from '../../packages/db/src/venue-store.ts';
import { eventPublishingStore } from '../../packages/db/src/event-publishing-store.ts';
import { inventoryReadStore } from '../../packages/db/src/inventory-read.ts';
import { inventoryFanout, publishInventoryOutbox } from '../../packages/db/src/inventory-fanout.ts';
import { inventoryStream } from '../../apps/api/src/routes/inventory-stream.ts';

function databaseUrl(name, user) {
  assert.ok(process.env[name], `${name} is required. See docs/LOCAL-DEVELOPMENT.md.`);
  const url = new URL(process.env[name]);
  assert.equal(url.pathname, '/eventseat_test');
  assert.equal(url.username, user);
  return url;
}

async function fixture(t, accountCap, gaCapacity = 6) {
  const migrator = databaseUrl('TEST_DATABASE_URL', 'eventseat_migrator');
  const api = databaseUrl('TEST_API_DATABASE_URL', 'eventseat_api');
  const worker = databaseUrl('TEST_WORKER_DATABASE_URL', 'eventseat_worker');
  assert.equal(api.host, migrator.host);
  assert.equal(worker.host, migrator.host);
  const schema = `eventseat_test_${randomBytes(8).toString('hex')}`;
  await migrateDatabase(migrator.href, schema);
  const options = `-c search_path=${schema},pg_catalog`;
  const owner = new Pool({ connectionString: migrator.href, options, connectionTimeoutMillis: 2000 });
  const pool = new Pool({ connectionString: api.href, options, max: 16, connectionTimeoutMillis: 10000 });
  const workerPool = new Pool({ connectionString: worker.href, options, connectionTimeoutMillis: 2000 });
  t.after(async () => {
    await Promise.all([pool.end(), workerPool.end()]);
    try {
      await owner.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await owner.end();
    }
  });

  const buyers = async (count) => (await owner.query(`INSERT INTO users(email,password_hash,email_verified_at)
    SELECT gen_random_uuid() || '@example.test','test-only',clock_timestamp() FROM generate_series(1,$1::int)
    RETURNING id,email`, [count])).rows.map((row) => ({ ...row, verified: true }));
  const [organizer] = await buyers(1);
  const org = (await owner.query(`INSERT INTO organizations(name,verified_status) VALUES ('Reservation fixtures','APPROVED') RETURNING id`)).rows[0].id;
  await owner.query("INSERT INTO organization_members(organization_id,user_id,member_role) VALUES ($1,$2,'OWNER')", [org, organizer.id]);
  const venues = venueStore(pool);
  const publishing = eventPublishingStore(pool);
  const venue = await venues.create(organizer, org, { name: 'Fixture venue', city: 'Lahore', timezone: 'Asia/Karachi' });
  const layout = { sections: [
    { name: 'Orchestra', type: 'RESERVED', seats: Array.from({ length: 8 }, (_, index) => ({
      row: 'A', number: String(index + 1), x: index * 24, y: 0, accessible: false,
    })) },
    { name: 'Floor', type: 'GENERAL_ADMISSION', capacity: gaCapacity },
  ] };
  await venues.saveDraftLayout(organizer, org, venue.id, layout);
  const version = await venues.publishLayoutVersion(organizer, org, venue.id, layout);
  const time = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
  const draft = { venueId: venue.id, versionId: version.id, title: 'Booking test event', description: 'Test fixture for reservation races',
    category: 'Live Music', currency: 'PKR', saleStartsAt: time(-1), saleEndsAt: time(1), eventStartsAt: time(2), eventEndsAt: time(3),
    tiers: [{ name: 'Reserved', priceMinor: 10000, colorHex: '#C5F59B' }, { name: 'Standing', priceMinor: 8000, colorHex: '#8E9692' }],
    sections: [{ name: 'Orchestra', tier: 'Reserved' }, { name: 'Floor', tier: 'Standing' }],
  };
  async function publish(title) {
    const input = { ...draft, title };
    const { id } = await publishing.save(organizer, org, null, input);
    await publishing.publish(organizer, org, id, input);
    return id;
  }
  const event = await publish(draft.title);
  const seats = (await owner.query('SELECT id FROM event_seats WHERE event_id=$1 ORDER BY id', [event])).rows.map(({ id }) => id);
  const { section_id: sectionId, tier_id: tierId } = (await owner.query('SELECT section_id,tier_id FROM ga_tier_inventory WHERE event_id=$1', [event])).rows[0];
  const { reservationStore } = await import('../../packages/db/src/reservation-store.ts');
  const store = reservationStore(pool, accountCap);
  const ga = (quantity) => ({ sectionId, tierId, quantity });
  const reserve = (buyer, seatIds, generalAdmission = [], key = randomUUID()) => store.reserve(event, buyer.id, key, { seatIds, generalAdmission });
  return { owner, pool, store, worker: reservationStore(workerPool), workerPool, reader: inventoryReadStore(pool),
    event, seats, ga, buyers, publish, reserve, organizer, org, publishing };
}

test('promo configuration is scoped and audited, and an ended promo cannot start checkout', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer] = await f.buyers(1);
  const raw = { code: 'early', discountBps: 1000, usageLimit: 100, perBuyerLimit: 1, active: true };
  await assert.rejects(f.publishing.savePromo(buyer, f.org, f.event, raw), { code: 'not_found' });
  const promo = await f.publishing.savePromo(f.organizer, f.org, f.event, raw);
  assert.equal(promo.code, 'EARLY');
  const hold = await f.reserve(buyer, [f.seats[0]]);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const checkout = checkoutStore(f.pool);
  const quote = await checkout.preview(f.event, hold.id, buyer.id, 'EARLY');
  await f.publishing.savePromo(f.organizer, f.org, f.event, { ...raw, endsAt: new Date(Date.now() - 60_000).toISOString() });
  await assert.rejects(checkout.create(f.event, hold.id, buyer.id, randomUUID(), { promoCode: 'EARLY', quoteKey: quote.quoteKey }),
    { code: 'promo_expired' });
  assert.equal((await f.owner.query("SELECT id FROM audit_log WHERE action='event.promo_saved'")).rowCount, 2);
});

test('checkout snapshots server pricing and a retry creates exactly one order and promo claim', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer, outsider] = await f.buyers(2);
  const hold = await f.reserve(buyer, [f.seats[0]], [f.ga(2)]);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const store = checkoutStore(f.pool);
  await f.owner.query(`INSERT INTO promo_codes(event_id,code,discount_bps,usage_limit,per_buyer_limit)
    VALUES ($1,'EARLY',1250,2,1)`, [f.event]);
  await assert.rejects(store.preview(f.event, hold.id, outsider.id, null), { code: 'not_found' });
  const quote = await store.preview(f.event, hold.id, buyer.id, ' early ');
  assert.deepEqual(quote.price, { currency: 'PKR', subtotalMinor: 26000, discountMinor: 3250, feesMinor: 0, taxMinor: 0, totalMinor: 22750 });
  assert.equal((await f.owner.query('SELECT reserved_count FROM promo_codes')).rows[0].reserved_count, 0);
  const key = randomUUID();
  await assert.rejects(store.create(f.event, hold.id, buyer.id, key, { promoCode: 'EARLY', quoteKey: '0'.repeat(64) }), { code: 'quote_changed' });
  assert.equal((await f.store.get(f.event, hold.id, buyer.id)).status, 'ACTIVE');
  const input = { promoCode: 'EARLY', quoteKey: quote.quoteKey };
  const orders = await Promise.all(Array.from({ length: 8 }, () => store.create(f.event, hold.id, buyer.id, key, input)));
  assert.equal(new Set(orders.map(({ id }) => id)).size, 1);
  assert.deepEqual(orders[0].price, quote.price);
  assert.equal(Date.parse(orders[0].deadlineAt) - Date.parse(hold.expiresAt), 120000);
  await assert.rejects(store.create(f.event, hold.id, buyer.id, key, { ...input, promoCode: null }), { code: 'idempotency_conflict' });
  await assert.rejects(store.create(f.event, hold.id, buyer.id, randomUUID(), input), { code: 'checkout_exists' });
  assert.equal((await f.owner.query('SELECT reserved_count FROM promo_codes')).rows[0].reserved_count, 1);
  assert.equal((await f.owner.query('SELECT count(*)::int AS count FROM order_items')).rows[0].count, 2);
  await assert.rejects(f.pool.query('UPDATE orders SET total_minor=1'), { code: '42501' });
  const outsideHold = await f.reserve(outsider, [f.seats[1]]);
  await assert.rejects(f.pool.query(`INSERT INTO order_items(order_id,reservation_id,reservation_item_id,quantity,unit_price_minor)
    SELECT $1,$2,id,quantity,price_minor FROM reservation_items WHERE reservation_id=$3`, [orders[0].id, hold.id, outsideHold.id]),
  { code: '23503' });
});

test('500 checkout contenders claim at most 100 promo uses and expired claims are reclaimed', { timeout: 120000 }, async (t) => {
  const f = await fixture(t, 2, 501);
  const buyers = await f.buyers(501);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const store = checkoutStore(f.pool);
  await f.owner.query(`INSERT INTO promo_codes(event_id,code,discount_bps,usage_limit,per_buyer_limit)
    VALUES ($1,'LIMITED',1000,100,1)`, [f.event]);
  const holds = await Promise.all(buyers.map((buyer) => f.reserve(buyer, [], [f.ga(1)])));
  const quotes = await Promise.all(holds.map((hold, index) => store.preview(f.event, hold.id, buyers[index].id, 'LIMITED')));
  const { wins, losses } = split(await Promise.allSettled(holds.slice(0, 500).map((hold, index) => store.create(
    f.event, hold.id, buyers[index].id, randomUUID(), { promoCode: 'LIMITED', quoteKey: quotes[index].quoteKey },
  ))));
  assert.equal(wins.length, 100);
  assert.equal(losses.length, 400);
  assert.ok(losses.every(({ code }) => code === 'promo_unavailable'));
  const [winner] = (await f.owner.query('SELECT reservation_id FROM orders WHERE id=$1', [wins[0].id])).rows;
  await ageHold(f.owner, winner.reservation_id, '-13 minutes');
  const checkout = await store.create(f.event, holds[500].id, buyers[500].id, randomUUID(), { promoCode: 'LIMITED', quoteKey: quotes[500].quoteKey });
  assert.equal(checkout.status, 'PENDING');
  assert.equal((await f.owner.query('SELECT reserved_count FROM promo_codes')).rows[0].reserved_count, 100);
  assert.equal((await f.owner.query("SELECT count(*)::int AS count FROM promo_redemptions WHERE status='RELEASED'")).rows[0].count, 1);
});

test('verified payment replay issues one ticket per unit and routes extra captures to refund recovery', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer] = await f.buyers(1);
  const hold = await f.reserve(buyer, [f.seats[0]], [f.ga(2)]);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const { paymentStore } = await import('../../packages/db/src/payment-store.ts');
  const checkout = checkoutStore(f.pool);
  const payment = paymentStore(f.workerPool, 'fixture-key');
  await f.owner.query(`INSERT INTO promo_codes(event_id,code,discount_bps,usage_limit,per_buyer_limit)
    VALUES ($1,'EARLY',1000,1,1)`, [f.event]);
  const order = await createOrder(checkout, f.event, hold.id, buyer.id, 'EARLY');
  const observed = { orderId: order.id, sessionId: 'cs_test_A', paymentId: 'pi_A', status: 'paid', amount: order.price.totalMinor, currency: 'PKR', url: null };
  const url = 'https://checkout.stripe.com/c/pay/test';
  assert.deepEqual(await Promise.all([payment.attach(order.id, observed.sessionId, url), payment.attach(order.id, observed.sessionId, url)]),
    [true, true], 'Reattaching the same eligible Stripe Session must not tell either worker to expire it');
  await f.owner.query(`CREATE FUNCTION fail_ticket_issue() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'test failure during ticket issue'; END; $$;
    CREATE TRIGGER fail_ticket_issue BEFORE INSERT ON tickets FOR EACH ROW EXECUTE FUNCTION fail_ticket_issue()`);
  await assert.rejects(payment.observe(observed), { code: 'P0001' });
  assert.equal((await checkout.get(f.event, hold.id, buyer.id)).status, 'PENDING');
  assert.equal((await f.owner.query('SELECT id FROM orders WHERE status=\'PAID\'')).rowCount, 0);
  assert.equal((await f.owner.query('SELECT provider_payment_id FROM payment_captures')).rowCount, 0);
  await f.owner.query('DROP TRIGGER fail_ticket_issue ON tickets');
  await Promise.all(Array.from({ length: 10 }, () => payment.observe(observed)));
  const status = await checkout.get(f.event, hold.id, buyer.id);
  assert.equal(status.status, 'PAID');
  const tickets = await f.owner.query('SELECT credential_hash FROM tickets WHERE order_id=$1', [order.id]);
  assert.equal(tickets.rowCount, 3);
  assert.equal(new Set(tickets.rows.map(({ credential_hash }) => credential_hash)).size, 3);
  assert.equal((await f.owner.query('SELECT status FROM event_seats WHERE id=$1', [f.seats[0]])).rows[0].status, 'SOLD');
  assert.deepEqual((await f.owner.query('SELECT reserved_count,redeemed_count FROM promo_codes')).rows[0], { reserved_count: 0, redeemed_count: 1 });
  await payment.observe({ ...observed, paymentId: 'pi_B', sessionId: 'cs_test_B' });
  assert.deepEqual((await f.owner.query('SELECT provider_payment_id,status FROM payment_captures ORDER BY provider_payment_id')).rows,
    [{ provider_payment_id: 'pi_A', status: 'APPLIED' }, { provider_payment_id: 'pi_B', status: 'REFUND_PENDING' }]);
  const { captureReceiptMail } = await import('../../packages/db/src/account-mail.ts');
  await assert.rejects(captureReceiptMail(f.workerPool, async () => { throw Error('temporary file failure'); }), /temporary file failure/);
  const receipts = [];
  await Promise.all([captureReceiptMail(f.workerPool, async (receipt) => receipts.push(receipt)),
    captureReceiptMail(f.workerPool, async (receipt) => receipts.push(receipt))]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].email, buyer.email);
  assert.equal(receipts[0].total_minor, String(order.price.totalMinor));
});

test('a verified capture after inventory reclaim cannot sell the new buyer’s seat', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [first, second] = await f.buyers(2);
  const hold = await f.reserve(first, [f.seats[0]]);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const { paymentStore } = await import('../../packages/db/src/payment-store.ts');
  const order = await createOrder(checkoutStore(f.pool), f.event, hold.id, first.id, null);
  const payment = paymentStore(f.workerPool, 'fixture-key');
  await payment.attach(order.id, 'cs_test_A', 'https://checkout.stripe.com/c/pay/test');
  await ageHold(f.owner, hold.id, '-13 minutes');
  const recovered = await f.reserve(second, [f.seats[0]]);
  const observed = { orderId: order.id, sessionId: 'cs_test_A', paymentId: 'pi_A', status: 'paid', amount: order.price.totalMinor, currency: 'PKR', url: null };
  await payment.observe(observed);
  assert.equal((await f.owner.query('SELECT status FROM payment_captures')).rows[0].status, 'REFUND_PENDING');
  assert.equal((await f.owner.query('SELECT id FROM tickets')).rowCount, 0);
  assert.equal((await f.owner.query('SELECT active_reservation_id FROM event_seats WHERE id=$1', [f.seats[0]])).rows[0].active_reservation_id, recovered.id);
  assert.equal((await checkoutStore(f.pool).get(f.event, hold.id, first.id)).paymentUrl, null);
});

test('accepting a transfer requires the intended recipient and rotates the ticket credential once', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer, recipient, outsider] = await f.buyers(3);
  const hold = await f.reserve(buyer, [f.seats[0]]);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const { paymentStore } = await import('../../packages/db/src/payment-store.ts');
  const { walletStore } = await import('../../packages/db/src/wallet-store.ts');
  const order = await createOrder(checkoutStore(f.pool), f.event, hold.id, buyer.id, null);
  const payment = paymentStore(f.workerPool, 'fixture-key');
  await payment.attach(order.id, 'cs_test_A', null);
  await payment.observe({ orderId: order.id, sessionId: 'cs_test_A', paymentId: 'pi_A', status: 'paid', amount: order.price.totalMinor,
    currency: 'PKR', url: null });
  const wallet = walletStore(f.pool, 'fixture-key');
  const [ticket] = (await wallet.list(buyer.id)).tickets;
  const original = await wallet.credential(ticket.id, buyer.id);
  await assert.rejects(wallet.credential(ticket.id, outsider.id), { code: 'not_found' });
  const key = randomUUID();
  const invites = await Promise.all([wallet.startTransfer(ticket.id, buyer.id, recipient.email, key),
    wallet.startTransfer(ticket.id, buyer.id, recipient.email, key)]);
  assert.equal(invites[0].id, invites[1].id);
  await assert.rejects(wallet.acceptTransfer(invites[0].id, outsider.id), { code: 'not_found' });
  assert.equal((await wallet.list(recipient.id)).incoming.length, 1);
  await Promise.all([wallet.acceptTransfer(invites[0].id, recipient.id), wallet.acceptTransfer(invites[0].id, recipient.id)]);
  const rotated = await wallet.credential(ticket.id, recipient.id);
  assert.notEqual(rotated, original);
  await assert.rejects(wallet.credential(ticket.id, buyer.id), { code: 'not_found' });
  assert.equal((await wallet.list(recipient.id)).incoming.length, 0);
  assert.equal((await wallet.list(buyer.id)).receipts[0].id, order.id);
});

test('worker recovers a timed-out session create, expires it after the hold, and deduplicates a late webhook', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer] = await f.buyers(1);
  const hold = await f.reserve(buyer, [f.seats[0]]);
  const { checkoutStore } = await import('../../packages/db/src/checkout-store.ts');
  const { enqueueVerifiedEvent } = await import('../../packages/db/src/payment-store.ts');
  const { paymentJobs } = await import('../../apps/worker/src/payment-jobs.ts');
  const checkout = checkoutStore(f.pool);
  const order = await createOrder(checkout, f.event, hold.id, buyer.id, null);
  const session = { orderId: order.id, sessionId: 'cs_test_A', paymentId: null, status: 'open', amount: order.price.totalMinor,
    currency: 'PKR', url: 'https://checkout.stripe.com/c/pay/test' };
  const attempted = [];
  let expired = false;
  const refunds = [];
  const jobs = paymentJobs(f.workerPool, {
    async create(input) {
      attempted.push(input.id);
      if (attempted.length === 1) throw Error('timeout after remote commit');
      return session;
    },
    async retrieve() { return { ...session, status: expired ? 'expired' : 'open', url: expired ? null : session.url }; },
    async expire() { expired = true; },
    async refund(id) { refunds.push(id); return 'succeeded'; },
  }, 'fixture-key');
  await jobs.orders();
  await ageHold(f.owner, hold.id, '-13 minutes');
  await f.owner.query('UPDATE orders SET payment_next_attempt_at=clock_timestamp() WHERE id=$1', [order.id]);
  await jobs.orders();
  assert.deepEqual(attempted, [order.id, order.id]);
  assert.equal(expired, true);
  assert.equal((await checkout.get(f.event, hold.id, buyer.id)).paymentUrl, null);
  const captured = { ...session, paymentId: 'pi_A', status: 'paid', url: null };
  await Promise.all(Array.from({ length: 10 }, () => enqueueVerifiedEvent(f.pool, 'evt_late', captured)));
  await jobs.events();
  await jobs.refunds();
  assert.equal((await f.owner.query('SELECT id FROM tickets')).rowCount, 0);
  assert.equal((await f.owner.query('SELECT provider_event_id FROM webhook_events WHERE processed_at IS NOT NULL')).rowCount, 1);
  assert.deepEqual(refunds, ['pi_A']);
  assert.equal((await f.owner.query('SELECT status FROM payment_captures')).rows[0].status, 'REFUNDED');
  const { rows: audit } = await f.owner.query(`SELECT actor_id,organization_id,target_id FROM audit_log
    WHERE action='payment.recovery_refunded'`);
  assert.deepEqual(audit, [{ actor_id: null, organization_id: f.org, target_id: order.id }]);
});

async function createOrder(checkout, event, hold, buyer, promoCode) {
  const { quoteKey } = await checkout.preview(event, hold, buyer, promoCode);
  return checkout.create(event, hold, buyer, randomUUID(), { promoCode, quoteKey });
}

function split(outcomes) {
  return {
    wins: outcomes.filter((result) => result.status === 'fulfilled').map(({ value }) => value),
    losses: outcomes.filter((result) => result.status === 'rejected').map(({ reason }) => reason),
  };
}

test('100 buyers contend for one seat, one allocation and one outbox revision commit', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const { wins, losses } = split(await Promise.allSettled((await f.buyers(100)).map((buyer) => f.reserve(buyer, [f.seats[0]]))));
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 99);
  assert.ok(losses.every(({ status, code }) => status === 409 && code === 'inventory_conflict'));
  assert.equal(Date.parse(wins[0].expiresAt) - Date.parse(wins[0].createdAt), 600000);
  const projection = await f.owner.query(`SELECT seat.status,seat.active_reservation_id,allocation.reservation_id
    FROM event_seats seat JOIN seat_allocations allocation ON allocation.event_seat_id=seat.id AND allocation.closed_at IS NULL
    WHERE seat.id=$1`, [f.seats[0]]);
  assert.deepEqual(projection.rows, [{ status: 'HELD', active_reservation_id: wins[0].id, reservation_id: wins[0].id }]);
  assert.equal((await f.owner.query('SELECT count(*)::int AS count FROM inventory_outbox WHERE event_id=$1', [f.event])).rows[0].count, 1);
});

test('overlapping six-seat sets commit all or none and projected status cannot drift', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [first, second] = await f.buyers(2);
  const { wins, losses } = split(await Promise.allSettled([
    f.reserve(first, f.seats.slice(0, 6)), f.reserve(second, f.seats.slice(2)),
  ]));
  assert.equal(wins.length, 1);
  assert.equal(losses[0]?.code, 'inventory_conflict');
  assert.deepEqual((await f.owner.query('SELECT status,count(*)::int AS count FROM event_seats WHERE event_id=$1 GROUP BY status ORDER BY status', [f.event])).rows,
    [{ status: 'AVAILABLE', count: 2 }, { status: 'HELD', count: 6 }]);
  const selected = (await f.owner.query('SELECT event_seat_id FROM seat_allocations WHERE reservation_id=$1', [wins[0].id])).rows;
  assert.equal(selected.length, 6);
  await assert.rejects(f.owner.query("UPDATE event_seats SET status='AVAILABLE', active_reservation_id=NULL, held_until=NULL WHERE id=$1", [selected[0].event_seat_id]), { code: '23514' });
});

test('PostgreSQL forbids a second open allocation and rolls back a failed outbox write', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [first, second, third] = await f.buyers(3);
  const original = await f.reserve(first, [f.seats[0]]);
  const another = await f.reserve(second, [f.seats[1]]);
  await assert.rejects(f.owner.query(`INSERT INTO seat_allocations(event_id,event_seat_id,reservation_id,status)
    VALUES ($1,$2,$3,'HELD')`, [f.event, f.seats[0], another.id]),
  { code: '23505', constraint: 'seat_allocations_one_open_idx' });
  await f.owner.query(`CREATE FUNCTION fail_inventory_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'test rollback after inventory writes' USING ERRCODE = 'P0001'; END; $$;
    CREATE TRIGGER fail_inventory_outbox BEFORE INSERT ON inventory_outbox FOR EACH ROW EXECUTE FUNCTION fail_inventory_outbox()`);
  const key = randomUUID();
  try {
    await assert.rejects(f.reserve(third, [f.seats[2]], [f.ga(2)], key), { code: 'P0001' });
    const allocations = await f.owner.query('SELECT DISTINCT reservation_id FROM seat_allocations WHERE event_id=$1 ORDER BY reservation_id', [f.event]);
    assert.deepEqual(allocations.rows.map(({ reservation_id }) => reservation_id), [original.id, another.id].sort());
    assert.equal((await f.owner.query('SELECT reserved_quantity FROM event_inventory WHERE event_id=$1', [f.event])).rows[0].reserved_quantity, 0);
    assert.equal((await f.owner.query('SELECT count(*)::int AS count FROM inventory_outbox WHERE event_id=$1', [f.event])).rows[0].count, 2);
  } finally {
    await f.owner.query('DROP TRIGGER fail_inventory_outbox ON inventory_outbox');
  }
  assert.ok((await f.reserve(third, [f.seats[2]], [f.ga(2)], key)).id);
});

async function ageHold(owner, id, offset) {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`UPDATE reservations SET
      created_at=created_at+$2::interval, expires_at=expires_at+$2::interval,
      checkout_deadline_at=checkout_deadline_at+$2::interval WHERE id=$1
      RETURNING coalesce(checkout_deadline_at,expires_at) AS deadline`, [id, offset]);
    await client.query('UPDATE event_seats SET held_until=$2 WHERE active_reservation_id=$1', [id, result.rows[0].deadline]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

test('reclaim and expiry racing release the whole old mixed hold exactly once', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [oldBuyer, newBuyer] = await f.buyers(2);
  const old = await f.reserve(oldBuyer, f.seats.slice(0, 2), [f.ga(4)]);
  await ageHold(f.owner, old.id, '-11 minutes');
  const [newHold] = await Promise.all([f.reserve(newBuyer, [f.seats[0]]), f.worker.expireReservation(f.event, old.id)]);
  assert.notEqual(newHold.id, old.id);
  assert.equal((await f.owner.query('SELECT status FROM reservations WHERE id=$1', [old.id])).rows[0].status, 'EXPIRED');
  assert.deepEqual((await f.owner.query('SELECT status,active_reservation_id FROM event_seats WHERE id=$1', [f.seats[1]])).rows[0],
    { status: 'AVAILABLE', active_reservation_id: null });
  assert.equal((await f.owner.query('SELECT reserved_quantity FROM event_inventory WHERE event_id=$1', [f.event])).rows[0].reserved_quantity, 0);
  assert.equal((await f.owner.query('SELECT reserved_quantity FROM ga_tier_inventory WHERE event_id=$1', [f.event])).rows[0].reserved_quantity, 0);
});

test('checkout grace is fixed, and a late payment cannot overwrite reclaimed ownership', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [oldBuyer, newBuyer] = await f.buyers(2);
  const old = await f.reserve(oldBuyer, [f.seats[0]]);
  const checkout = await f.store.beginCheckout(f.event, old.id, oldBuyer.id);
  const replay = await f.store.beginCheckout(f.event, old.id, oldBuyer.id);
  assert.equal(Date.parse(checkout.checkoutDeadlineAt) - Date.parse(old.expiresAt), 120000);
  assert.equal(checkout.checkoutDeadlineAt, replay.checkoutDeadlineAt);
  await ageHold(f.owner, old.id, '-13 minutes');
  const payment = f.store.confirmInventory(f.event, old.id);
  const [capture, , reclaim] = await Promise.allSettled([
    payment, f.store.expireReservation(f.event, old.id), f.reserve(newBuyer, [f.seats[0]]),
  ]);
  assert.equal(capture.status, 'fulfilled');
  assert.equal(capture.value, false);
  assert.equal(reclaim.status, 'fulfilled');
  assert.deepEqual((await f.owner.query('SELECT status,active_reservation_id FROM event_seats WHERE id=$1', [f.seats[0]])).rows[0],
    { status: 'HELD', active_reservation_id: reclaim.value.id });
});

test('timely inventory confirmation keeps the same open allocation and prevents reclaim', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer, competitor] = await f.buyers(2);
  const hold = await f.reserve(buyer, [f.seats[0]], [f.ga(1)]);
  const before = (await f.owner.query('SELECT id FROM seat_allocations WHERE reservation_id=$1 AND closed_at IS NULL', [hold.id])).rows[0];
  await f.store.beginCheckout(f.event, hold.id, buyer.id);
  const [confirmation, expiry, competing] = await Promise.allSettled([
    f.store.confirmInventory(f.event, hold.id), f.store.expireReservation(f.event, hold.id), f.reserve(competitor, [f.seats[0]]),
  ]);
  assert.deepEqual(confirmation, { status: 'fulfilled', value: true });
  assert.deepEqual(expiry, { status: 'fulfilled', value: false });
  assert.equal(competing.status, 'rejected');
  assert.equal(competing.reason.code, 'inventory_conflict');
  assert.deepEqual((await f.owner.query('SELECT id,status FROM seat_allocations WHERE reservation_id=$1 AND closed_at IS NULL', [hold.id])).rows,
    [{ id: before.id, status: 'SOLD' }]);
  assert.deepEqual((await f.owner.query('SELECT reserved_quantity,sold_quantity FROM event_inventory WHERE event_id=$1', [f.event])).rows[0],
    { reserved_quantity: 0, sold_quantity: 1 });
});

test('concurrent GA orders respect section capacity across multiple tier buckets', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [first, second] = await f.buyers(2);
  const bucket = f.ga(4);
  const secondTier = (await f.owner.query(`INSERT INTO ticket_tiers(event_id,name,price_minor,color_hex)
    VALUES ($1,'Second GA',9000,'#C5F59B') RETURNING id`, [f.event])).rows[0].id;
  await f.owner.query('INSERT INTO ga_tier_inventory(event_id,section_id,tier_id,capacity) VALUES ($1,$2,$3,6)',
    [f.event, bucket.sectionId, secondTier]);
  const { wins, losses } = split(await Promise.allSettled([
    f.reserve(first, [], [bucket]), f.reserve(second, [], [{ ...bucket, tierId: secondTier }]),
  ]));
  assert.equal(wins.length, 1);
  assert.equal(losses[0]?.code, 'inventory_conflict');
  assert.equal((await f.owner.query('SELECT reserved_quantity FROM event_inventory WHERE event_id=$1', [f.event])).rows[0].reserved_quantity, 4);
  assert.equal((await f.owner.query('SELECT sum(reserved_quantity)::int AS total FROM ga_tier_inventory WHERE event_id=$1', [f.event])).rows[0].total, 4);
});

test('idempotency replays, foreign inventory is rejected, and failed requests leave no claim', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer, other] = await f.buyers(2);
  const key = randomUUID();
  const [one, two] = await Promise.all([f.reserve(buyer, [f.seats[0]], [], key), f.reserve(buyer, [f.seats[0]], [], key)]);
  assert.equal(one.id, two.id);
  assert.equal(one.expiresAt, two.expiresAt);
  await assert.rejects(f.reserve(buyer, [f.seats[1]], [], key), { status: 409, code: 'idempotency_conflict' });
  const otherEvent = await f.publish('Another show');
  const foreignSeat = (await f.owner.query('SELECT id FROM event_seats WHERE event_id=$1 LIMIT 1', [otherEvent])).rows[0].id;
  await assert.rejects(f.reserve(other, [f.seats[1], foreignSeat]), { status: 409, code: 'inventory_conflict' });
  assert.equal((await f.owner.query('SELECT status FROM event_seats WHERE id=$1', [f.seats[1]])).rows[0].status, 'AVAILABLE');
  await assert.rejects(f.store.releaseReservation(f.event, one.id, other.id), { status: 404 });
  await f.store.releaseReservation(f.event, one.id, buyer.id);
  await f.store.releaseReservation(f.event, one.id, buyer.id);
  assert.equal((await f.owner.query('SELECT count(*)::int AS count FROM seat_allocations WHERE reservation_id=$1 AND closed_at IS NULL', [one.id])).rows[0].count, 0);
});

test('simultaneous requests by one buyer cannot bypass the event hold cap', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  const [buyer] = await f.buyers(1);
  const { wins, losses } = split(await Promise.allSettled([
    f.reserve(buyer, [f.seats[0]]), f.reserve(buyer, [], [f.ga(1)]),
  ]));
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].status, 409);
  assert.equal((await f.owner.query("SELECT count(*)::int AS count FROM reservations WHERE buyer_id=$1 AND status='ACTIVE'", [buyer.id])).rows[0].count, 1);
});

test('pending checkout extension serializes with a new hold across events', { timeout: 60000 }, async (t) => {
  const f = await fixture(t, 1);
  const [buyer] = await f.buyers(1);
  const otherEvent = await f.publish('Second event for account cap');
  const otherSeat = (await f.owner.query('SELECT id FROM event_seats WHERE event_id=$1 LIMIT 1', [otherEvent])).rows[0].id;
  const hold = await f.reserve(buyer, [f.seats[0]]);
  await ageHold(f.owner, hold.id, '-596 seconds');
  const lock = randomBytes(4).readUInt32BE();
  await f.owner.query(`CREATE FUNCTION park_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM set_config('lock_timeout','0',true);
      PERFORM pg_advisory_xact_lock(${lock});
      RETURN NEW;
    END; $$;
    CREATE TRIGGER park_checkout BEFORE UPDATE ON reservations FOR EACH ROW
    WHEN (NEW.status='CHECKOUT_PENDING') EXECUTE FUNCTION park_checkout()`);
  const barrier = await f.owner.connect();
  await barrier.query('SELECT pg_advisory_lock($1)', [lock]);
  const checkout = f.store.beginCheckout(f.event, hold.id, buyer.id);
  // Observe the checkout update parked after its eligibility check.
  try {
    const end = Date.now() + 2500;
    const expiryEnd = Date.now() + 7000;
    for (;;) {
      const { rows: [{ parked, expired }] } = await f.owner.query(`SELECT
        EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=$2 AND NOT granted) AS parked,
        expires_at<=clock_timestamp() AS expired FROM reservations WHERE id=$1`, [hold.id, lock]);
      if (parked && expired) break;
      if (!parked) assert.ok(Date.now() < end, 'checkout must reach the barrier');
      assert.ok(Date.now() < expiryEnd, 'the original hold deadline must pass while checkout waits');
      await delay(25);
    }
    const competing = Promise.allSettled([f.store.reserve(otherEvent, buyer.id, randomUUID(), { seatIds: [otherSeat], generalAdmission: [] })]);
    assert.equal(await Promise.race([competing, delay(200, 'guarded')]), 'guarded');
    await barrier.query('SELECT pg_advisory_unlock($1)', [lock]);
    assert.equal((await checkout).status, 'CHECKOUT_PENDING');
    const [result] = await competing;
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.code, 'hold_cap_reached');
  } finally {
    await barrier.query('SELECT pg_advisory_unlock($1)', [lock]);
    barrier.release();
    await Promise.allSettled([checkout]);
  }
});

test('SSE catches up from PostgreSQL after a missing fanout signal and resets stale cursors', { timeout: 30000 }, async (t) => {
  const f = await fixture(t);
  const [buyer] = await f.buyers(1);
  const before = await f.reader.snapshot(f.event);
  assert.equal(before.revision, 0);
  assert.equal(before.generalAdmission[0].available, 6);
  assert.equal(before.bookable, true);
  const stream = inventoryStream(f.reader, { subscribe: () => () => {}, close() {} });
  const api = createServer((req, res) => {
    void stream.open(f.event, req, res).catch((error) => { res.writeHead(error.status ?? 500).end(); });
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => { stream.close(); api.closeAllConnections(); api.close(); });
  const url = 'http://127.0.0.1:' + api.address().port;
  const response = await fetch(url + '?since=0', { signal: AbortSignal.timeout(12000) });
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const read = response.body.getReader();
  const decoder = new TextDecoder();
  let frames = '';
  await f.reserve(buyer, [f.seats[0]], [f.ga(2)]);
  try {
    async function readThrough(value) {
      while (!frames.includes(value)) {
        const { done, value: bytes } = await read.read();
        assert.equal(done, false);
        frames += decoder.decode(bytes, { stream: true });
      }
    }
    await readThrough('event: inventory\n');
    assert.match(frames, /id: 1\nevent: inventory/);
    assert.match(frames, /"status":"HELD"/);
    assert.ok(!frames.includes(buyer.id));
    await f.owner.query("UPDATE events SET sale_ends_at=clock_timestamp() WHERE id=$1", [f.event]);
    await readThrough('"revision":1,"bookable":false');
    assert.match(frames, /event: availability\ndata: \{"revision":1,"bookable":false\}/);
  } finally {
    await read.cancel();
  }
  const snapshot = await f.reader.snapshot(f.event);
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.bookable, false);
  assert.equal(snapshot.generalAdmission[0].available, 4);
  const reset = await fetch(url + '?since=99', { signal: AbortSignal.timeout(5000) });
  assert.match(await reset.text(), /id: 1\nevent: reset/);
  const resume = await f.reader.updates(f.event, snapshot.revision);
  assert.deepEqual(resume.items, []);
  await f.owner.query('DELETE FROM inventory_outbox WHERE event_id=$1', [f.event]);
  assert.equal((await f.reader.updates(f.event, 0)).reset, true);
});

test('worker leases durable outbox and wakes an event-specific Redis subscriber', {
  timeout: 30000, skip: !process.env.REDIS_URL,
}, async (t) => {
  const f = await fixture(t);
  const [buyer] = await f.buyers(1);
  const fanout = inventoryFanout(process.env.REDIS_URL);
  t.after(() => fanout.close());
  let wakes = 0;
  const unsubscribe = fanout.subscribe(f.event, () => { wakes += 1; });
  t.after(unsubscribe);
  const { createClient } = await import('redis');
  const publisher = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 2000, reconnectStrategy: false } });
  publisher.on('error', () => {});
  await publisher.connect();
  t.after(() => publisher.destroy());
  // Wait for PSUBSCRIBE readiness without coupling the test to a fixed startup delay.
  for (let attempt = 0; attempt < 30 && !wakes; attempt += 1) {
    await publisher.publish('eventseat:inventory:' + f.event, '0');
    await delay(70);
  }
  assert.ok(wakes);
  wakes = 0;
  await f.reserve(buyer, [f.seats[0]]);
  await Promise.all([publishInventoryOutbox(f.workerPool, process.env.REDIS_URL), publishInventoryOutbox(f.workerPool, process.env.REDIS_URL)]);
  for (let attempt = 0; attempt < 20 && !wakes; attempt += 1) await delay(25);
  assert.equal(wakes, 1);
  const delivery = (await f.owner.query('SELECT attempts,published_at FROM inventory_outbox WHERE event_id=$1', [f.event])).rows[0];
  assert.equal(delivery.attempts, 1);
  assert.ok(delivery.published_at);
});

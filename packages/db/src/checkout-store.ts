import type { Pool, PoolClient } from 'pg';
import type { CheckoutLine, CheckoutOrder, CheckoutQuote } from '../../contracts/src/checkout.ts';
import { normalizePromo, priceCheckout, quoteFingerprint } from '../../core/src/commerce/pricing.ts';
import { AccessError } from '../../core/src/identity/credentials.ts';
import { reservationKey } from '../../core/src/inventory/selection.ts';
import { inventoryItems, lockInventory } from './inventory-write.ts';
import { canFinish, clock, extendCheckout, lockBuyer, lockEvent, retryable, roots } from './reservation-store.ts';

interface OrderRow {
  id: string;
  reservation_id: string;
  request_fingerprint: string;
  status: CheckoutOrder['status'];
  currency: string;
  subtotal_minor: string;
  discount_minor: string;
  fees_minor: string;
  tax_minor: string;
  total_minor: string;
  payment_url: string | null;
  reservation_status?: string;
  deadline: Date;
  now: Date;
}

interface Promo {
  id: string;
  discount_bps: number;
  usage_limit: number;
  per_buyer_limit: number;
  ends_at: Date | null;
}

const orderQuery = `SELECT o.id,o.reservation_id,o.request_fingerprint,o.status,o.currency,o.subtotal_minor,o.discount_minor,
  o.fees_minor,o.tax_minor,o.total_minor,r.checkout_deadline_at AS deadline,r.status AS reservation_status,clock_timestamp() AS now,
  CASE WHEN e.event_ends_at>clock_timestamp() AND e.status IN ('PUBLISHED','ON_SALE','SALES_PAUSED','SALES_CLOSED')
    AND org.verified_status='APPROVED' THEN o.payment_url END AS payment_url
  FROM orders o JOIN reservations r ON r.id=o.reservation_id JOIN events e ON e.id=o.event_id
  JOIN organizations org ON org.id=e.organization_id`;
const unavailable = () => new AccessError(409, 'promo_unavailable');
const missing = () => new AccessError(404, 'not_found');

async function checkoutLines(client: Pool | PoolClient, reservation: string) {
  const { rows } = await client.query<CheckoutLine>(`SELECT i.id,s.name AS section,k.name AS tier,vs.row_label AS row,
    vs.seat_number AS seat,i.quantity FROM reservation_items i JOIN ticket_tiers k ON k.id=i.tier_id
    LEFT JOIN event_seats es ON es.id=i.event_seat_id LEFT JOIN venue_seats vs ON vs.id=es.venue_seat_id
    JOIN venue_sections s ON s.id=coalesce(i.section_id,vs.section_id) WHERE i.reservation_id=$1 ORDER BY s.name,vs.row_label,vs.seat_number,i.id`,
  [reservation]);
  return rows;
}

async function expose(client: Pool | PoolClient, order: OrderRow): Promise<CheckoutOrder> {
  const expired = order.now >= order.deadline || order.reservation_status === 'EXPIRED' || order.reservation_status === 'RELEASED';
  const status = order.status === 'PENDING' && expired ? 'EXPIRED' : order.status;
  return { id: order.id, status, tickets: await checkoutLines(client, order.reservation_id),
    deadlineAt: order.deadline.toISOString(), serverTime: order.now.toISOString(),
    paymentUrl: status === 'PENDING' ? order.payment_url : null,
    price: { currency: order.currency, subtotalMinor: Number(order.subtotal_minor), discountMinor: Number(order.discount_minor),
      feesMinor: Number(order.fees_minor), taxMinor: Number(order.tax_minor), totalMinor: Number(order.total_minor) } };
}

async function releaseExpired(client: PoolClient, promo: string, now: Date) {
  const { rowCount } = await client.query(`UPDATE promo_redemptions p SET status='RELEASED'
    FROM orders o JOIN reservations r ON r.id=o.reservation_id
    WHERE p.promo_id=$1 AND p.order_id=o.id AND p.status='RESERVED'
    AND (r.checkout_deadline_at <= $2 OR r.status IN ('EXPIRED','RELEASED'))`, [promo, now]);
  if (rowCount) await client.query('UPDATE promo_codes SET reserved_count=reserved_count-$2 WHERE id=$1', [promo, rowCount]);
}

async function promoForQuote(client: PoolClient, event: string, buyer: string, code: string | null, now: Date, claim: boolean) {
  if (!code) return null;
  const promo = (await client.query<Promo>(`SELECT id,discount_bps,usage_limit,per_buyer_limit,ends_at FROM promo_codes
    WHERE event_id=$1 AND code=$2 AND active${claim ? ' FOR NO KEY UPDATE' : ''}`, [event, code])).rows[0];
  if (!promo) throw new AccessError(409, 'invalid_promo');
  if (promo.ends_at && now >= promo.ends_at) throw new AccessError(409, 'promo_expired');
  if (claim) await releaseExpired(client, promo.id, now);
  const { rows: [usage] } = await client.query<{ total: number; buyer: number }>(`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE p.buyer_id=$2)::int AS buyer FROM promo_redemptions p
    JOIN orders o ON o.id=p.order_id JOIN reservations r ON r.id=o.reservation_id WHERE p.promo_id=$1
    AND (p.status='REDEEMED' OR (p.status='RESERVED' AND r.status='CHECKOUT_PENDING' AND r.checkout_deadline_at>$3))`,
  [promo.id, buyer, now]);
  if (usage!.total >= promo.usage_limit || usage!.buyer >= promo.per_buyer_limit) throw unavailable();
  return promo;
}

export function checkoutStore(pool: Pool) {
  async function preview(event: string, reservation: string, buyer: string, input: unknown): Promise<CheckoutQuote> {
    const code = normalizePromo(input);
    return retryable(pool, async (client) => {
      const eventRow = await lockEvent(client, event);
      const [root] = await roots(client, event, [reservation]);
      if (!root || root.buyer_id !== buyer) throw missing();
      const now = await clock(client);
      const deadline = root.checkout_deadline_at ?? root.expires_at;
      if (root.status !== 'ACTIVE' || now >= deadline || !canFinish(eventRow, now)) throw new AccessError(409, 'hold_unavailable');
      const items = await inventoryItems(client, [reservation]);
      const promo = await promoForQuote(client, event, buyer, code, now, false);
      const price = priceCheckout(eventRow.currency, items, promo?.discount_bps ?? 0);
      return { price, tickets: await checkoutLines(client, reservation), quoteKey: quoteFingerprint(reservation, code, price),
        promoCode: code, deadlineAt: deadline.toISOString(),
        serverTime: now.toISOString() };
    });
  }

  async function create(event: string, reservation: string, buyer: string, key: string, input: Record<string, unknown>) {
    const code = normalizePromo(input.promoCode);
    const requestKey = reservationKey(key);
    const quoteKey = input.quoteKey;
    if (typeof quoteKey !== 'string' || !/^[a-f0-9]{64}$/.test(quoteKey)) throw new AccessError(400, 'invalid_quote');
    const fingerprint = JSON.stringify([reservation, code, quoteKey]);

    return retryable(pool, async (client) => {
      const eventRow = await lockEvent(client, event);
      await lockBuyer(client, buyer);
      const [root] = await roots(client, event, [reservation]);
      if (!root || root.buyer_id !== buyer) throw missing();
      const prior = (await client.query<OrderRow>(`${orderQuery} WHERE o.buyer_id=$1 AND o.request_key=$2`, [buyer, requestKey])).rows[0];
      if (prior) {
        if (prior.request_fingerprint !== fingerprint) throw new AccessError(409, 'idempotency_conflict');
        return expose(client, prior);
      }
      if ((await client.query('SELECT id FROM orders WHERE reservation_id=$1', [reservation])).rowCount) {
        throw new AccessError(409, 'checkout_exists');
      }
      const items = await inventoryItems(client, [reservation]);
      await lockInventory(client, event, { seatIds: [], generalAdmission: [] }, items);
      const now = await clock(client);
      if (root.status !== 'ACTIVE' || now >= root.expires_at || !canFinish(eventRow, now)) throw new AccessError(409, 'hold_unavailable');
      const promo = await promoForQuote(client, event, buyer, code, now, true);
      const price = priceCheckout(eventRow.currency, items, promo?.discount_bps ?? 0);
      if (quoteFingerprint(reservation, code, price) !== quoteKey) throw new AccessError(409, 'quote_changed');
      if (price.totalMinor === 0) throw new AccessError(409, 'zero_total_unavailable');
      const latest = await clock(client);
      if (latest >= root.expires_at || !canFinish(eventRow, latest)) throw new AccessError(409, 'hold_unavailable');
      if (promo?.ends_at && latest >= promo.ends_at) throw new AccessError(409, 'promo_expired');
      const updated = await extendCheckout(client, root, items);
      const { rows: [order] } = await client.query<OrderRow>(`INSERT INTO orders(reservation_id,event_id,buyer_id,request_key,request_fingerprint,
        currency,subtotal_minor,discount_minor,fees_minor,tax_minor,total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [reservation, event, buyer, requestKey, fingerprint, price.currency, price.subtotalMinor, price.discountMinor,
        price.feesMinor, price.taxMinor, price.totalMinor]);
      await client.query(`INSERT INTO order_items(order_id,reservation_id,reservation_item_id,quantity,unit_price_minor)
        SELECT $1,reservation_id,id,quantity,price_minor FROM reservation_items WHERE reservation_id=$2`, [order!.id, reservation]);
      if (promo) {
        const claim = await client.query(`UPDATE promo_codes SET reserved_count=reserved_count+1
          WHERE id=$1 AND reserved_count::bigint+redeemed_count<usage_limit`, [promo.id]);
        if (claim.rowCount !== 1) throw unavailable();
        await client.query('INSERT INTO promo_redemptions(order_id,promo_id,event_id,buyer_id) VALUES ($1,$2,$3,$4)',
          [order!.id, promo.id, event, buyer]);
      }
      return expose(client, { ...order!, deadline: updated.checkout_deadline_at!, now: latest });
    });
  }

  async function get(event: string, reservation: string, buyer: string) {
    const result = await pool.query<OrderRow>(`${orderQuery} WHERE o.event_id=$1 AND o.reservation_id=$2 AND o.buyer_id=$3`,
      [event, reservation, buyer]);
    if (!result.rows[0]) throw missing();
    return expose(pool, result.rows[0]);
  }

  async function sweep() {
    const { rows } = await pool.query<{ promo_id: string }>(`SELECT DISTINCT p.promo_id FROM promo_redemptions p
      JOIN orders o ON o.id=p.order_id JOIN reservations r ON r.id=o.reservation_id WHERE p.status='RESERVED'
      AND (r.checkout_deadline_at<=clock_timestamp() OR r.status IN ('EXPIRED','RELEASED')) ORDER BY p.promo_id LIMIT 24`);
    for (const { promo_id } of rows) {
      await retryable(pool, async (client) => {
        await client.query('SELECT id FROM promo_codes WHERE id=$1 FOR NO KEY UPDATE', [promo_id]);
        await releaseExpired(client, promo_id, await clock(client));
      });
    }
  }

  return { preview, create, get, sweep };
}

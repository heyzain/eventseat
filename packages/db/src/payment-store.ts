import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { PaymentObservation } from '../../core/src/commerce/stripe.ts';
import { ticketCredential } from '../../core/src/commerce/credential.ts';
import { inventoryItems, lockInventory, recordInventoryRevision } from './inventory-write.ts';
import { canFinish, clock, closeInventory, lockEvent, retryable, roots } from './reservation-store.ts';

interface Order {
  id: string;
  event_id: string;
  reservation_id: string;
  buyer_id: string;
  currency: string;
  total_minor: string;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED';
  provider_session_id: string | null;
}

async function updatePromo(client: PoolClient, order: string, promo: string | undefined, redeem: boolean) {
  if (!promo) return;
  const result = await client.query("UPDATE promo_redemptions SET status=$2 WHERE order_id=$1 AND status='RESERVED'",
    [order, redeem ? 'REDEEMED' : 'RELEASED']);
  if (redeem && result.rowCount !== 1) throw new Error('Promo claim missing during fulfillment');
  if (result.rowCount) await client.query('UPDATE promo_codes SET reserved_count=reserved_count-1,redeemed_count=redeemed_count+$2 WHERE id=$1',
    [promo, redeem ? 1 : 0]);
}

async function issueTickets(client: PoolClient, order: Order, key: string) {
  const { rows } = await client.query<{ reservation_item_id: string; quantity: number }>(
    'SELECT reservation_item_id,quantity FROM order_items WHERE order_id=$1', [order.id]);
  for (const item of rows) {
    for (let number = 1; number <= item.quantity; number += 1) {
      const id = randomUUID();
      const nonce = randomUUID();
      await client.query(`INSERT INTO tickets(id,order_id,reservation_item_id,unit_number,owner_id,credential_nonce,credential_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, order.id, item.reservation_item_id, number, order.buyer_id, nonce, ticketCredential(key, id, nonce).hash]);
    }
  }
  await client.query('INSERT INTO ticket_outbox(order_id) VALUES ($1)', [order.id]);
}

export async function enqueueVerifiedEvent(pool: Pool, id: string, observation: PaymentObservation) {
  await pool.query(`INSERT INTO webhook_events(provider,provider_event_id,observation) VALUES ('stripe',$1,$2)
    ON CONFLICT DO NOTHING`, [id, observation]);
}

export function paymentStore(pool: Pool, key: string) {
  async function observe(observation: PaymentObservation) {
    if (observation.status === 'open') return;
    return settleOrder(observation.orderId, observation);
  }

  async function settleOrder(orderId: string, observation: PaymentObservation | null) {
    await retryable(pool, async (client) => {
      const initial = (await client.query<Order>('SELECT * FROM orders WHERE id=$1', [orderId])).rows[0];
      if (!initial) return;
      const event = await lockEvent(client, initial.event_id);
      const [root] = await roots(client, initial.event_id, [initial.reservation_id]);
      if (!root) throw new Error('Order reservation is missing');
      const items = await inventoryItems(client, [root.id]);
      await lockInventory(client, initial.event_id, { seatIds: [], generalAdmission: [] }, items);
      const order = (await client.query<Order>('SELECT * FROM orders WHERE id=$1 FOR NO KEY UPDATE', [initial.id])).rows[0]!;
      const promo = (await client.query<{ id: string }>(`SELECT c.id FROM promo_codes c JOIN promo_redemptions p ON p.promo_id=c.id
        WHERE p.order_id=$1 FOR NO KEY UPDATE OF c`, [order.id])).rows[0]?.id;
      const now = await clock(client);
      const expired = now >= root.checkout_deadline_at! || ['RELEASED', 'EXPIRED'].includes(root.status);
      const sessionMatches = (observation?.sessionId ?? null) === order.provider_session_id;
      if (observation && !order.provider_session_id && order.status === 'PENDING' && !expired) {
        throw new Error('Checkout Session is awaiting attachment');
      }

      if (observation?.status === 'paid') {
        if (!observation.paymentId) throw new Error('Paid Checkout Session has no PaymentIntent');
        const matchesPrice = observation.amount === Number(order.total_minor) && observation.currency === order.currency;
        const apply = sessionMatches && matchesPrice && order.status === 'PENDING' && root.status === 'CHECKOUT_PENDING' &&
          !expired && canFinish(event, now);
        const inserted = await client.query(`INSERT INTO payment_captures(provider_payment_id,order_id,provider_session_id,amount_minor,currency,status)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (provider_payment_id) DO NOTHING`,
        [observation.paymentId, order.id, observation.sessionId, observation.amount, observation.currency, apply ? 'APPLIED' : 'REFUND_PENDING']);
        if (!inserted.rowCount) return;
        if (apply) {
          await updatePromo(client, order.id, promo, true);
          await closeInventory(client, root, items, now, 'CONFIRMED');
          await issueTickets(client, order, key);
          await recordInventoryRevision(client, order.event_id, items);
          await client.query("UPDATE orders SET status='PAID',provider_closed=true,payment_url=NULL WHERE id=$1", [order.id]);
          return;
        }
      }

      if (!sessionMatches || order.status !== 'PENDING') return;
      const next = expired || observation?.status === 'expired' ? 'EXPIRED' : 'FAILED';
      await updatePromo(client, order.id, promo, false);
      if (root.status === 'CHECKOUT_PENDING') {
        await closeInventory(client, root, items, now, expired ? 'EXPIRED' : 'RELEASED');
        await recordInventoryRevision(client, order.event_id, items);
      }
      await client.query('UPDATE orders SET status=$2,provider_closed=true,payment_url=NULL WHERE id=$1', [order.id, next]);
    });
  }

  return {
    observe,
    async attach(order: string, session: string, url: string | null) {
      const { rows: [result] } = await pool.query<{ payment_url: string | null }>(`UPDATE orders o SET provider_session_id=$2,
        payment_url=CASE WHEN o.status='PENDING' AND r.status='CHECKOUT_PENDING' AND r.checkout_deadline_at>clock_timestamp()
          AND e.event_ends_at>clock_timestamp() AND e.status IN ('PUBLISHED','ON_SALE','SALES_PAUSED','SALES_CLOSED')
          AND org.verified_status='APPROVED' AND NOT o.provider_closed THEN $3 ELSE NULL END,
        payment_next_attempt_at=clock_timestamp()
        FROM reservations r JOIN events e ON e.id=r.event_id JOIN organizations org ON org.id=e.organization_id
        WHERE o.id=$1 AND r.id=o.reservation_id AND (o.provider_session_id IS NULL OR o.provider_session_id=$2)
        RETURNING o.payment_url`, [order, session, url]);
      return Boolean(result?.payment_url);
    },
    async claimOrders() {
      const { rows } = await pool.query<Order & { eligible: boolean; provider_attempted_at: Date | null; recoverable: boolean }>(`WITH ready AS (
        SELECT o.id, (o.status='PENDING' AND o.total_minor>0 AND r.status='CHECKOUT_PENDING'
          AND r.checkout_deadline_at>clock_timestamp() AND e.event_ends_at>clock_timestamp()
          AND e.status IN ('PUBLISHED','ON_SALE','SALES_PAUSED','SALES_CLOSED') AND org.verified_status='APPROVED') AS eligible,
          o.provider_attempted_at>clock_timestamp()-interval '23 hours' AS recoverable
        FROM orders o JOIN reservations r ON r.id=o.reservation_id JOIN events e ON e.id=o.event_id
        JOIN organizations org ON org.id=e.organization_id
        WHERE NOT o.provider_closed AND o.payment_next_attempt_at<=clock_timestamp()
        ORDER BY o.payment_next_attempt_at,o.id LIMIT 8 FOR NO KEY UPDATE OF o SKIP LOCKED
      ) UPDATE orders o SET payment_next_attempt_at=clock_timestamp()+interval '12 seconds',
        provider_attempted_at=CASE WHEN ready.eligible THEN coalesce(o.provider_attempted_at,clock_timestamp()) ELSE o.provider_attempted_at END
        FROM ready WHERE o.id=ready.id RETURNING o.*,ready.eligible,ready.recoverable`);
      return rows;
    },
    stopOrder: (order: string) => settleOrder(order, null),
    async claimEvents() {
      const { rows } = await pool.query<{ provider_event_id: string; observation: PaymentObservation }>(`WITH ready AS (
        SELECT provider_event_id FROM webhook_events WHERE processed_at IS NULL AND next_attempt_at<=clock_timestamp()
        ORDER BY next_attempt_at,provider_event_id LIMIT 24 FOR NO KEY UPDATE SKIP LOCKED
      ) UPDATE webhook_events e SET next_attempt_at=clock_timestamp()+interval '12 seconds'
        FROM ready WHERE e.provider='stripe' AND e.provider_event_id=ready.provider_event_id RETURNING e.provider_event_id,e.observation`);
      return rows;
    },
    async finishEvent(id: string) {
      await pool.query("UPDATE webhook_events SET processed_at=clock_timestamp() WHERE provider='stripe' AND provider_event_id=$1", [id]);
    },
    async claimRefunds() {
      const { rows } = await pool.query<{ provider_payment_id: string }>(`WITH ready AS (
        SELECT provider_payment_id FROM payment_captures WHERE status='REFUND_PENDING' AND next_attempt_at<=clock_timestamp()
        ORDER BY next_attempt_at,provider_payment_id LIMIT 8 FOR NO KEY UPDATE SKIP LOCKED
      ) UPDATE payment_captures p SET next_attempt_at=clock_timestamp()+interval '30 seconds'
        FROM ready WHERE p.provider_payment_id=ready.provider_payment_id RETURNING p.provider_payment_id`);
      return rows;
    },
    async finishRefund(id: string, status: 'REFUNDED' | 'REFUND_FAILED') {
      const action = status === 'REFUNDED' ? 'payment.recovery_refunded' : 'payment.recovery_failed';
      await pool.query(`WITH updated AS (
        UPDATE payment_captures SET status=$2 WHERE provider_payment_id=$1 AND status='REFUND_PENDING'
        RETURNING order_id,amount_minor,currency
      ) INSERT INTO audit_log(actor_id,organization_id,action,target_id,details)
        SELECT NULL,e.organization_id,$3,o.id,jsonb_build_object('amountMinor',p.amount_minor,'currency',p.currency,'paymentId',$1::text)
        FROM updated p JOIN orders o ON o.id=p.order_id JOIN events e ON e.id=o.event_id`, [id, status, action]);
    },
  };
}

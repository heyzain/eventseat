import { setTimeout as delay } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import type { Hold, Selection } from '../../contracts/src/inventory.ts';
import { AccessError } from '../../core/src/identity/credentials.ts';
import { parseSelection, reservationKey } from '../../core/src/inventory/selection.ts';
import { saleStatus } from '../../core/src/publishing/rules.ts';
import { conflict, inventoryItems, lockInventory, moveCounters, recordInventoryRevision } from './inventory-write.ts';
import type { Item } from './inventory-write.ts';
import { transaction } from './transaction.ts';

interface Root {
  id: string; event_id: string; buyer_id: string; request_fingerprint: string; status: Hold['status'];
  created_at: Date; expires_at: Date; checkout_deadline_at: Date | null;
}
interface EventRow {
  organization_id: string; currency: string; status: string;
  sale_starts_at: Date; sale_ends_at: Date; event_ends_at: Date;
}
const open = (root: Root) => root.status === 'ACTIVE' || root.status === 'CHECKOUT_PENDING';
const deadline = (root: Root) => root.checkout_deadline_at ?? root.expires_at;
const empty: Selection = { seatIds: [], generalAdmission: [] };
const missing = () => new AccessError(404, 'not_found');
class RetryInventory extends Error {}

function expose(root: Root, now: Date): Hold {
  return { id: root.id, status: root.status, createdAt: root.created_at.toISOString(), expiresAt: root.expires_at.toISOString(),
    checkoutDeadlineAt: root.checkout_deadline_at?.toISOString() ?? null, serverTime: now.toISOString() };
}

export async function clock(client: PoolClient) {
  const { rows } = await client.query<{ now: Date }>("SELECT date_trunc('milliseconds',clock_timestamp()) AS now");
  return rows[0]!.now;
}

export async function lockBuyer(client: PoolClient, buyer: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('inventory-buyer:' || $1::text,0))", [buyer]);
}

export async function lockEvent(client: PoolClient, id: string) {
  const event = (await client.query<EventRow>(`SELECT organization_id,currency,status,sale_starts_at,sale_ends_at,event_ends_at
    FROM events WHERE id=$1 FOR SHARE`, [id])).rows[0];
  if (!event) throw missing();
  const org = (await client.query<{ verified_status: string }>(
    'SELECT verified_status FROM organizations WHERE id=$1 FOR SHARE', [event.organization_id],
  )).rows[0];
  return { ...event, approved: org?.verified_status === 'APPROVED' };
}

export function canFinish(event: EventRow & { approved: boolean }, now: Date) {
  return event.approved && now < event.event_ends_at &&
    ['PUBLISHED', 'ON_SALE', 'SALES_PAUSED', 'SALES_CLOSED'].includes(event.status);
}

export async function roots(client: PoolClient, event: string, ids: string[]) {
  return (await client.query<Root>(`SELECT id,event_id,buyer_id,request_fingerprint,status,created_at,expires_at,checkout_deadline_at
    FROM reservations WHERE event_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR NO KEY UPDATE`, [event, ids])).rows;
}

async function findCandidates(client: PoolClient, event: string, buyer: string, selection: Selection, now: Date) {
  return (await client.query<{ id: string }>(`SELECT r.id FROM reservations r WHERE r.event_id=$1
    AND r.status IN ('ACTIVE','CHECKOUT_PENDING') AND (
      r.buyer_id=$2 OR (coalesce(r.checkout_deadline_at,r.expires_at)<=$5 AND (
        EXISTS (SELECT 1 FROM seat_allocations a WHERE a.reservation_id=r.id AND a.closed_at IS NULL
          AND a.event_seat_id=ANY($3::uuid[]))
        OR EXISTS (SELECT 1 FROM reservation_items i WHERE i.reservation_id=r.id AND i.section_id=ANY($4::uuid[]))
      ))
    ) ORDER BY r.id LIMIT 65`, [event, buyer, selection.seatIds, selection.generalAdmission.map((item) => item.sectionId), now])).rows;
}

export async function closeInventory(client: PoolClient, root: Root, items: Item[], now: Date, next: 'EXPIRED' | 'RELEASED' | 'CONFIRMED') {
  const sold = next === 'CONFIRMED';
  await moveCounters(client, root.event_id, items, -1, sold ? 1 : 0);
  const allocations = await client.query(`UPDATE seat_allocations SET status=$2,closed_at=$3,close_reason=$4
    WHERE reservation_id=$1 AND closed_at IS NULL AND status='HELD'`, [root.id, sold ? 'SOLD' : 'RELEASED', sold ? null : now, sold ? null : next]);
  const updated = await client.query(`UPDATE event_seats SET status=$2,active_reservation_id=NULL,held_until=NULL,version=version+1
    WHERE active_reservation_id=$1 AND status='HELD'`, [root.id, sold ? 'SOLD' : 'AVAILABLE']);
  const reservedSeats = items.filter((item) => item.event_seat_id).length;
  if (updated.rowCount !== reservedSeats || allocations.rowCount !== reservedSeats) throw conflict();
  await client.query('UPDATE reservations SET status=$2 WHERE id=$1', [root.id, next]);
}

export async function retryable<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await transaction(pool, async (client) => {
        await client.query("SET LOCAL lock_timeout='1000ms'");
        return action(client);
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (!(error instanceof RetryInventory) && !['40001','40P01','55P03'].includes(code ?? '')) throw error;
      if (attempt >= 3) throw new AccessError(503, 'inventory_busy');
      await delay(12 * (attempt + 1) + Math.random() * 18);
    }
  }
}

export async function extendCheckout(client: PoolClient, root: Root, items: Item[]) {
  const { rows: [updated] } = await client.query<Root>(`UPDATE reservations SET status='CHECKOUT_PENDING',
    checkout_deadline_at=expires_at+interval '2 minutes' WHERE id=$1 RETURNING *`, [root.id]);
  await client.query('UPDATE event_seats SET held_until=$2,version=version+1 WHERE active_reservation_id=$1',
    [root.id, updated!.checkout_deadline_at]);
  await recordInventoryRevision(client, root.event_id, items);
  return updated!;
}

export function reservationStore(pool: Pool, accountCap = 2) {
  const cap = Number.isInteger(accountCap) && accountCap >= 1 && accountCap <= 10 ? accountCap : 2;

  async function transition(eventId: string, reservationId: string, mode: 'checkout' | 'expire' | 'release' | 'confirm', buyer?: string) {
    return retryable(pool, async (client) => {
      const event = await lockEvent(client, eventId);
      if (mode === 'checkout' && buyer) await lockBuyer(client, buyer);
      const [root] = await roots(client, eventId, [reservationId]);
      if (!root || (buyer && root.buyer_id !== buyer)) {
        if (mode === 'expire' || mode === 'confirm') return false;
        throw missing();
      }
      if (!open(root)) {
        if (mode === 'checkout') throw new AccessError(409, 'hold_unavailable');
        return mode === 'confirm' && root.status === 'CONFIRMED';
      }
      const items = await inventoryItems(client, [root.id]);
      await lockInventory(client, eventId, empty, items);
      const now = await clock(client);
      const expired = now >= deadline(root);
      if (mode === 'checkout') {
        if (expired || !canFinish(event, now)) throw new AccessError(409, 'hold_unavailable');
        if (root.status === 'CHECKOUT_PENDING') return expose(root, now);
        return expose(await extendCheckout(client, root, items), now);
      }
      if (mode === 'expire' && !expired) return false;
      if (mode === 'release' && root.status === 'CHECKOUT_PENDING' && !expired) throw new AccessError(409, 'checkout_pending');
      if (mode === 'confirm' && (!canFinish(event, now) || expired || root.status !== 'CHECKOUT_PENDING')) return false;
      await closeInventory(client, root, items, now, mode === 'confirm' ? 'CONFIRMED' : expired ? 'EXPIRED' : 'RELEASED');
      await recordInventoryRevision(client, eventId, items);
      return true;
    });
  }

  return {
    reserve(eventId: string, buyer: string, idempotencyKey: string, input: unknown) {
      const selection = parseSelection(input);
      const key = reservationKey(idempotencyKey);
      const fingerprint = JSON.stringify(selection);
      return retryable(pool, async (client) => {
        const event = await lockEvent(client, eventId);
        const { rowCount } = await client.query(`SELECT id FROM users WHERE id=$1 AND status='ACTIVE'
          AND email_verified_at IS NOT NULL FOR SHARE`, [buyer]);
        if (!rowCount) throw new AccessError(403, 'verified_account_required');
        await lockBuyer(client, buyer);
        const prior = (await client.query<Root>('SELECT * FROM reservations WHERE buyer_id=$1 AND request_key=$2', [buyer, key])).rows[0];
        if (prior) {
          if (prior.event_id !== eventId || prior.request_fingerprint !== fingerprint) throw new AccessError(409, 'idempotency_conflict');
          return expose(prior, await clock(client));
        }
        const candidates = await findCandidates(client, eventId, buyer, selection, await clock(client));
        if (candidates.length > 64) throw new AccessError(503, 'inventory_busy');
        const locked = await roots(client, eventId, candidates.map(({ id }) => id));
        const oldItems = await inventoryItems(client, locked.map(({ id }) => id));
        const inventory = await lockInventory(client, eventId, selection, oldItems);
        const now = await clock(client);
        if (!event.approved || saleStatus(event.status, { saleStarts: +event.sale_starts_at, saleEnds: +event.sale_ends_at,
          eventEnds: +event.event_ends_at }, +now, true) !== 'ON_SALE') throw new AccessError(409, 'sales_unavailable');
        const latest = await findCandidates(client, eventId, buyer, selection, now);
        if (latest.some(({ id }) => !locked.some((root) => root.id === id))) throw new RetryInventory();
        const live = (await client.query<{ count: number; same_event: boolean }>(`SELECT count(*)::int AS count,
          coalesce(bool_or(event_id=$3),false) AS same_event FROM reservations WHERE buyer_id=$1
          AND status IN ('ACTIVE','CHECKOUT_PENDING') AND coalesce(checkout_deadline_at,expires_at)>$2`, [buyer, now, eventId])).rows[0]!;
        if (live.same_event || live.count >= cap) throw new AccessError(409, 'hold_cap_reached');
        const expired = locked.filter((root) => open(root) && now >= deadline(root));
        for (const root of expired) await closeInventory(client, root, oldItems.filter((item) => item.reservation_id === root.id), now, 'EXPIRED');

        const selected = (await client.query<{ id: string; tier_id: string; status: string }>(`SELECT id,tier_id,status FROM event_seats
          WHERE event_id=$1 AND id=ANY($2::uuid[])`, [eventId, selection.seatIds])).rows;
        if (selected.length !== selection.seatIds.length || selected.some(({ status }) => status !== 'AVAILABLE')) throw conflict();
        const items: Item[] = [
          ...selected.map((item) => ({ event_seat_id: item.id, section_id: null, tier_id: item.tier_id,
            quantity: 1, price_minor: inventory.tiers.get(item.tier_id)!.price_minor })),
          ...selection.generalAdmission.map((item) => {
            const tier = inventory.tiers.get(item.tierId);
            if (!tier) throw conflict();
            return { event_seat_id: null, section_id: item.sectionId, tier_id: item.tierId, quantity: item.quantity, price_minor: tier.price_minor };
          }),
        ];
        await moveCounters(client, eventId, items, 1, 0);
        const { rows: [created] } = await client.query<Root>(`INSERT INTO reservations(event_id,buyer_id,request_key,request_fingerprint,created_at,expires_at)
          VALUES ($1,$2,$3,$4,$5,$5::timestamptz+interval '10 minutes') RETURNING *`, [eventId, buyer, key, fingerprint, now]);
        for (const item of items) {
          await client.query(`INSERT INTO reservation_items(reservation_id,event_id,event_seat_id,section_id,tier_id,quantity,price_minor,currency)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [created!.id, eventId, item.event_seat_id, item.section_id,
            item.tier_id, item.quantity, item.price_minor, event.currency]);
        }
        if (selected.length) {
          await client.query(`INSERT INTO seat_allocations(event_id,event_seat_id,reservation_id,status)
            SELECT $1,seat_id,$2,'HELD' FROM unnest($3::uuid[]) AS seat_id`, [eventId, created!.id, selection.seatIds]);
          await client.query(`UPDATE event_seats SET status='HELD',active_reservation_id=$2,held_until=$3,version=version+1
            WHERE id=ANY($1::uuid[])`, [selection.seatIds, created!.id, created!.expires_at]);
        }
        const reclaimed = oldItems.filter((item) => expired.some((root) => root.id === item.reservation_id));
        await recordInventoryRevision(client, eventId, [...items, ...reclaimed]);
        return expose(created!, now);
      });
    },
    async get(event: string, reservation: string, buyer: string) {
      const { rows: [root] } = await pool.query<Root & { now: Date }>(`SELECT *,clock_timestamp() AS now FROM reservations
        WHERE id=$1 AND event_id=$2 AND buyer_id=$3`, [reservation, event, buyer]);
      if (!root) throw missing();
      return expose(open(root) && root.now >= deadline(root) ? { ...root, status: 'EXPIRED' } : root, root.now);
    },
    beginCheckout: (event: string, reservation: string, buyer: string) => transition(event, reservation, 'checkout', buyer),
    expireReservation: (event: string, reservation: string) => transition(event, reservation, 'expire'),
    releaseReservation: (event: string, reservation: string, buyer: string) => transition(event, reservation, 'release', buyer),
    confirmInventory: (event: string, reservation: string) => transition(event, reservation, 'confirm'),
    async sweep() {
      const { rows } = await pool.query<{ event_id: string; id: string }>(`SELECT event_id,id FROM reservations
        WHERE status IN ('ACTIVE','CHECKOUT_PENDING') AND coalesce(checkout_deadline_at,expires_at)<=clock_timestamp()
        ORDER BY coalesce(checkout_deadline_at,expires_at),event_id,id LIMIT 24`);
      for (const row of rows) {
        await transition(row.event_id, row.id, 'expire').catch(() => {
          process.stderr.write('Inventory expiry failed for a pending reservation.\n');
        });
      }
    },
  };
}

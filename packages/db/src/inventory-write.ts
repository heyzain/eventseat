import type { PoolClient } from 'pg';
import { AccessError } from '../../core/src/identity/credentials.ts';
import type { SeatStatus, Selection } from '../../contracts/src/inventory.ts';

export interface Item {
  event_seat_id: string | null; section_id: string | null; tier_id: string; quantity: number; price_minor: number;
}
export interface SeatRow { id: string; tier_id: string; status: SeatStatus }
interface Counter { capacity: number; reserved_quantity: number; sold_quantity: number }
interface TierRow extends Omit<Counter, 'capacity'> { id: string; price_minor: number; sales_limit: number | null }
export const conflict = () => new AccessError(409, 'inventory_conflict');

export async function inventoryItems(client: PoolClient, roots: string[]) {
  return (await client.query<Item & { reservation_id: string }>(
    'SELECT * FROM reservation_items WHERE reservation_id=ANY($1::uuid[])', [roots],
  )).rows;
}

export async function lockInventory(client: PoolClient, event: string, selection: Selection, previous: Item[]) {
  const seats = (await client.query<SeatRow>(`SELECT id,tier_id,status FROM event_seats WHERE event_id=$1
    AND id=ANY($2::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
  [event, [...selection.seatIds, ...previous.flatMap(({ event_seat_id }) => event_seat_id ?? [])]])).rows;
  const sectionIds = [...selection.generalAdmission.map((item) => item.sectionId), ...previous.flatMap(({ section_id }) => section_id ?? [])];
  await client.query(`SELECT section_id FROM event_inventory WHERE event_id=$1 AND section_id=ANY($2::uuid[])
    ORDER BY section_id FOR NO KEY UPDATE`, [event, sectionIds]);
  await client.query(`SELECT section_id,tier_id FROM ga_tier_inventory WHERE event_id=$1 AND section_id=ANY($2::uuid[])
    ORDER BY section_id,tier_id FOR NO KEY UPDATE`, [event, sectionIds]);
  const tiers = (await client.query<TierRow>(`SELECT id,price_minor,sales_limit,reserved_quantity,sold_quantity FROM ticket_tiers
    WHERE event_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR NO KEY UPDATE`, [event,
    [...seats.map((seat) => seat.tier_id), ...selection.generalAdmission.map((item) => item.tierId), ...previous.map((item) => item.tier_id)],
  ])).rows;
  return { seats: new Map(seats.map((seat) => [seat.id, seat])), tiers: new Map(tiers.map((tier) => [tier.id, tier])) };
}

export async function moveCounters(client: PoolClient, event: string, items: Item[], reservedSign: 1 | -1, soldSign: 0 | 1) {
  for (const item of items) {
    const reserved = reservedSign * item.quantity;
    const sold = soldSign * item.quantity;
    if (item.section_id) {
      const common = `reserved_quantity=reserved_quantity+$3,sold_quantity=sold_quantity+$4`;
      const capacity = `reserved_quantity+$3>=0 AND reserved_quantity::bigint+sold_quantity+$3+$4<=capacity`;
      const section = await client.query(`UPDATE event_inventory SET ${common},version=version+1
        WHERE event_id=$1 AND section_id=$2 AND ${capacity}`, [event, item.section_id, reserved, sold]);
      const bucket = await client.query(`UPDATE ga_tier_inventory SET ${common}
        WHERE event_id=$1 AND section_id=$2 AND tier_id=$5 AND ${capacity}`, [event, item.section_id, reserved, sold, item.tier_id]);
      if (section.rowCount !== 1 || bucket.rowCount !== 1) throw conflict();
    }
    const tier = await client.query(`UPDATE ticket_tiers SET reserved_quantity=reserved_quantity+$3,sold_quantity=sold_quantity+$4
      WHERE event_id=$1 AND id=$2 AND reserved_quantity+$3>=0
      AND (sales_limit IS NULL OR reserved_quantity::bigint+sold_quantity+$3+$4<=sales_limit)`,
    [event, item.tier_id, reserved, sold]);
    if (tier.rowCount !== 1) throw conflict();
  }
}

export async function recordInventoryRevision(client: PoolClient, event: string, affected: Item[] = []) {
  const { rows: seats } = await client.query<{ id: string; status: SeatStatus }>(`SELECT id,status FROM event_seats
    WHERE event_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`, [event, affected.flatMap(({ event_seat_id }) => event_seat_id ?? [])]);
  const { rows: [row] } = await client.query<{ revision: number }>(`INSERT INTO inventory_revisions(event_id,revision) VALUES ($1,1)
    ON CONFLICT (event_id) DO UPDATE SET revision=inventory_revisions.revision+1 RETURNING revision`, [event]);
  const { rows: [caps] } = await client.query<{ limited: boolean }>(`SELECT EXISTS(SELECT 1 FROM ticket_tiers
    WHERE event_id=$1 AND id=ANY($2::uuid[]) AND sales_limit IS NOT NULL) AS limited`,
  [event, affected.map(({ tier_id }) => tier_id)]);
  await client.query('INSERT INTO inventory_outbox(event_id,revision,payload) VALUES ($1,$2,$3)',
    [event, row!.revision, { seats, refresh: affected.length === 0 || caps!.limited || affected.some((item) => item.section_id !== null) }]);
}

import type { Pool, PoolClient } from 'pg';
import type { InventorySeat, InventorySnapshot } from '../../contracts/src/inventory.ts';
import { AccessError } from '../../core/src/identity/credentials.ts';
import { saleStatus } from '../../core/src/publishing/rules.ts';
import { transaction } from './transaction.ts';

interface Metadata {
  map: string; revision: number; now: Date; status: string; currency: string;
  start: Date; finish: Date; eventEnd: Date;
}
const metadata = `SELECT e.seat_map_version_id AS map,coalesce(r.revision,0) AS revision,
  statement_timestamp() AS now,e.status,e.currency,sale_starts_at AS start,sale_ends_at AS finish,event_ends_at AS "eventEnd"
  FROM events e JOIN organizations o ON o.id=e.organization_id
  LEFT JOIN inventory_revisions r ON r.event_id=e.id
  WHERE e.id=$1 AND e.status<>'DRAFT' AND o.verified_status='APPROVED' AND e.seat_map_version_id IS NOT NULL`;

async function visible(client: PoolClient | Pool, event: string) {
  const row = (await client.query<Metadata>(metadata, [event])).rows[0];
  if (!row) throw new AccessError(404, 'not_found');
  return row;
}

function bookable(meta: Metadata) {
  return saleStatus(meta.status, { saleStarts: +meta.start, saleEnds: +meta.finish, eventEnds: +meta.eventEnd }, +meta.now, true) === 'ON_SALE';
}

export function inventoryReadStore(pool: Pool) {
  return {
    snapshot(event: string): Promise<InventorySnapshot> {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const meta = await visible(client, event);
        const sections = (await client.query<InventorySnapshot['sections'][number]>(`SELECT id,name,stand,type FROM venue_sections
          WHERE version_id=$1 ORDER BY stand,name,id`, [meta.map])).rows;
        const tiers = (await client.query<InventorySnapshot['tiers'][number]>(`SELECT id,name,color_hex AS color,price_minor AS "priceMinor",
          sales_limit-reserved_quantity-sold_quantity AS available FROM ticket_tiers WHERE event_id=$1 ORDER BY price_minor,id`, [event])).rows;
        const seats = (await client.query<InventorySeat>(`SELECT e.id,v.section_id AS "sectionId",e.tier_id AS "tierId",
          v.row_label AS row,v.seat_number AS number,v.x,v.y,v.accessible,e.status
          FROM event_seats e JOIN venue_seats v ON v.id=e.venue_seat_id
          WHERE e.event_id=$1 ORDER BY v.section_id,v.y,v.x,e.id`, [event])).rows;
        const generalAdmission = (await client.query<InventorySnapshot['generalAdmission'][number]>(`SELECT g.section_id AS "sectionId",
          g.tier_id AS "tierId",0 AS quantity,least(g.capacity-g.reserved_quantity-g.sold_quantity,
            i.capacity-i.reserved_quantity-i.sold_quantity,t.sales_limit-t.reserved_quantity-t.sold_quantity) AS available
          FROM ga_tier_inventory g JOIN event_inventory i USING (event_id,section_id)
          JOIN ticket_tiers t ON t.event_id=g.event_id AND t.id=g.tier_id
          WHERE g.event_id=$1 ORDER BY g.section_id,g.tier_id`, [event])).rows;
        return { revision: meta.revision, serverTime: meta.now.toISOString(), currency: meta.currency, sections, tiers, seats, generalAdmission,
          bookable: bookable(meta) };
      });
    },
    async updates(event: string, cursor: number) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const meta = await visible(client, event);
        const { revision } = meta;
        const available = bookable(meta);
        if (cursor > revision || revision - cursor > 128) return { reset: true, revision, items: [], available };
        if (cursor === revision) return { reset: false, revision, items: [], available };
        const { rows: items } = await client.query<{ revision: number; payload: object }>(`SELECT revision,payload FROM inventory_outbox
          WHERE event_id=$1 AND revision>$2 ORDER BY revision LIMIT 128`, [event, cursor]);
        const reset = items.length !== revision - cursor || items.some((row, index) => row.revision !== cursor + index + 1);
        return { reset, revision, items: reset ? [] : items, available };
      });
    },
  };
}

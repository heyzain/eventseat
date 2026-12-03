import type { Pool } from 'pg';
import { pageSize } from '../../contracts/src/discovery.ts';
import type { Filters, PublicEvent } from '../../contracts/src/discovery.ts';
import { saleStatus } from '../../core/src/publishing/rules.ts';

interface ListingRow {
  id: string; title: string; category: string; venue: string; city: string; timezone: string;
  startsAt: Date; endsAt: Date; saleStarts: Date; saleEnds: Date; now: Date;
  currency: string; status: string; priceMinor: number; maxPriceMinor: number;
  description: string; available: boolean;
}

const columns = `e.id,e.title,e.category,v.name AS venue,v.city,e.timezone,e.currency,e.status,e.description,
  e.event_starts_at AS "startsAt",e.event_ends_at AS "endsAt",e.sale_starts_at AS "saleStarts",
  e.sale_ends_at AS "saleEnds",statement_timestamp() AS now,p."priceMinor",p."maxPriceMinor",p.available`;
const from = (source: 'events' | 'candidates') => `FROM ${source} e JOIN venues v ON v.id=e.venue_id JOIN organizations o ON o.id=e.organization_id
  JOIN LATERAL (
    SELECT min(t.price_minor)::integer AS "priceMinor", max(t.price_minor)::integer AS "maxPriceMinor",
      coalesce(bool_or(supply.available > 0 AND
        (t.sales_limit IS NULL OR supply.claimed < t.sales_limit)), false) AS available
    FROM ticket_tiers t
    JOIN LATERAL (
      SELECT count(*) FILTER (WHERE status='AVAILABLE') + coalesce((
        SELECT sum(least(g.capacity-g.reserved_quantity-g.sold_quantity,i.capacity-i.reserved_quantity-i.sold_quantity))
        FROM ga_tier_inventory g JOIN event_inventory i USING (event_id,section_id)
        WHERE g.event_id=e.id AND g.tier_id=t.id),0) AS available,
      count(*) FILTER (WHERE status IN ('HELD','SOLD')) + coalesce((
        SELECT sum(reserved_quantity+sold_quantity) FROM ga_tier_inventory WHERE event_id=e.id AND tier_id=t.id
      ),0) AS claimed
      FROM event_seats WHERE event_id=e.id AND tier_id=t.id
    ) supply ON true
    WHERE t.event_id=e.id
  ) p ON p."priceMinor" IS NOT NULL
  WHERE e.status<>'DRAFT' AND o.verified_status='APPROVED'`;

function expose(row: ListingRow): PublicEvent {
  return {
    id: row.id, title: row.title, category: row.category, venue: row.venue, city: row.city,
    timezone: row.timezone, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(),
    currency: row.currency, priceMinor: row.priceMinor, maxPriceMinor: row.maxPriceMinor,
    status: saleStatus(row.status, { saleStarts: +row.saleStarts, saleEnds: +row.saleEnds, eventEnds: +row.endsAt }, +row.now, row.available),
  };
}

export function discoveryStore(pool: Pool) {
  return {
    async list(filters: Filters) {
      const result = await pool.query<ListingRow>(`WITH candidates AS MATERIALIZED (
        SELECT e.* FROM events e JOIN venues v ON v.id=e.venue_id JOIN organizations o ON o.id=e.organization_id
        WHERE e.status<>'DRAFT' AND o.verified_status='APPROVED' AND e.event_ends_at>statement_timestamp()
        AND EXISTS(SELECT 1 FROM ticket_tiers t WHERE t.event_id=e.id)
        AND ($1='' OR strpos(lower(e.title || ' ' || v.name),lower($1))>0)
        AND ($2='' OR lower(v.city)=lower($2))
        AND ($3='' OR lower(e.category)=lower($3))
        AND (NULLIF($4,'') IS NULL OR (e.event_starts_at AT TIME ZONE e.timezone)::date=NULLIF($4,'')::date)
        ORDER BY e.featured DESC,e.event_starts_at,e.id LIMIT $5 OFFSET $6
      ) SELECT ${columns} ${from('candidates')} ORDER BY e.featured DESC,e.event_starts_at,e.id`,
      [filters.q, filters.city, filters.category, filters.date, pageSize + 1, (filters.page - 1) * pageSize]);
      return { items: result.rows.slice(0, pageSize).map(expose), hasMore: result.rows.length > pageSize };
    },
    async details(id: string) {
      const row = (await pool.query<ListingRow>(`SELECT ${columns} ${from('events')} AND e.id=$1`, [id])).rows[0];
      return row ? { ...expose(row), description: row.description } : null;
    },
  };
}

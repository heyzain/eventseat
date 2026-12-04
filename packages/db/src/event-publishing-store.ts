import type { Pool, PoolClient } from 'pg';
import type { Principal } from '../../core/src/access/policy.ts';
import { AccessError } from '../../core/src/identity/credentials.ts';
import { parsePromo } from '../../core/src/commerce/pricing.ts';
import { buildInventory, parseEvent, parseLayout, saleStatus } from '../../core/src/publishing/rules.ts';
import type { EventDraft } from '../../contracts/src/publishing.ts';
import { audit, lockOrg, scoped } from './access-store.ts';
import { transaction } from './transaction.ts';
import { recordInventoryRevision } from './inventory-write.ts';

async function snapshot(client: PoolClient, org: string, draft: EventDraft) {
  const row = (await client.query(`SELECT m.layout_json, v.timezone FROM seat_map_versions m JOIN venues v ON v.id=m.venue_id
    WHERE m.id=$1 AND v.id=$2 AND v.organization_id=$3 AND v.status='ACTIVE' AND m.published_at IS NOT NULL`,
  [draft.versionId, draft.venueId, org])).rows[0];
  if (!row) throw new AccessError(404, 'not_found');
  const layout = parseLayout(row.layout_json);
  return { timezone: row.timezone as string, inventory: buildInventory(layout, draft) };
}

async function lockEvent(client: PoolClient, actor: Principal, org: string, event: string) {
  await scoped(client, actor, org, 'manage');
  const row = (await client.query('SELECT status,draft_pricing FROM events WHERE id=$1 AND organization_id=$2 FOR UPDATE', [event, org])).rows[0];
  if (!row) throw new AccessError(404, 'not_found');
  await lockOrg(client, actor, org, 'manage');
  return row;
}

function values(org: string, draft: EventDraft, timezone: string) {
  return [org, draft.venueId, draft.versionId, draft.title, draft.category, draft.description, timezone,
    draft.currency, draft.saleStartsAt, draft.saleEndsAt, draft.eventStartsAt, draft.eventEndsAt, draft, draft.featured];
}

export function eventPublishingStore(pool: Pool) {
  return {
    savePromo(actor: Principal, org: string, event: string, raw: Record<string, unknown>) {
      const promo = parsePromo(raw);
      return transaction(pool, async (client) => {
        const current = await lockEvent(client, actor, org, event);
        if (['CANCELED', 'COMPLETED'].includes(current.status)) throw new AccessError(409, 'promo_unavailable');
        const { rows: [entry] } = await client.query<{ id: string; code: string }>(`INSERT INTO promo_codes
          (event_id,code,discount_bps,usage_limit,per_buyer_limit,active,ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (event_id,code) DO UPDATE SET discount_bps=excluded.discount_bps,usage_limit=excluded.usage_limit,
          per_buyer_limit=excluded.per_buyer_limit,active=excluded.active,ends_at=excluded.ends_at
          WHERE promo_codes.reserved_count::bigint+promo_codes.redeemed_count<=excluded.usage_limit RETURNING id,code`,
        [event, promo.code, promo.discountBps, promo.usageLimit, promo.perBuyerLimit, promo.active, promo.endsAt]);
        if (!entry) throw new AccessError(409, 'promo_quota_in_use');
        await audit(client, actor, org, 'event.promo_saved', event, { promoId: entry.id, ...promo });
        return entry;
      });
    },
    details(actor: Principal, org: string, event: string) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, org, 'read');
        const row = (await client.query(`SELECT id,title,status,draft_pricing AS draft FROM events
          WHERE id=$1 AND organization_id=$2`, [event, org])).rows[0];
        if (!row) throw new AccessError(404, 'not_found');
        return row;
      });
    },
    save(actor: Principal, org: string, event: string | null, raw: unknown) {
      const draft = parseEvent(raw);
      return transaction(pool, async (client) => {
        if (event) {
          const row = await lockEvent(client, actor, org, event);
          if (row.status !== 'DRAFT') throw new AccessError(409, 'published_event_protected');
        } else {
          await lockOrg(client, actor, org, 'manage');
        }
        const { timezone } = await snapshot(client, org, draft);
        const args = values(org, draft, timezone);
        const result = event ? await client.query(`UPDATE events SET venue_id=$2,seat_map_version_id=$3,title=$4,category=$5,
          description=$6,timezone=$7,currency=$8,sale_starts_at=$9,sale_ends_at=$10,event_starts_at=$11,event_ends_at=$12,
          draft_pricing=$13,featured=$14 WHERE organization_id=$1 AND id=$15 RETURNING id`, [...args, event]) :
          await client.query(`INSERT INTO events (organization_id,venue_id,seat_map_version_id,title,category,description,
            timezone,currency,sale_starts_at,sale_ends_at,event_starts_at,event_ends_at,draft_pricing,featured)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, args);
        const id = result.rows[0].id as string;
        await audit(client, actor, org, 'event.draft_saved', id);
        return { id };
      });
    },
    publish(actor: Principal, org: string, event: string, raw: unknown) {
      const expected = parseEvent(raw);
      return transaction(pool, async (client) => {
        const row = await lockEvent(client, actor, org, event);
        if (row.status !== 'DRAFT') throw new AccessError(409, 'published_event_protected');
        const organization = (await client.query('SELECT verified_status FROM organizations WHERE id=$1', [org])).rows[0];
        if (organization.verified_status !== 'APPROVED') throw new AccessError(403, 'organization_approval_required');
        const draft = parseEvent(row.draft_pricing);
        if (JSON.stringify(draft) !== JSON.stringify(expected)) throw new AccessError(409, 'event_draft_changed');
        const now = (await client.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
        if (now >= new Date(draft.saleEndsAt)) throw new AccessError(400, 'sale_window_ended');
        const { inventory } = await snapshot(client, org, draft);
        const tiers = new Map<string, string>();
        for (const tier of draft.tiers) {
          const inserted = await client.query(`INSERT INTO ticket_tiers(event_id,name,price_minor,color_hex,sales_limit)
            VALUES ($1,$2,$3,$4,$5) RETURNING id`, [event, tier.name, tier.priceMinor, tier.colorHex, tier.salesLimit]);
          tiers.set(tier.name, inserted.rows[0].id as string);
        }
        for (const { section, tier } of inventory) {
          const args = [event, draft.versionId, section.name, tiers.get(tier)];
          if (section.type === 'RESERVED') {
            const created = await client.query(`INSERT INTO event_seats(event_id,version_id,venue_seat_id,tier_id)
              SELECT $1,s.version_id,s.id,$4 FROM venue_seats s JOIN venue_sections l ON l.id=s.section_id
              WHERE s.version_id=$2 AND l.name=$3`, args);
            if (created.rowCount !== section.seats.length) throw new AccessError(409, 'invalid_snapshot_inventory');
          } else {
            const created = await client.query(`WITH section_inventory AS (
              INSERT INTO event_inventory(event_id,version_id,section_id,capacity)
              SELECT $1,version_id,id,capacity FROM venue_sections WHERE version_id=$2 AND name=$3 AND type='GENERAL_ADMISSION'
              RETURNING event_id,section_id,capacity)
              INSERT INTO ga_tier_inventory(event_id,section_id,tier_id,capacity)
              SELECT event_id,section_id,$4,capacity FROM section_inventory`, args);
            if (created.rowCount !== 1) throw new AccessError(409, 'invalid_snapshot_inventory');
          }
        }
        await client.query("UPDATE events SET status='PUBLISHED' WHERE id=$1 AND organization_id=$2", [event, org]);
        await audit(client, actor, org, 'event.published', event);
        return { id: event, status: 'PUBLISHED' };
      });
    },
    transition(actor: Principal, org: string, event: string, action: unknown) {
      return transaction(pool, async (client) => {
        const row = await lockEvent(client, actor, org, event);
        const result = (await client.query(`SELECT sale_starts_at AS starts,sale_ends_at AS ends,event_ends_at AS "eventEnds",
          clock_timestamp() AS now,
          EXISTS(SELECT 1 FROM event_seats WHERE event_id=$1 AND status IN ('HELD','SOLD')) OR
          EXISTS(SELECT 1 FROM event_inventory WHERE event_id=$1 AND (reserved_quantity>0 OR sold_quantity>0)) AS allocated
          FROM events WHERE id=$1`, [event])).rows[0];
        const current = saleStatus(row.status, { saleStarts: +result.starts, saleEnds: +result.ends, eventEnds: +result.eventEnds }, +result.now, true);
        let next;
        if (action === 'pause' && current === 'ON_SALE') next = 'SALES_PAUSED';
        if (action === 'resume' && current === 'SALES_PAUSED') next = 'ON_SALE';
        if ((action === 'cancel' || action === 'postpone') && !result.allocated &&
            ['COMING_SOON', 'ON_SALE', 'SALES_PAUSED', 'SALES_CLOSED'].includes(current)) {
          next = action === 'cancel' ? 'CANCELED' : 'POSTPONED';
        }
        if (!next) throw new AccessError(409, 'invalid_event_transition');
        await client.query('UPDATE events SET status=$3 WHERE id=$1 AND organization_id=$2', [event, org, next]);
        await audit(client, actor, org, 'event.status_changed', event, { from: row.status, to: next });
        await recordInventoryRevision(client, event);
        return { id: event, status: next };
      });
    },
  };
}

import type { Pool } from 'pg';
import type { Principal } from '../../core/src/access/policy.ts';
import { AccessError } from '../../core/src/identity/credentials.ts';
import { parseLayout, parseVenue } from '../../core/src/publishing/rules.ts';
import { audit, lockOrg } from './access-store.ts';
import { transaction } from './transaction.ts';

export function venueStore(pool: Pool) {
  return {
    list(actor: Principal, org: string) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, org, 'read');
        return (await client.query(`SELECT v.id,v.name,v.city,v.timezone,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'number',m.version,'sections',
              (SELECT jsonb_agg(section->>'name') FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(m.layout_json->'sections')='array' THEN m.layout_json->'sections' ELSE '[]' END) section)) ORDER BY m.version DESC)
            FROM (SELECT id,version,layout_json FROM seat_map_versions WHERE venue_id=v.id AND published_at IS NOT NULL ORDER BY version DESC LIMIT 8) m), '[]') AS versions
          FROM venues v WHERE v.organization_id=$1 AND v.status='ACTIVE' ORDER BY v.name,v.id LIMIT 50`, [org])).rows;
      });
    },
    details(actor: Principal, org: string, venue: string) {
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, org, 'read');
        const row = (await client.query('SELECT id,draft_layout AS "draftLayout" FROM venues WHERE id=$1 AND organization_id=$2', [venue, org])).rows[0];
        if (!row) throw new AccessError(404, 'not_found');
        return row;
      });
    },
    create(actor: Principal, org: string, value: unknown) {
      const venue = parseVenue(value);
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, org, 'manage');
        const result = await client.query('INSERT INTO venues(organization_id,name,city,timezone) VALUES ($1,$2,$3,$4) RETURNING id',
          [org, venue.name, venue.city, venue.timezone]);
        const id = result.rows[0].id as string;
        await audit(client, actor, org, 'venue.created', id);
        return { id };
      });
    },
    saveDraftLayout(actor: Principal, org: string, venue: string, value: unknown) {
      const layout = parseLayout(value);
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, org, 'manage');
        const result = await client.query("UPDATE venues SET draft_layout=$3 WHERE id=$1 AND organization_id=$2 AND status='ACTIVE'", [venue, org, layout]);
        if (!result.rowCount) throw new AccessError(404, 'not_found');
        await audit(client, actor, org, 'venue.draft_saved', venue);
        return { id: venue };
      });
    },
    publishLayoutVersion(actor: Principal, org: string, venue: string, expectedDraft: unknown) {
      const expected = parseLayout(expectedDraft);
      return transaction(pool, async (client) => {
        await lockOrg(client, actor, org, 'manage');
        const result = await client.query(`SELECT draft_layout, draft_layout=$3::jsonb AS matches
          FROM venues WHERE id=$1 AND organization_id=$2 AND status='ACTIVE' FOR UPDATE`, [venue, org, expected]);
        const row = result.rows[0];
        if (!row) throw new AccessError(404, 'not_found');
        if (!row.matches) throw new AccessError(409, 'venue_draft_changed');
        const layout = parseLayout(row.draft_layout);
        const version = (await client.query(`INSERT INTO seat_map_versions (venue_id,version,layout_json,published_at)
          SELECT $1,coalesce(max(version),0)+1,$2,NULL FROM seat_map_versions WHERE venue_id=$1 RETURNING id,version`, [venue, layout])).rows[0];
        for (const section of layout.sections) {
          const row = (await client.query(`INSERT INTO venue_sections (version_id,name,stand,type,capacity)
            VALUES ($1,$2,$3,$4,$5) RETURNING id`, [
            version.id, section.name, section.stand, section.type, section.type === 'RESERVED' ? section.seats.length : section.capacity,
          ])).rows[0];
          if (section.type === 'RESERVED') {
            await client.query(`INSERT INTO venue_seats (section_id,version_id,row_label,seat_number,x,y,accessible)
              SELECT $1,$2,s."row",s.number,s.x,s.y,s.accessible
              FROM jsonb_to_recordset($3::jsonb) AS s("row" text,number text,x integer,y integer,accessible boolean)`,
            [row.id, version.id, JSON.stringify(section.seats)]);
          }
        }
        await client.query('UPDATE seat_map_versions SET published_at=clock_timestamp() WHERE id=$1', [version.id]);
        await audit(client, actor, org, 'venue.layout_published', venue, { version: version.version });
        return { id: version.id as string, number: version.version as number };
      });
    },
  };
}

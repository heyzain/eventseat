import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { venueStore } from '../../packages/db/src/venue-store.ts';
import { eventPublishingStore } from '../../packages/db/src/event-publishing-store.ts';
import { discoveryStore } from '../../packages/db/src/discovery-store.ts';
import { discoveryFilters } from '../../packages/contracts/src/discovery.ts';
import { reservationStore } from '../../packages/db/src/reservation-store.ts';
import { randomUUID } from 'node:crypto';

export async function publishingFlows(t, { schema, owner, apiUrl, orgB, user }) {
  const pool = new Pool({ connectionString: apiUrl.href, options: '-c search_path=' + schema });
  t.after(() => pool.end());
  const actor = { id: user, email: 'alice@example.test', verified: true };
  const org = (await owner.query("INSERT INTO organizations(name,verified_status) VALUES ('Event Team','APPROVED') RETURNING id")).rows[0].id;
  await owner.query("INSERT INTO organization_members(organization_id,user_id,member_role) VALUES ($1,$2,'OWNER')", [org, user]);
  const venues = venueStore(pool);
  const events = eventPublishingStore(pool);
  const discover = discoveryStore(pool);
  const venue = await venues.create(actor, org, { name: 'Arts Hall', city: 'Lahore', timezone: 'Asia/Karachi' });
  const layout = { sections: [
    { name: 'Orchestra', type: 'RESERVED', seats: [{ row: 'A', number: '1', x: 0, y: 0, accessible: true }] },
    { name: 'Floor', type: 'GENERAL_ADMISSION', capacity: 40 },
  ] };
  await assert.rejects(venues.saveDraftLayout(actor, orgB, venue.id, layout), { status: 404 });
  await venues.saveDraftLayout(actor, org, venue.id, layout);
  const original = await venues.publishLayoutVersion(actor, org, venue.id, layout);
  const revised = { sections: [layout.sections[0], { ...layout.sections[1], capacity: 70 }] };
  await venues.saveDraftLayout(actor, org, venue.id, revised);
  await assert.rejects(venues.publishLayoutVersion(actor, org, venue.id, layout), { status: 409 });
  const second = await venues.publishLayoutVersion(actor, org, venue.id, revised);
  assert.equal(second.number, original.number + 1);
  assert.equal((await owner.query('SELECT capacity FROM venue_sections WHERE name=$1 AND version_id=$2', ['Floor', original.id])).rows[0].capacity, 40);
  await assert.rejects(pool.query("UPDATE seat_map_versions SET layout_json='{}' WHERE id=$1", [original.id]), { code: '42501' });
  await assert.rejects(pool.query('UPDATE seat_map_versions SET published_at=NULL WHERE id=$1', [original.id]), { code: '23514' });
  await assert.rejects(pool.query(`INSERT INTO venue_sections(version_id,name,stand,type,capacity)
    VALUES ($1,'Extra','','GENERAL_ADMISSION',1)`, [original.id]), { code: '23514' });
  const orchestra = (await owner.query("SELECT id FROM venue_sections WHERE version_id=$1 AND name='Orchestra'", [original.id])).rows[0].id;
  await assert.rejects(pool.query(`INSERT INTO venue_seats(section_id,version_id,row_label,seat_number,x,y,accessible)
    VALUES ($1,$2,'Z','99',2,2,false)`, [orchestra, original.id]), { code: '23514' });

  const time = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
  const draft = {
    venueId: venue.id, versionId: original.id, title: 'Late Night Jazz', description: 'A live jazz programme',
    category: 'Live Music', currency: 'PKR', saleStartsAt: time(-1), saleEndsAt: time(2),
    eventStartsAt: time(3), eventEndsAt: time(5),
    tiers: [{ name: 'Reserved', priceMinor: 125000, colorHex: '#C5F59B' }, { name: 'Standing', priceMinor: 85000, colorHex: '#8E9692' }],
    sections: [{ name: 'Orchestra', tier: 'Reserved' }, { name: 'Floor', tier: 'Standing' }],
  };
  const foreignVenue = (await owner.query("INSERT INTO venues(organization_id,name,city,timezone) VALUES ($1,'Foreign','Lahore','UTC') RETURNING id", [orgB])).rows[0].id;
  await assert.rejects(events.save(actor, org, null, { ...draft, venueId: foreignVenue }), { status: 404 });
  const first = await events.save(actor, org, null, draft);
  const secondDraft = { ...draft, title: 'Second Show', saleStartsAt: time(1) };
  const other = await events.save(actor, org, null, secondDraft);
  const expiredStart = time(-4);
  const expiredEnd = time(-2);
  const invalid = await events.save(actor, org, null, { ...draft, title: 'Expired Sales', saleStartsAt: expiredStart, saleEndsAt: expiredEnd });
  assert.equal(await discover.details(first.id), null);
  await assert.rejects(events.publish(actor, org, invalid.id, { ...draft, title: 'Expired Sales', saleStartsAt: expiredStart, saleEndsAt: expiredEnd }), { status: 400, code: 'sale_window_ended' });
  await assert.rejects(events.publish(actor, org, first.id, { ...draft, title: 'Stale title' }), { status: 409, code: 'event_draft_changed' });
  const outcomes = await Promise.allSettled([events.publish(actor, org, first.id, draft), events.publish(actor, org, first.id, draft)]);
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find((result) => result.status === 'rejected').reason.status, 409);
  await events.publish(actor, org, other.id, secondDraft);
  for (const event of [first, other]) {
    assert.equal((await owner.query('SELECT count(*)::int AS count FROM event_seats WHERE event_id=$1', [event.id])).rows[0].count, 1);
    assert.equal((await owner.query('SELECT capacity FROM event_inventory WHERE event_id=$1', [event.id])).rows[0].capacity, 40);
  }
  assert.equal((await discover.details(other.id)).status, 'COMING_SOON');
  await events.transition(actor, org, first.id, 'pause');
  assert.equal((await discover.details(first.id)).status, 'SALES_PAUSED');
  await events.transition(actor, org, first.id, 'resume');

  const localDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(draft.eventStartsAt));
  const filters = discoveryFilters(new URLSearchParams({ q: 'jazz', city: 'LAHORE', category: 'Live Music', date: localDate }));
  const found = await discover.list(filters);
  assert.deepEqual(found.items.map((item) => item.id), [first.id]);
  assert.equal(found.items[0].priceMinor, 85000);
  assert.equal(found.items[0].description, undefined);
  assert.deepEqual((await discover.list({ ...filters, city: 'Karachi' })).items, []);
  assert.equal((await discover.details(first.id)).description, draft.description);
  await assert.rejects(events.save(actor, org, first.id, { ...draft, versionId: second.id }), { status: 409 });
  await owner.query('UPDATE users SET email_verified_at=clock_timestamp() WHERE id=$1', [user]);
  const seat = (await owner.query('SELECT id FROM event_seats WHERE event_id=$1', [first.id])).rows[0].id;
  const reservations = reservationStore(pool);
  const hold = await reservations.reserve(first.id, user, randomUUID(), { seatIds: [seat], generalAdmission: [] });
  await reservations.beginCheckout(first.id, hold.id, user);
  assert.equal(await reservations.confirmInventory(first.id, hold.id), true);
  await owner.query("UPDATE event_inventory SET sold_quantity=capacity WHERE event_id=$1", [first.id]);
  assert.equal((await discover.details(first.id)).status, 'SOLD_OUT');
  await assert.rejects(owner.query("UPDATE event_seats SET id=gen_random_uuid() WHERE event_id=$1", [first.id]), { code: '23514' });
  await assert.rejects(events.transition(actor, org, first.id, 'cancel'), { status: 409 });
  assert.equal((await discover.details(other.id)).status, 'COMING_SOON');
  await events.transition(actor, org, other.id, 'cancel');
  assert.equal((await discover.details(other.id)).status, 'CANCELED');
  const audit = await owner.query("SELECT count(*)::int AS count FROM audit_log WHERE organization_id=$1 AND action='event.published'", [org]);
  assert.equal(audit.rows[0].count, 2);
}

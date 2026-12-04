import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import { publishingFlows } from './publishing-flows.mjs';
import { accountFlows } from './account-flows.mjs';
import { migrateDatabase } from '../../packages/db/src/migrate.ts';

function testUrl(name, role) {
  assert.ok(process.env[name], name + ' is required. See docs/LOCAL-DEVELOPMENT.md.');
  const url = new URL(process.env[name]);
  assert.equal(url.pathname, '/eventseat_test', name + ' must target eventseat_test');
  assert.equal(url.username, role, name + ' must use the expected role');
  return url;
}

function hasCode(code, constraint) {
  return (error) => error.code === code && (!constraint || error.constraint === constraint);
}

test('fresh migration, replay, tenant constraints and least-privilege roles', { timeout: 60000 }, async (t) => {
  const migrator = testUrl('TEST_DATABASE_URL', 'eventseat_migrator');
  const apiUrl = testUrl('TEST_API_DATABASE_URL', 'eventseat_api');
  const workerUrl = testUrl('TEST_WORKER_DATABASE_URL', 'eventseat_worker');
  for (const url of [apiUrl, workerUrl]) {
    assert.equal(url.host, migrator.host, 'all database connections must target the same test host');
  }

  const schema = 'eventseat_test_' + randomBytes(8).toString('hex');
  const owner = new Client({ connectionString: migrator.href, connectionTimeoutMillis: 3000 });
  const api = new Client({ connectionString: apiUrl.href, connectionTimeoutMillis: 3000 });
  const worker = new Client({ connectionString: workerUrl.href, connectionTimeoutMillis: 3000 });
  let created = false;
  t.after(async () => {
    try {
      await Promise.all([api.end(), worker.end()]);
      if (created) await owner.query('DROP SCHEMA "' + schema + '" CASCADE');
    } finally {
      await owner.end();
    }
  });

  await owner.connect();
  const identity = await owner.query('SELECT current_database() AS database, current_user AS role');
  assert.deepEqual(identity.rows[0], { database: 'eventseat_test', role: 'eventseat_migrator' });
  await owner.query('CREATE SCHEMA "' + schema + '"');
  created = true;
  await migrateDatabase(migrator.href, schema);
  await migrateDatabase(migrator.href, schema);
  await owner.query('SET search_path TO "' + schema + '"');

  const expectedTables = [
    '__drizzle_migrations', 'account_mail', 'account_sessions', 'account_tokens', 'audit_log',
    'event_inventory', 'event_seats', 'event_staff_assignments', 'events', 'ga_tier_inventory', 'inventory_outbox', 'inventory_revisions',
    'order_items', 'orders', 'organization_invites', 'organization_members', 'organizations', 'payment_captures', 'promo_codes', 'promo_redemptions',
    'reservation_items', 'reservations', 'seat_allocations',
    'seat_map_versions', 'ticket_outbox', 'ticket_tiers', 'ticket_transfers', 'tickets', 'users', 'venue_seats', 'venue_sections', 'venues', 'webhook_events',
  ];
  const tables = await owner.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
    [schema],
  );
  assert.deepEqual(tables.rows.map((row) => row.table_name), expectedTables);
  assert.equal((await owner.query('SELECT count(*)::integer AS total FROM __drizzle_migrations')).rows[0].total, 9);

  await api.connect();
  await worker.connect();
  await api.query('SET search_path TO "' + schema + '"');
  await worker.query('SET search_path TO "' + schema + '"');

  const userSql = 'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id';
  const user = (await api.query(userSql, ['alice@example.test', 'inert-test-hash'])).rows[0].id;
  await assert.rejects(api.query(userSql, ['Alice@example.test', 'inert-test-hash']), hasCode('23514', 'users_email_normalized'));
  await assert.rejects(api.query(userSql, ['alice@example.test', 'inert-test-hash']), hasCode('23505'));
  await assert.rejects(api.query('CREATE TABLE forbidden (id integer)'), hasCode('42501'));
  await assert.rejects(api.query('SELECT * FROM __drizzle_migrations'), hasCode('42501'));
  await assert.rejects(worker.query('SELECT password_hash FROM users'), hasCode('42501'));
  await assert.rejects(worker.query('SELECT token_hash FROM account_tokens'), hasCode('42501'));
  await assert.rejects(worker.query('CREATE TABLE forbidden (id integer)'), hasCode('42501'));

  const orgA = (await api.query("INSERT INTO organizations (name) VALUES ('A') RETURNING id")).rows[0].id;
  const orgB = (await api.query("INSERT INTO organizations (name) VALUES ('B') RETURNING id")).rows[0].id;
  const memberSql = "INSERT INTO organization_members (organization_id, user_id, member_role) VALUES ($1, $2, 'OWNER')";
  await api.query(memberSql, [orgA, user]);
  await assert.rejects(api.query(memberSql, [orgA, user]), hasCode('23505'));

  const venueSql = "INSERT INTO venues (organization_id, name, city, timezone) VALUES ($1, 'Hall', 'Lahore', 'Asia/Karachi') RETURNING id";
  const venueA = (await api.query(venueSql, [orgA])).rows[0].id;
  const venueB = (await api.query(venueSql, [orgB])).rows[0].id;
  const mapSql = "INSERT INTO seat_map_versions (venue_id, version, layout_json) VALUES ($1, 1, '{}') RETURNING id";
  const mapA = (await api.query(mapSql, [venueA])).rows[0].id;
  const mapB = (await api.query(mapSql, [venueB])).rows[0].id;
  await assert.rejects(api.query(mapSql, [venueA]), hasCode('23505'));

  const eventSql = "INSERT INTO events (organization_id, venue_id, seat_map_version_id, title, category, description, timezone, currency, sale_starts_at, sale_ends_at, event_starts_at, event_ends_at) VALUES ($1,$2,$3,'Show','Music','Test show','Asia/Karachi','PKR','2027-01-01','2027-01-02','2027-02-01',$4) RETURNING id";
  const event = (await api.query(eventSql, [orgA, venueA, mapA, '2027-02-02'])).rows[0].id;
  await assert.rejects(api.query(eventSql, [orgB, venueA, mapA, '2027-02-02']), hasCode('23503', 'events_venue_organization_fk'));
  await assert.rejects(api.query(eventSql, [orgA, venueA, mapB, '2027-02-02']), hasCode('23503', 'events_map_venue_fk'));
  await assert.rejects(api.query(eventSql, [orgA, venueA, mapA, '2027-01-30']), hasCode('23514', 'events_schedule_valid'));

  const staffSql = 'INSERT INTO event_staff_assignments (event_id, user_id) VALUES ($1,$2)';
  await api.query(staffSql, [event, user]);
  await assert.rejects(api.query(staffSql, [event, user]), hasCode('23505'));
  await assert.rejects(
    owner.query('DELETE FROM venues WHERE id = $1', [venueB]),
    hasCode('23001', 'seat_map_versions_venue_id_fkey'),
  );
  await t.test('account lifecycle, cross-tenant access and exact gate assignment', async (subtest) => {
    await accountFlows(subtest, { schema, owner, apiUrl, workerUrl, event, venueA, orgA, orgB, user });
  });
  await t.test('versioned venue publication, isolated event inventory and public discovery', async (subtest) => {
    await publishingFlows(subtest, { schema, owner, apiUrl, orgB, user });
  });
});

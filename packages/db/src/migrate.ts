import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

const migrationsFolder = fileURLToPath(new URL('../migrations/', import.meta.url));

export async function migrateDatabase(databaseUrl: string, schema = 'eventseat') {
  if (!/^(eventseat|eventseat_test_[a-f0-9]{16})$/.test(schema)) {
    throw new Error('Invalid EventSeat migration schema');
  }

  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    const identity = await client.query<{ database: string; role: string }>(
      'SELECT current_database() AS database, current_user AS role',
    );
    if (identity.rows[0]?.role !== 'eventseat_migrator') {
      throw new Error('Migrations require the eventseat_migrator role');
    }
    if (schema !== 'eventseat' && identity.rows[0]?.database !== 'eventseat_test') {
      throw new Error('Test schemas require the eventseat_test database');
    }
    await client.query('SET lock_timeout = 10000');
    // The single session holds the lock until migration and grants finish, or the session ends.
    await client.query("SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtextextended($1, 0))", ['eventseat:migration:' + schema]);
    await client.query('SET search_path TO "' + schema + '", pg_catalog');
    await client.query('CREATE SCHEMA IF NOT EXISTS "' + schema + '"');
    await client.query('GRANT USAGE ON SCHEMA "' + schema + '" TO eventseat_api, eventseat_worker');
    await migrate(drizzle(client), { migrationsFolder, migrationsSchema: schema });
  } finally {
    await client.end();
  }
}

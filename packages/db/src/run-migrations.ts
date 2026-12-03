import { migrateDatabase } from './migrate.ts';

const databaseUrl = process.env.MIGRATOR_DATABASE_URL;
if (!databaseUrl) throw new Error('MIGRATOR_DATABASE_URL is required');
await migrateDatabase(databaseUrl);
console.log('EventSeat migrations applied.');

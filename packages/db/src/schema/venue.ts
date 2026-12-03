import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './identity.ts';

export const venueStatus = pgEnum('venue_status', ['ACTIVE', 'ARCHIVED']);

export const venues = pgTable('venues', {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
  name: text().notNull(),
  city: text().notNull(),
  timezone: text().notNull(),
  draftLayout: jsonb('draft_layout'),
  status: venueStatus().notNull().default('ACTIVE'),
}, (table) => [
  check('venues_draft_layout_check', sql`${table.draftLayout} is null or jsonb_typeof(${table.draftLayout}) = 'object'`),
  unique('venues_organization_id_unique').on(table.organizationId, table.id),
]);

export const seatMapVersions = pgTable('seat_map_versions', {
  id: uuid().primaryKey().defaultRandom(),
  venueId: uuid('venue_id').notNull().references(() => venues.id, { onDelete: 'restrict' }),
  version: integer().notNull(),
  layoutJson: jsonb('layout_json').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
}, (table) => [
  unique('seat_map_versions_venue_id_unique').on(table.venueId, table.id),
  unique('seat_map_versions_venue_version_unique').on(table.venueId, table.version),
  check('seat_map_versions_version_positive', sql`${table.version} > 0`),
  check('seat_map_versions_layout_object', sql`jsonb_typeof(${table.layoutJson}) = 'object'`),
]);

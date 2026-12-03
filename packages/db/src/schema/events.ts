import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, boolean, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { accessStatus, organizations, users } from './identity.ts';
import { seatMapVersions, venues } from './venue.ts';

export const eventStatus = pgEnum('event_status', [
  'DRAFT', 'PUBLISHED', 'ON_SALE', 'SALES_CLOSED', 'COMPLETED', 'SALES_PAUSED', 'POSTPONED', 'CANCELED',
]);

export const events = pgTable('events', {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
  venueId: uuid('venue_id').notNull(),
  seatMapVersionId: uuid('seat_map_version_id'),
  title: text().notNull(),
  category: text().notNull(),
  description: text().notNull(),
  timezone: text().notNull(),
  currency: text().notNull(),
  draftPricing: jsonb('draft_pricing'),
  featured: boolean().notNull().default(false),
  saleStartsAt: timestamp('sale_starts_at', { withTimezone: true }).notNull(),
  saleEndsAt: timestamp('sale_ends_at', { withTimezone: true }).notNull(),
  eventStartsAt: timestamp('event_starts_at', { withTimezone: true }).notNull(),
  eventEndsAt: timestamp('event_ends_at', { withTimezone: true }).notNull(),
  status: eventStatus().notNull().default('DRAFT'),
}, (table) => [
  unique('events_id_map_key').on(table.id, table.seatMapVersionId),
  unique('events_organization_id_unique').on(table.organizationId, table.id),
  foreignKey({
    name: 'events_venue_organization_fk',
    columns: [table.organizationId, table.venueId],
    foreignColumns: [venues.organizationId, venues.id],
  }).onDelete('restrict'),
  foreignKey({
    name: 'events_map_venue_fk',
    columns: [table.venueId, table.seatMapVersionId],
    foreignColumns: [seatMapVersions.venueId, seatMapVersions.id],
  }).onDelete('restrict'),
  index('events_discovery_idx').on(table.eventStartsAt, table.id).where(sql`${table.status} <> 'DRAFT'`),
  check('events_draft_pricing_check', sql`${table.draftPricing} is null or jsonb_typeof(${table.draftPricing}) = 'object'`),
  index('events_venue_idx').on(table.venueId, table.seatMapVersionId),
  check('events_currency_format', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  check('events_schedule_valid', sql`${table.saleStartsAt} < ${table.saleEndsAt} and ${table.eventStartsAt} < ${table.eventEndsAt}`),
]);

export const eventStaffAssignments = pgTable('event_staff_assignments', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'restrict' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  status: accessStatus().notNull().default('ACTIVE'),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique('event_staff_assignments_event_user_unique').on(table.eventId, table.userId),
  index('event_staff_assignments_user_idx').on(table.userId),
]);

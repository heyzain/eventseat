import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { events } from './events.ts';
import { eventSeats, gaTierInventory, ticketTiers } from './publishing.ts';
import { reservations } from './reservations.ts';

export const seatAllocations = pgTable('seat_allocations', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull(),
  eventSeatId: uuid('event_seat_id').notNull(),
  reservationId: uuid('reservation_id').notNull(),
  status: text().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closeReason: text('close_reason'),
}, (t) => [
  foreignKey({ columns: [t.eventSeatId, t.eventId], foreignColumns: [eventSeats.id, eventSeats.eventId] }),
  foreignKey({ columns: [t.reservationId, t.eventId], foreignColumns: [reservations.id, reservations.eventId] }),
  index('seat_allocations_reservation_idx').on(t.reservationId),
  uniqueIndex('seat_allocations_one_open_idx').on(t.eventSeatId).where(sql`${t.closedAt} is null`),
  check('seat_allocations_status_check', sql`${t.status} in ('HELD','SOLD','RELEASED')`),
  check('seat_allocations_lifetime_check', sql`
    (${t.status}='HELD' and ${t.closedAt} is null) or ${t.status}='SOLD' or
    (${t.status}='RELEASED' and ${t.closedAt} is not null)`),
  check('seat_allocations_close_reason_check', sql`(${t.closedAt} is null) = (${t.closeReason} is null)`),
]);

export const reservationItems = pgTable('reservation_items', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull(),
  reservationId: uuid('reservation_id').notNull(),
  eventSeatId: uuid('event_seat_id'),
  sectionId: uuid('section_id'),
  tierId: uuid('tier_id').notNull(),
  quantity: integer().notNull(),
  priceMinor: integer('price_minor').notNull(),
  currency: text().notNull(),
}, (t) => [
  unique().on(t.reservationId, t.eventSeatId, t.sectionId, t.tierId).nullsNotDistinct(),
  unique().on(t.id, t.reservationId),
  foreignKey({ columns: [t.reservationId, t.eventId], foreignColumns: [reservations.id, reservations.eventId] }),
  foreignKey({ columns: [t.eventSeatId, t.eventId], foreignColumns: [eventSeats.id, eventSeats.eventId] }),
  foreignKey({ columns: [t.tierId, t.eventId], foreignColumns: [ticketTiers.id, ticketTiers.eventId] }),
  foreignKey({ columns: [t.eventId, t.sectionId, t.tierId], foreignColumns: [gaTierInventory.eventId, gaTierInventory.sectionId, gaTierInventory.tierId] }),
  index('reservation_items_ga_idx').on(t.eventId, t.sectionId, t.reservationId).where(sql`${t.sectionId} is not null`),
  check('reservation_items_quantity_check', sql`${t.quantity} between 1 and 6`),
  check('reservation_items_price_minor_check', sql`${t.priceMinor} >= 0`),
  check('reservation_items_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  check('reservation_items_kind_check', sql`(${t.eventSeatId} is null and ${t.sectionId} is not null) or
    (${t.eventSeatId} is not null and ${t.sectionId} is null and ${t.quantity}=1)`),
]);

export const inventoryRevisions = pgTable('inventory_revisions', {
  eventId: uuid('event_id').primaryKey().references(() => events.id),
  revision: integer().notNull(),
}, (t) => [check('inventory_revisions_revision_check', sql`${t.revision} > 0`)]);

export const inventoryOutbox = pgTable('inventory_outbox', {
  eventId: uuid('event_id').notNull().references(() => events.id),
  revision: integer().notNull(),
  payload: jsonb().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  leaseToken: uuid('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  attempts: integer().notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [
  primaryKey({ columns: [t.eventId, t.revision] }),
  index('inventory_outbox_pending_idx').on(t.nextAttemptAt, t.eventId, t.revision).where(sql`${t.publishedAt} is null`),
  check('inventory_outbox_revision_check', sql`${t.revision} > 0`),
  check('inventory_outbox_payload_check', sql`jsonb_typeof(${t.payload})='object'`),
  check('inventory_outbox_attempts_check', sql`${t.attempts} >= 0`),
]);

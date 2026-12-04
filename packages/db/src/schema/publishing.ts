import { sql } from 'drizzle-orm';
import { check, foreignKey, integer, index, pgTable, primaryKey, text, timestamp, unique, uuid, boolean } from 'drizzle-orm/pg-core';
import { events } from './events.ts';
import { seatMapVersions } from './venue.ts';
import { reservations } from './reservations.ts';

export const venueSections = pgTable('venue_sections', {
  id: uuid().primaryKey().defaultRandom(),
  versionId: uuid('version_id').notNull().references(() => seatMapVersions.id, { onDelete: 'restrict' }),
  name: text().notNull(),
  stand: text().notNull(),
  type: text().notNull(),
  capacity: integer().notNull(),
}, (t) => [
  unique().on(t.id, t.versionId), unique().on(t.versionId, t.name),
  check('venue_sections_type_check', sql`${t.type} in ('RESERVED','GENERAL_ADMISSION')`),
  check('venue_sections_capacity_check', sql`${t.capacity} > 0`),
]);

export const venueSeats = pgTable('venue_seats', {
  id: uuid().primaryKey().defaultRandom(),
  sectionId: uuid('section_id').notNull(),
  versionId: uuid('version_id').notNull(),
  row: text('row_label').notNull(),
  number: text('seat_number').notNull(),
  x: integer().notNull(),
  y: integer().notNull(),
  accessible: boolean().notNull(),
}, (t) => [
  unique().on(t.id, t.versionId), unique().on(t.sectionId, t.row, t.number),
  foreignKey({ columns: [t.sectionId, t.versionId], foreignColumns: [venueSections.id, venueSections.versionId] }).onDelete('restrict'),
  check('venue_seats_x_check', sql`${t.x} between 0 and 10000`),
  check('venue_seats_y_check', sql`${t.y} between 0 and 10000`),
]);

export const ticketTiers = pgTable('ticket_tiers', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'restrict' }),
  name: text().notNull(),
  priceMinor: integer('price_minor').notNull(),
  colorHex: text('color_hex').notNull(),
  salesLimit: integer('sales_limit'),
  reservedQuantity: integer('reserved_quantity').notNull().default(0),
  soldQuantity: integer('sold_quantity').notNull().default(0),
}, (t) => [
  unique().on(t.id, t.eventId), unique().on(t.eventId, t.name),
  check('ticket_tiers_price_minor_check', sql`${t.priceMinor} >= 0`),
  check('ticket_tiers_color_hex_check', sql`${t.colorHex} ~ '^#[0-9A-Fa-f]{6}$'`),
  check('ticket_tiers_sales_limit_check', sql`${t.salesLimit} > 0`),
  check('ticket_tiers_reserved_quantity_check', sql`${t.reservedQuantity} >= 0`),
  check('ticket_tiers_sold_quantity_check', sql`${t.soldQuantity} >= 0`),
  check('ticket_tiers_claims_check', sql`${t.salesLimit} is null or ${t.reservedQuantity}::bigint + ${t.soldQuantity} <= ${t.salesLimit}`),
]);

export const eventSeats = pgTable('event_seats', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull(),
  versionId: uuid('version_id').notNull(),
  venueSeatId: uuid('venue_seat_id').notNull(),
  tierId: uuid('tier_id').notNull(),
  status: text().notNull().default('AVAILABLE'),
  version: integer().notNull().default(0),
  activeReservationId: uuid('active_reservation_id'),
  heldUntil: timestamp('held_until', { withTimezone: true }),
}, (t) => [
  index('event_seats_event_tier_idx').on(t.eventId, t.tierId),
  unique().on(t.eventId, t.venueSeatId),
  unique('event_seats_id_event_key').on(t.id, t.eventId),
  foreignKey({ columns: [t.activeReservationId, t.eventId], foreignColumns: [reservations.id, reservations.eventId] }),
  foreignKey({ columns: [t.eventId, t.versionId], foreignColumns: [events.id, events.seatMapVersionId] }).onDelete('restrict'),
  foreignKey({ columns: [t.venueSeatId, t.versionId], foreignColumns: [venueSeats.id, venueSeats.versionId] }).onDelete('restrict'),
  foreignKey({ columns: [t.tierId, t.eventId], foreignColumns: [ticketTiers.id, ticketTiers.eventId] }).onDelete('restrict'),
  check('event_seats_status_check', sql`${t.status} in ('AVAILABLE','HELD','SOLD','BLOCKED')`),
  check('event_seats_version_check', sql`${t.version} >= 0`),
  check('event_seats_hold_shape', sql`(${t.status}='HELD' and ${t.activeReservationId} is not null and ${t.heldUntil} is not null)
    or (${t.status}<>'HELD' and ${t.activeReservationId} is null and ${t.heldUntil} is null)`),
]);

export const eventInventory = pgTable('event_inventory', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull(),
  versionId: uuid('version_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  capacity: integer().notNull(),
  reservedQuantity: integer('reserved_quantity').notNull().default(0),
  soldQuantity: integer('sold_quantity').notNull().default(0),
  version: integer().notNull().default(0),
}, (t) => [
  unique().on(t.eventId, t.sectionId),
  foreignKey({ columns: [t.eventId, t.versionId], foreignColumns: [events.id, events.seatMapVersionId] }).onDelete('restrict'),
  foreignKey({ columns: [t.sectionId, t.versionId], foreignColumns: [venueSections.id, venueSections.versionId] }).onDelete('restrict'),
  check('event_inventory_capacity_check', sql`${t.capacity} > 0`),
  check('event_inventory_reserved_quantity_check', sql`${t.reservedQuantity} >= 0`),
  check('event_inventory_sold_quantity_check', sql`${t.soldQuantity} >= 0`),
  check('event_inventory_version_check', sql`${t.version} >= 0`),
  check('event_inventory_check', sql`${t.reservedQuantity}::bigint + ${t.soldQuantity} <= ${t.capacity}`),
]);

export const gaTierInventory = pgTable('ga_tier_inventory', {
  eventId: uuid('event_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  tierId: uuid('tier_id').notNull(),
  capacity: integer().notNull(),
  reservedQuantity: integer('reserved_quantity').notNull().default(0),
  soldQuantity: integer('sold_quantity').notNull().default(0),
}, (t) => [
  index('ga_tier_inventory_event_tier_idx').on(t.eventId, t.tierId),
  primaryKey({ columns: [t.eventId, t.sectionId, t.tierId] }),
  foreignKey({ columns: [t.eventId, t.sectionId], foreignColumns: [eventInventory.eventId, eventInventory.sectionId] }).onDelete('restrict'),
  foreignKey({ columns: [t.tierId, t.eventId], foreignColumns: [ticketTiers.id, ticketTiers.eventId] }).onDelete('restrict'),
  check('ga_tier_inventory_capacity_check', sql`${t.capacity} > 0`),
  check('ga_tier_inventory_reserved_quantity_check', sql`${t.reservedQuantity} >= 0`),
  check('ga_tier_inventory_sold_quantity_check', sql`${t.soldQuantity} >= 0`),
  check('ga_tier_inventory_check', sql`${t.reservedQuantity}::bigint + ${t.soldQuantity} <= ${t.capacity}`),
]);

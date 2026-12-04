import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.ts';
import { events } from './events.ts';

export const reservations = pgTable('reservations', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'restrict' }),
  buyerId: uuid('buyer_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  requestKey: uuid('request_key').notNull(),
  requestFingerprint: text('request_fingerprint').notNull(),
  status: text().notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  checkoutDeadlineAt: timestamp('checkout_deadline_at', { withTimezone: true }),
}, (t) => [
  unique().on(t.id, t.eventId), unique().on(t.id, t.eventId, t.buyerId), unique().on(t.buyerId, t.requestKey),
  uniqueIndex('reservations_one_open_per_event_idx').on(t.buyerId, t.eventId).where(sql`${t.status} in ('ACTIVE','CHECKOUT_PENDING')`),
  index('reservations_expiry_idx').on(sql`coalesce(${t.checkoutDeadlineAt},${t.expiresAt})`, t.eventId, t.id)
    .where(sql`${t.status} in ('ACTIVE','CHECKOUT_PENDING')`),
  check('reservations_status_check', sql`${t.status} in ('ACTIVE','CHECKOUT_PENDING','EXPIRED','RELEASED','CONFIRMED')`),
  check('reservations_expiry_duration_check', sql`${t.expiresAt} = ${t.createdAt} + interval '10 minutes'`),
  check('reservations_grace_check', sql`${t.checkoutDeadlineAt} = ${t.expiresAt} + interval '2 minutes'`),
  check('reservations_checkout_state_check', sql`${t.status} not in ('CHECKOUT_PENDING','CONFIRMED') or ${t.checkoutDeadlineAt} is not null`),
]);

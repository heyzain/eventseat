import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { events } from './events.ts';
import { users } from './identity.ts';
import { reservationItems } from './inventory.ts';
import { reservations } from './reservations.ts';

export const promoCodes = pgTable('promo_codes', {
  id: uuid().primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id),
  code: text().notNull(),
  discountBps: integer('discount_bps').notNull(),
  usageLimit: integer('usage_limit').notNull(),
  perBuyerLimit: integer('per_buyer_limit').notNull(),
  active: boolean().notNull().default(true),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  reservedCount: integer('reserved_count').notNull().default(0),
  redeemedCount: integer('redeemed_count').notNull().default(0),
}, (t) => [
  unique().on(t.eventId, t.code), unique().on(t.id, t.eventId),
  check('promo_codes_code_check', sql`${t.code} ~ '^[A-Z0-9_-]{1,32}$'`),
  check('promo_codes_discount_bps_check', sql`${t.discountBps} between 1 and 10000`),
  check('promo_codes_usage_limit_check', sql`${t.usageLimit} > 0`),
  check('promo_codes_per_buyer_limit_check', sql`${t.perBuyerLimit} between 1 and ${t.usageLimit}`),
  check('promo_codes_reserved_count_check', sql`${t.reservedCount} >= 0`),
  check('promo_codes_redeemed_count_check', sql`${t.redeemedCount} >= 0`),
  check('promo_codes_check', sql`${t.reservedCount}::bigint + ${t.redeemedCount} <= ${t.usageLimit}`),
]);

export const orders = pgTable('orders', {
  id: uuid().primaryKey().defaultRandom(),
  reservationId: uuid('reservation_id').notNull().unique(),
  eventId: uuid('event_id').notNull(),
  buyerId: uuid('buyer_id').notNull(),
  requestKey: uuid('request_key').notNull(),
  requestFingerprint: text('request_fingerprint').notNull(),
  currency: text().notNull(),
  subtotalMinor: bigint('subtotal_minor', { mode: 'bigint' }).notNull(),
  discountMinor: bigint('discount_minor', { mode: 'bigint' }).notNull(),
  feesMinor: bigint('fees_minor', { mode: 'bigint' }).notNull(),
  taxMinor: bigint('tax_minor', { mode: 'bigint' }).notNull(),
  totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(),
  status: text().notNull().default('PENDING'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  providerSessionId: text('provider_session_id').unique(),
  paymentUrl: text('payment_url'),
  providerAttemptedAt: timestamp('provider_attempted_at', { withTimezone: true }),
  paymentNextAttemptAt: timestamp('payment_next_attempt_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  providerClosed: boolean('provider_closed').notNull().default(false),
}, (t) => [
  foreignKey({ columns: [t.reservationId, t.eventId, t.buyerId], foreignColumns: [reservations.id, reservations.eventId, reservations.buyerId] }),
  unique().on(t.buyerId, t.requestKey), unique().on(t.id, t.reservationId), unique().on(t.id, t.eventId, t.buyerId),
  index('orders_payment_work_idx').on(t.paymentNextAttemptAt, t.id).where(sql`not ${t.providerClosed}`),
  check('orders_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  check('orders_subtotal_minor_check', sql`${t.subtotalMinor} >= 0`),
  check('orders_discount_minor_check', sql`${t.discountMinor} between 0 and ${t.subtotalMinor}`),
  check('orders_fees_minor_check', sql`${t.feesMinor} >= 0`),
  check('orders_tax_minor_check', sql`${t.taxMinor} >= 0`),
  check('orders_total_minor_check', sql`${t.totalMinor} = ${t.subtotalMinor}-${t.discountMinor}+${t.feesMinor}+${t.taxMinor}`),
  check('orders_status_check', sql`${t.status} in ('PENDING','PAID','FAILED','EXPIRED')`),
]);

export const orderItems = pgTable('order_items', {
  orderId: uuid('order_id').notNull(),
  reservationId: uuid('reservation_id').notNull(),
  reservationItemId: uuid('reservation_item_id').notNull().unique(),
  quantity: integer().notNull(),
  unitPriceMinor: integer('unit_price_minor').notNull(),
}, (t) => [
  primaryKey({ columns: [t.orderId, t.reservationItemId] }),
  foreignKey({ columns: [t.orderId, t.reservationId], foreignColumns: [orders.id, orders.reservationId] }),
  foreignKey({ columns: [t.reservationItemId, t.reservationId], foreignColumns: [reservationItems.id, reservationItems.reservationId] }),
  check('order_items_quantity_check', sql`${t.quantity} between 1 and 6`),
  check('order_items_unit_price_minor_check', sql`${t.unitPriceMinor} >= 0`),
]);

export const promoRedemptions = pgTable('promo_redemptions', {
  orderId: uuid('order_id').primaryKey(),
  promoId: uuid('promo_id').notNull(),
  eventId: uuid('event_id').notNull(),
  buyerId: uuid('buyer_id').notNull(),
  status: text().notNull().default('RESERVED'),
}, (t) => [
  foreignKey({ columns: [t.orderId, t.eventId, t.buyerId], foreignColumns: [orders.id, orders.eventId, orders.buyerId] }),
  foreignKey({ columns: [t.promoId, t.eventId], foreignColumns: [promoCodes.id, promoCodes.eventId] }),
  index('promo_redemptions_quota_idx').on(t.promoId, t.buyerId).where(sql`${t.status} in ('RESERVED','REDEEMED')`),
  check('promo_redemptions_status_check', sql`${t.status} in ('RESERVED','REDEEMED','RELEASED')`),
]);

export const webhookEvents = pgTable('webhook_events', {
  provider: text().notNull(),
  providerEventId: text('provider_event_id').notNull(),
  observation: jsonb().notNull(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  processedAt: timestamp('processed_at', { withTimezone: true }),
}, (t) => [
  primaryKey({ columns: [t.provider, t.providerEventId] }),
  index('webhook_events_work_idx').on(t.nextAttemptAt).where(sql`${t.processedAt} is null`),
  check('webhook_events_provider_check', sql`${t.provider}='stripe'`),
  check('webhook_events_observation_check', sql`jsonb_typeof(${t.observation})='object'`),
]);

export const paymentCaptures = pgTable('payment_captures', {
  providerPaymentId: text('provider_payment_id').primaryKey(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  providerSessionId: text('provider_session_id').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  currency: text().notNull(),
  status: text().notNull(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [
  uniqueIndex('payment_captures_one_applied_idx').on(t.orderId).where(sql`${t.status}='APPLIED'`),
  index('payment_captures_refund_work_idx').on(t.nextAttemptAt).where(sql`${t.status}='REFUND_PENDING'`),
  check('payment_captures_amount_minor_check', sql`${t.amountMinor} > 0`),
  check('payment_captures_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  check('payment_captures_status_check', sql`${t.status} in ('APPLIED','REFUND_PENDING','REFUNDED','REFUND_FAILED')`),
]);

export const tickets = pgTable('tickets', {
  id: uuid().primaryKey(),
  orderId: uuid('order_id').notNull(),
  reservationItemId: uuid('reservation_item_id').notNull(),
  unitNumber: integer('unit_number').notNull(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  credentialNonce: uuid('credential_nonce').notNull(),
  credentialHash: text('credential_hash').notNull().unique(),
  status: text().notNull().default('ACTIVE'),
  checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
}, (t) => [
  foreignKey({ columns: [t.orderId, t.reservationItemId], foreignColumns: [orderItems.orderId, orderItems.reservationItemId] }),
  unique().on(t.orderId, t.reservationItemId, t.unitNumber), index('tickets_owner_idx').on(t.ownerId, t.id),
  check('tickets_unit_number_check', sql`${t.unitNumber} between 1 and 6`),
  check('tickets_credential_hash_check', sql`${t.credentialHash} ~ '^[a-f0-9]{64}$'`),
  check('tickets_status_check', sql`${t.status} in ('ACTIVE','REFUNDED','VOID')`),
]);

export const ticketOutbox = pgTable('ticket_outbox', {
  id: uuid().primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().unique().references(() => orders.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
});

export const ticketTransfers = pgTable('ticket_transfers', {
  id: uuid().primaryKey().defaultRandom(),
  ticketId: uuid('ticket_id').notNull().references(() => tickets.id),
  senderId: uuid('sender_id').notNull().references(() => users.id),
  recipientId: uuid('recipient_id').notNull().references(() => users.id),
  requestKey: uuid('request_key').notNull(),
  status: text().notNull().default('PENDING'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => [
  unique().on(t.senderId, t.requestKey),
  uniqueIndex('ticket_transfers_pending_idx').on(t.ticketId).where(sql`${t.status}='PENDING'`),
  index('ticket_transfers_recipient_idx').on(t.recipientId, t.expiresAt).where(sql`${t.status}='PENDING'`),
  check('ticket_transfers_status_check', sql`${t.status} in ('PENDING','ACCEPTED','CANCELED','EXPIRED')`),
  check('ticket_transfers_check', sql`${t.senderId} <> ${t.recipientId}`),
]);

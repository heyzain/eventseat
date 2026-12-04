import { sql } from 'drizzle-orm';
import { bigint, check, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { memberRole, organizations, users } from './identity.ts';

export const accountSessions = pgTable('account_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => [index('account_sessions_user_idx').on(t.userId), index('account_sessions_expiry_idx').on(t.expiresAt)]);

export const accountTokens = pgTable('account_tokens', {
  id: uuid().primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  purpose: text().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
}, (t) => [
  index('account_tokens_user_idx').on(t.userId, t.purpose),
  index('account_tokens_expiry_idx').on(t.expiresAt),
  check('account_tokens_purpose_check', sql`${t.purpose} in ('verify', 'reset')`),
]);

export const accountMail = pgTable('account_mail', {
  tokenId: uuid('token_id').primaryKey().references(() => accountTokens.id, { onDelete: 'cascade' }),
  capturedAt: timestamp('captured_at', { withTimezone: true }),
});

export const auditLog = pgTable('audit_log', {
  id: bigint({ mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  actorId: uuid('actor_id').references(() => users.id, { onDelete: 'restrict' }),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
  action: text().notNull(),
  targetId: uuid('target_id').notNull(),
  details: jsonb().notNull().default(sql`'{}'::jsonb`),
}, (t) => [
  index('audit_log_organization_idx').on(t.organizationId, t.id),
  check('audit_log_recovery_actor_check', sql`(${t.actorId} is null) = (${t.action} in ('payment.recovery_refunded','payment.recovery_failed'))`),
]);

export const organizationInvites = pgTable('organization_invites', {
  id: uuid().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
  invitedBy: uuid('invited_by').notNull().references(() => users.id, { onDelete: 'restrict' }),
  email: text().notNull(),
  role: memberRole().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [
  check('organization_invites_email_check', sql`length(${t.email}) > 0 and ${t.email} = lower(btrim(${t.email}))`),
  check('organization_invites_role_check', sql`${t.role} <> 'OWNER'`),
  uniqueIndex('organization_invites_pending_idx').on(t.organizationId, t.email)
    .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
]);

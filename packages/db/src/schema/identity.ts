import { sql } from 'drizzle-orm';
import { check, index, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

export const userStatus = pgEnum('user_status', ['ACTIVE', 'SUSPENDED']);
export const organizationStatus = pgEnum('organization_status', ['PENDING', 'APPROVED', 'SUSPENDED']);
export const memberRole = pgEnum('member_role', ['OWNER', 'ADMIN', 'MEMBER']);
export const accessStatus = pgEnum('access_status', ['ACTIVE', 'REVOKED']);

export const users = pgTable('users', {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique('users_email_unique'),
  displayName: text('display_name'),
  passwordHash: text('password_hash').notNull(),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  status: userStatus().notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('users_display_name_check', sql`char_length(${table.displayName}) between 1 and 80`),
  check('users_email_normalized', sql`length(${table.email}) > 0 and ${table.email} = lower(btrim(${table.email}))`),
]);

export const organizations = pgTable('organizations', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  verifiedStatus: organizationStatus('verified_status').notNull().default('PENDING'),
  paymentAccountRef: text('payment_account_ref'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const organizationMembers = pgTable('organization_members', {
  id: uuid().primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  memberRole: memberRole('member_role').notNull(),
  status: accessStatus().notNull().default('ACTIVE'),
}, (table) => [
  unique('organization_members_org_user_unique').on(table.organizationId, table.userId),
  index('organization_members_user_idx').on(table.userId),
]);

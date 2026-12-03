CREATE TYPE user_status AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE organization_status AS ENUM ('PENDING', 'APPROVED', 'SUSPENDED');
CREATE TYPE member_role AS ENUM ('OWNER', 'ADMIN', 'MEMBER');
CREATE TYPE access_status AS ENUM ('ACTIVE', 'REVOKED');
CREATE TYPE venue_status AS ENUM ('ACTIVE', 'ARCHIVED');
CREATE TYPE event_status AS ENUM (
  'DRAFT', 'PUBLISHED', 'ON_SALE', 'SALES_CLOSED', 'COMPLETED',
  'SALES_PAUSED', 'POSTPONED', 'CANCELED'
);
--> statement-breakpoint
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CONSTRAINT users_email_unique UNIQUE,
  password_hash text NOT NULL,
  email_verified_at timestamptz,
  status user_status NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_normalized CHECK (length(email) > 0 AND email = lower(btrim(email)))
);
CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  verified_status organization_status NOT NULL DEFAULT 'PENDING',
  payment_account_ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE organization_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  member_role member_role NOT NULL,
  status access_status NOT NULL DEFAULT 'ACTIVE',
  CONSTRAINT organization_members_org_user_unique UNIQUE (organization_id, user_id)
);
CREATE INDEX organization_members_user_idx ON organization_members (user_id);
--> statement-breakpoint
CREATE TABLE venues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name text NOT NULL,
  city text NOT NULL,
  timezone text NOT NULL,
  status venue_status NOT NULL DEFAULT 'ACTIVE',
  CONSTRAINT venues_organization_id_unique UNIQUE (organization_id, id)
);
CREATE TABLE seat_map_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES venues (id) ON DELETE RESTRICT,
  version integer NOT NULL,
  layout_json jsonb NOT NULL,
  published_at timestamptz,
  CONSTRAINT seat_map_versions_venue_id_unique UNIQUE (venue_id, id),
  CONSTRAINT seat_map_versions_venue_version_unique UNIQUE (venue_id, version),
  CONSTRAINT seat_map_versions_version_positive CHECK (version > 0),
  CONSTRAINT seat_map_versions_layout_object CHECK (jsonb_typeof(layout_json) = 'object')
);
--> statement-breakpoint
CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  venue_id uuid NOT NULL,
  seat_map_version_id uuid,
  title text NOT NULL,
  category text NOT NULL,
  description text NOT NULL,
  timezone text NOT NULL,
  currency text NOT NULL,
  sale_starts_at timestamptz NOT NULL,
  sale_ends_at timestamptz NOT NULL,
  event_starts_at timestamptz NOT NULL,
  event_ends_at timestamptz NOT NULL,
  status event_status NOT NULL DEFAULT 'DRAFT',
  CONSTRAINT events_organization_id_unique UNIQUE (organization_id, id),
  CONSTRAINT events_venue_organization_fk FOREIGN KEY (organization_id, venue_id)
    REFERENCES venues (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT events_map_venue_fk FOREIGN KEY (venue_id, seat_map_version_id)
    REFERENCES seat_map_versions (venue_id, id) ON DELETE RESTRICT,
  CONSTRAINT events_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT events_schedule_valid CHECK (sale_starts_at < sale_ends_at AND event_starts_at < event_ends_at)
);
CREATE INDEX events_venue_idx ON events (venue_id, seat_map_version_id);
CREATE TABLE event_staff_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  status access_status NOT NULL DEFAULT 'ACTIVE',
  assigned_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_staff_assignments_event_user_unique UNIQUE (event_id, user_id)
);
CREATE INDEX event_staff_assignments_user_idx ON event_staff_assignments (user_id);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON users, organizations, organization_members,
  venues, seat_map_versions, events, event_staff_assignments TO eventseat_api;

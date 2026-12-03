ALTER TABLE venues ADD COLUMN draft_layout jsonb
  CHECK (draft_layout IS NULL OR jsonb_typeof(draft_layout) = 'object');
ALTER TABLE events ADD COLUMN draft_pricing jsonb
  CHECK (draft_pricing IS NULL OR jsonb_typeof(draft_pricing) = 'object');
ALTER TABLE events ADD COLUMN featured boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD CONSTRAINT events_id_map_key UNIQUE (id, seat_map_version_id);

CREATE TABLE venue_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES seat_map_versions(id) ON DELETE RESTRICT,
  name text NOT NULL,
  stand text NOT NULL,
  type text NOT NULL CHECK (type IN ('RESERVED', 'GENERAL_ADMISSION')),
  capacity integer NOT NULL CHECK (capacity > 0),
  UNIQUE (id, version_id),
  UNIQUE (version_id, name)
);
CREATE TABLE venue_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  version_id uuid NOT NULL,
  row_label text NOT NULL,
  seat_number text NOT NULL,
  x integer NOT NULL CHECK (x BETWEEN 0 AND 10000),
  y integer NOT NULL CHECK (y BETWEEN 0 AND 10000),
  accessible boolean NOT NULL,
  FOREIGN KEY (section_id, version_id) REFERENCES venue_sections(id, version_id) ON DELETE RESTRICT,
  UNIQUE (id, version_id),
  UNIQUE (section_id, row_label, seat_number)
);

CREATE TABLE ticket_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  name text NOT NULL,
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  color_hex text NOT NULL CHECK (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  sales_limit integer CHECK (sales_limit > 0),
  UNIQUE (id, event_id),
  UNIQUE (event_id, name)
);

CREATE TABLE event_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  version_id uuid NOT NULL,
  venue_seat_id uuid NOT NULL,
  tier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','HELD','SOLD','BLOCKED')),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  FOREIGN KEY (event_id, version_id) REFERENCES events(id, seat_map_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (venue_seat_id, version_id) REFERENCES venue_seats(id, version_id) ON DELETE RESTRICT,
  FOREIGN KEY (tier_id, event_id) REFERENCES ticket_tiers(id, event_id) ON DELETE RESTRICT,
  UNIQUE (event_id, venue_seat_id)
);

CREATE TABLE event_inventory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  version_id uuid NOT NULL,
  section_id uuid NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  reserved_quantity integer NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  sold_quantity integer NOT NULL DEFAULT 0 CHECK (sold_quantity >= 0),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  CHECK (reserved_quantity::bigint + sold_quantity <= capacity),
  FOREIGN KEY (event_id, version_id) REFERENCES events(id, seat_map_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (section_id, version_id) REFERENCES venue_sections(id, version_id) ON DELETE RESTRICT,
  UNIQUE (event_id, section_id)
);

CREATE TABLE ga_tier_inventory (
  event_id uuid NOT NULL,
  section_id uuid NOT NULL,
  tier_id uuid NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  reserved_quantity integer NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  sold_quantity integer NOT NULL DEFAULT 0 CHECK (sold_quantity >= 0),
  CHECK (reserved_quantity::bigint + sold_quantity <= capacity),
  PRIMARY KEY (event_id, section_id, tier_id),
  FOREIGN KEY (event_id, section_id) REFERENCES event_inventory(event_id, section_id) ON DELETE RESTRICT,
  FOREIGN KEY (tier_id, event_id) REFERENCES ticket_tiers(id, event_id) ON DELETE RESTRICT
);

CREATE INDEX event_seats_event_tier_idx ON event_seats(event_id, tier_id);
CREATE INDEX ga_tier_inventory_event_tier_idx ON ga_tier_inventory(event_id, tier_id);
CREATE INDEX events_discovery_idx ON events (event_starts_at, id) WHERE status <> 'DRAFT';

-- Published layouts and their materialized rows are append-only for the API.
REVOKE UPDATE ON seat_map_versions FROM eventseat_api;
GRANT UPDATE (published_at) ON seat_map_versions TO eventseat_api;
GRANT SELECT, INSERT ON venue_sections, venue_seats, ticket_tiers, event_seats, event_inventory, ga_tier_inventory TO eventseat_api;

CREATE FUNCTION reject_sealed_venue_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sealed_at timestamptz;
BEGIN
  -- The row lock serializes child inserts with finalizing the snapshot.
  SELECT published_at INTO sealed_at FROM seat_map_versions WHERE id=NEW.version_id FOR SHARE;
  IF sealed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Published venue snapshot is sealed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER venue_section_seal BEFORE INSERT ON venue_sections
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_venue_version();
CREATE TRIGGER venue_seat_seal BEFORE INSERT ON venue_seats
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_venue_version();

CREATE FUNCTION reject_sealed_version_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'Published venue snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER venue_version_seal BEFORE UPDATE ON seat_map_versions
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_version_edit();

-- Protect the identity even when a future reservation role can update inventory counters.
CREATE FUNCTION prevent_event_seat_reidentification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.event_id, NEW.version_id, NEW.venue_seat_id, NEW.tier_id)
     IS DISTINCT FROM ROW(OLD.id, OLD.event_id, OLD.version_id, OLD.venue_seat_id, OLD.tier_id) THEN
    RAISE EXCEPTION 'Event seat identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER event_seat_identity_guard BEFORE UPDATE ON event_seats
  FOR EACH ROW EXECUTE FUNCTION prevent_event_seat_reidentification();

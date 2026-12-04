DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM event_seats WHERE status IN ('HELD','SOLD'))
    OR EXISTS (SELECT 1 FROM event_inventory WHERE reserved_quantity<>0 OR sold_quantity<>0)
    OR EXISTS (SELECT 1 FROM ga_tier_inventory WHERE reserved_quantity<>0 OR sold_quantity<>0) THEN
    RAISE EXCEPTION 'Existing claims require reconciliation before installing the reservation engine';
  END IF;
END;
$$;

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  buyer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_key uuid NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CHECKOUT_PENDING','EXPIRED','RELEASED','CONFIRMED')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at = created_at + interval '10 minutes'),
  checkout_deadline_at timestamptz CHECK (checkout_deadline_at = expires_at + interval '2 minutes'),
  CHECK (status NOT IN ('CHECKOUT_PENDING','CONFIRMED') OR checkout_deadline_at IS NOT NULL),
  UNIQUE (id,event_id),
  UNIQUE (buyer_id,request_key)
);
CREATE UNIQUE INDEX reservations_one_open_per_event_idx ON reservations(buyer_id,event_id)
  WHERE status IN ('ACTIVE','CHECKOUT_PENDING');
CREATE INDEX reservations_expiry_idx ON reservations(coalesce(checkout_deadline_at,expires_at),event_id,id)
  WHERE status IN ('ACTIVE','CHECKOUT_PENDING');

ALTER TABLE event_seats ADD CONSTRAINT event_seats_id_event_key UNIQUE (id,event_id);
ALTER TABLE event_seats ADD COLUMN active_reservation_id uuid, ADD COLUMN held_until timestamptz,
  ADD FOREIGN KEY (active_reservation_id,event_id) REFERENCES reservations(id,event_id),
  ADD CONSTRAINT event_seats_hold_shape CHECK (
    (status='HELD' AND active_reservation_id IS NOT NULL AND held_until IS NOT NULL)
    OR (status<>'HELD' AND active_reservation_id IS NULL AND held_until IS NULL)
  );
CREATE TABLE seat_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  event_seat_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('HELD','SOLD','RELEASED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  close_reason text,
  FOREIGN KEY (event_seat_id,event_id) REFERENCES event_seats(id,event_id),
  FOREIGN KEY (reservation_id,event_id) REFERENCES reservations(id,event_id),
  CONSTRAINT seat_allocations_lifetime_check CHECK ((status='HELD' AND closed_at IS NULL) OR status='SOLD' OR (status='RELEASED' AND closed_at IS NOT NULL)),
  CONSTRAINT seat_allocations_close_reason_check CHECK ((closed_at IS NULL) = (close_reason IS NULL))
);
CREATE UNIQUE INDEX seat_allocations_one_open_idx ON seat_allocations(event_seat_id) WHERE closed_at IS NULL;
CREATE INDEX seat_allocations_reservation_idx ON seat_allocations(reservation_id);
CREATE TABLE reservation_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL,
  event_id uuid NOT NULL,
  event_seat_id uuid,
  section_id uuid,
  tier_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 6),
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  CHECK ((event_seat_id IS NULL AND section_id IS NOT NULL) OR (event_seat_id IS NOT NULL AND section_id IS NULL AND quantity=1)),
  FOREIGN KEY (reservation_id,event_id) REFERENCES reservations(id,event_id),
  FOREIGN KEY (event_seat_id,event_id) REFERENCES event_seats(id,event_id),
  FOREIGN KEY (tier_id,event_id) REFERENCES ticket_tiers(id,event_id),
  FOREIGN KEY (event_id,section_id,tier_id) REFERENCES ga_tier_inventory(event_id,section_id,tier_id),
  UNIQUE NULLS NOT DISTINCT (reservation_id,event_seat_id,section_id,tier_id)
);
CREATE INDEX reservation_items_ga_idx ON reservation_items(event_id,section_id,reservation_id) WHERE section_id IS NOT NULL;
ALTER TABLE ticket_tiers ADD COLUMN reserved_quantity integer NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  ADD COLUMN sold_quantity integer NOT NULL DEFAULT 0 CHECK (sold_quantity >= 0),
  ADD CHECK (sales_limit IS NULL OR reserved_quantity::bigint + sold_quantity <= sales_limit);

CREATE TABLE inventory_revisions (
  event_id uuid PRIMARY KEY REFERENCES events(id),
  revision integer NOT NULL CHECK (revision > 0)
);
CREATE TABLE inventory_outbox (
  event_id uuid NOT NULL REFERENCES events(id),
  revision integer NOT NULL CHECK (revision > 0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  PRIMARY KEY (event_id,revision)
);
CREATE INDEX inventory_outbox_pending_idx ON inventory_outbox(created_at,event_id,revision) WHERE published_at IS NULL;

CREATE FUNCTION assert_inventory_seat_projection(seat_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM event_seats s
    LEFT JOIN seat_allocations a ON a.event_seat_id=s.id AND a.closed_at IS NULL
    LEFT JOIN reservations r ON r.id=a.reservation_id
    WHERE s.id=seat_id AND (
      (a.id IS NULL AND s.status NOT IN ('AVAILABLE','BLOCKED'))
      OR (a.status='HELD' AND (s.status<>'HELD' OR s.active_reservation_id IS DISTINCT FROM a.reservation_id
        OR s.held_until IS DISTINCT FROM coalesce(r.checkout_deadline_at,r.expires_at)
        OR r.status NOT IN ('ACTIVE','CHECKOUT_PENDING')))
      OR (a.status='SOLD' AND (s.status<>'SOLD' OR r.status<>'CONFIRMED'))
    )
  ) THEN
    RAISE EXCEPTION 'Event seat and open allocation disagree' USING ERRCODE='23514';
  END IF;
END;
$$;
CREATE FUNCTION validate_inventory_projection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item record;
BEGIN
  IF TG_TABLE_NAME='event_seats' THEN
    PERFORM assert_inventory_seat_projection(NEW.id);
  ELSIF TG_TABLE_NAME='reservations' THEN
    FOR item IN SELECT event_seat_id FROM seat_allocations WHERE reservation_id=NEW.id AND closed_at IS NULL LOOP
      PERFORM assert_inventory_seat_projection(item.event_seat_id);
    END LOOP;
  ELSE
    IF TG_OP<>'INSERT' THEN PERFORM assert_inventory_seat_projection(OLD.event_seat_id); END IF;
    IF TG_OP<>'DELETE' THEN PERFORM assert_inventory_seat_projection(NEW.event_seat_id); END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER event_seats_projection AFTER INSERT OR UPDATE ON event_seats
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_inventory_projection();
CREATE CONSTRAINT TRIGGER allocations_projection AFTER INSERT OR UPDATE OR DELETE ON seat_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_inventory_projection();
CREATE CONSTRAINT TRIGGER reservations_projection AFTER UPDATE ON reservations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_inventory_projection();

GRANT SELECT, INSERT ON reservations,reservation_items,seat_allocations,inventory_revisions,inventory_outbox TO eventseat_api;
GRANT SELECT ON reservations,reservation_items,seat_allocations,inventory_revisions,inventory_outbox TO eventseat_worker;
GRANT UPDATE (status,checkout_deadline_at) ON reservations TO eventseat_api,eventseat_worker;
GRANT UPDATE (status,closed_at,close_reason) ON seat_allocations TO eventseat_api,eventseat_worker;
GRANT UPDATE (status,active_reservation_id,held_until,version) ON event_seats TO eventseat_api,eventseat_worker;
GRANT UPDATE (reserved_quantity,sold_quantity,version) ON event_inventory TO eventseat_api,eventseat_worker;
GRANT UPDATE (reserved_quantity,sold_quantity) ON ga_tier_inventory,ticket_tiers TO eventseat_api,eventseat_worker;
GRANT SELECT ON event_seats,event_inventory,ga_tier_inventory,ticket_tiers TO eventseat_worker;
GRANT SELECT (id,organization_id,currency,status,sale_starts_at,sale_ends_at,event_ends_at) ON events TO eventseat_worker;
GRANT UPDATE (id) ON events TO eventseat_worker;
GRANT SELECT (id,verified_status) ON organizations TO eventseat_worker;
GRANT UPDATE (id) ON organizations TO eventseat_worker;
CREATE FUNCTION inventory_worker_read_lock_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Inventory worker may only lock this row' USING ERRCODE='42501';
END;
$$;
CREATE TRIGGER events_inventory_worker_lock BEFORE UPDATE ON events FOR EACH ROW
  WHEN (current_user='eventseat_worker') EXECUTE FUNCTION inventory_worker_read_lock_only();
CREATE TRIGGER organizations_inventory_worker_lock BEFORE UPDATE ON organizations FOR EACH ROW
  WHEN (current_user='eventseat_worker') EXECUTE FUNCTION inventory_worker_read_lock_only();
GRANT INSERT ON inventory_revisions,inventory_outbox TO eventseat_worker;
GRANT UPDATE (revision) ON inventory_revisions TO eventseat_api,eventseat_worker;
GRANT UPDATE (published_at) ON inventory_outbox TO eventseat_worker;

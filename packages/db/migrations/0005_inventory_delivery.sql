ALTER TABLE inventory_outbox ADD COLUMN lease_token uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp();
DROP INDEX inventory_outbox_pending_idx;
CREATE INDEX inventory_outbox_pending_idx ON inventory_outbox(next_attempt_at,event_id,revision) WHERE published_at IS NULL;
GRANT UPDATE (lease_token,lease_until,next_attempt_at,attempts) ON inventory_outbox TO eventseat_worker;

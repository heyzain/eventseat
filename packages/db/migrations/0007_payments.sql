ALTER TABLE orders ADD COLUMN provider_session_id text UNIQUE,
  ADD COLUMN payment_url text,
  ADD COLUMN provider_attempted_at timestamptz,
  ADD COLUMN payment_next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN provider_closed boolean NOT NULL DEFAULT false;
CREATE INDEX orders_payment_work_idx ON orders(payment_next_attempt_at,id) WHERE NOT provider_closed;

CREATE TABLE webhook_events (
  provider text NOT NULL CHECK (provider='stripe'),
  provider_event_id text NOT NULL,
  observation jsonb NOT NULL CHECK (jsonb_typeof(observation)='object'),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  PRIMARY KEY (provider,provider_event_id)
);
CREATE INDEX webhook_events_work_idx ON webhook_events(next_attempt_at) WHERE processed_at IS NULL;

CREATE TABLE payment_captures (
  provider_payment_id text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  provider_session_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (status IN ('APPLIED','REFUND_PENDING','REFUNDED','REFUND_FAILED')),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX payment_captures_one_applied_idx ON payment_captures(order_id) WHERE status='APPLIED';
CREATE INDEX payment_captures_refund_work_idx ON payment_captures(next_attempt_at) WHERE status='REFUND_PENDING';

ALTER TABLE audit_log ALTER COLUMN actor_id DROP NOT NULL,
  ADD CONSTRAINT audit_log_recovery_actor_check CHECK ((actor_id IS NULL) = (action IN ('payment.recovery_refunded','payment.recovery_failed')));
GRANT INSERT (actor_id,organization_id,action,target_id,details) ON audit_log TO eventseat_worker;

CREATE TABLE tickets (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL,
  reservation_item_id uuid NOT NULL,
  unit_number integer NOT NULL CHECK (unit_number BETWEEN 1 AND 6),
  owner_id uuid NOT NULL REFERENCES users(id),
  credential_nonce uuid NOT NULL,
  credential_hash text NOT NULL UNIQUE CHECK (credential_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REFUNDED','VOID')),
  checked_in_at timestamptz,
  FOREIGN KEY (order_id,reservation_item_id) REFERENCES order_items(order_id,reservation_item_id),
  UNIQUE (order_id,reservation_item_id,unit_number)
);
CREATE INDEX tickets_owner_idx ON tickets(owner_id,id);

CREATE TABLE ticket_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

GRANT INSERT ON webhook_events TO eventseat_api;
GRANT SELECT ON webhook_events,payment_captures,tickets,ticket_outbox TO eventseat_worker;
GRANT INSERT ON payment_captures,tickets,ticket_outbox TO eventseat_worker;
GRANT UPDATE (next_attempt_at,processed_at) ON webhook_events TO eventseat_worker;
GRANT UPDATE (status,next_attempt_at) ON payment_captures TO eventseat_worker;
GRANT UPDATE (status,provider_session_id,payment_url,provider_attempted_at,payment_next_attempt_at,provider_closed) ON orders TO eventseat_worker;
GRANT UPDATE (redeemed_count) ON promo_codes TO eventseat_worker;

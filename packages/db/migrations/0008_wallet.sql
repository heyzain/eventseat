CREATE TABLE ticket_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  sender_id uuid NOT NULL REFERENCES users(id),
  recipient_id uuid NOT NULL REFERENCES users(id),
  request_key uuid NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','CANCELED','EXPIRED')),
  expires_at timestamptz NOT NULL,
  CHECK (sender_id <> recipient_id),
  UNIQUE (sender_id,request_key)
);
CREATE UNIQUE INDEX ticket_transfers_pending_idx ON ticket_transfers(ticket_id) WHERE status='PENDING';
CREATE INDEX ticket_transfers_recipient_idx ON ticket_transfers(recipient_id,expires_at) WHERE status='PENDING';

ALTER TABLE ticket_outbox ADD COLUMN delivered_at timestamptz;
GRANT SELECT ON tickets,ticket_transfers,payment_captures TO eventseat_api;
GRANT INSERT ON ticket_transfers TO eventseat_api;
GRANT UPDATE (status) ON ticket_transfers TO eventseat_api;
GRANT UPDATE (owner_id,credential_nonce,credential_hash) ON tickets TO eventseat_api;
GRANT UPDATE (delivered_at) ON ticket_outbox TO eventseat_worker;
GRANT SELECT (title) ON events TO eventseat_worker;

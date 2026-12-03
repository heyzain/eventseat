CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  action text NOT NULL,
  target_id uuid NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_organization_idx ON audit_log(organization_id, id);
GRANT SELECT, INSERT ON audit_log TO eventseat_api;

CREATE TABLE organization_invites (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  invited_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  email text NOT NULL CHECK (length(email) > 0 AND email = lower(btrim(email))),
  role member_role NOT NULL CHECK (role <> 'OWNER'),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX organization_invites_pending_idx ON organization_invites(organization_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON organization_invites TO eventseat_api;

ALTER TABLE users ADD COLUMN display_name text CHECK (char_length(display_name) BETWEEN 1 AND 80);

CREATE TABLE account_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL
);
CREATE INDEX account_sessions_user_idx ON account_sessions(user_id);
CREATE INDEX account_sessions_expiry_idx ON account_sessions(expires_at);

CREATE TABLE account_tokens (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX account_tokens_user_idx ON account_tokens(user_id, purpose);
CREATE INDEX account_tokens_expiry_idx ON account_tokens(expires_at);

CREATE TABLE account_mail (
  token_id uuid PRIMARY KEY REFERENCES account_tokens(id) ON DELETE CASCADE,
  captured_at timestamptz
);
GRANT SELECT, INSERT, DELETE ON account_sessions TO eventseat_api;
GRANT SELECT, INSERT, UPDATE ON account_tokens TO eventseat_api;
GRANT INSERT ON account_mail TO eventseat_api;
GRANT SELECT (id, email, status) ON users TO eventseat_worker;
GRANT SELECT (id, user_id, purpose, expires_at, consumed_at) ON account_tokens TO eventseat_worker;
GRANT SELECT (token_id, captured_at) ON account_mail TO eventseat_worker;
GRANT UPDATE (captured_at) ON account_mail TO eventseat_worker;

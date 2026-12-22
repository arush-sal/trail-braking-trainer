-- Optional accounts schema (ADR 0024, docs/superpowers/specs/2026-12-22-user-accounts-design.md).
-- Times are Unix milliseconds. Secrets are stored only as SHA-256 (base64url).
-- After the first production deploy, migrations are expand-only: preview uploads share
-- production bindings, so old code must keep working on the new schema.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  google_sub TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);
CREATE INDEX users_last_active ON users(last_active_at);

CREATE TABLE passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user ON passkeys(user_id);

CREATE TABLE browsers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX browsers_user ON browsers(user_id);

CREATE TABLE web_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  browser_id TEXT NOT NULL REFERENCES browsers(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX web_sessions_user ON web_sessions(user_id);
CREATE INDEX web_sessions_browser ON web_sessions(browser_id);
CREATE INDEX web_sessions_expires ON web_sessions(expires_at);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  browser_id TEXT NOT NULL REFERENCES browsers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'denied')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX devices_user ON devices(user_id);
CREATE INDEX devices_browser ON devices(browser_id);

CREATE TABLE pairing_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  browser_id TEXT NOT NULL REFERENCES browsers(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  confirm TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'claimed', 'approved', 'denied')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX pairing_codes_user ON pairing_codes(user_id);
CREATE INDEX pairing_codes_browser ON pairing_codes(browser_id);
CREATE INDEX pairing_codes_device ON pairing_codes(device_id);
CREATE INDEX pairing_codes_expires ON pairing_codes(expires_at);

CREATE TABLE auth_challenges (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('oauth', 'webauthn-reg', 'webauthn-login', 'google-confirm')),
  value TEXT NOT NULL,
  extra TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  browser_id TEXT REFERENCES browsers(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auth_challenges_user ON auth_challenges(user_id);
CREATE INDEX auth_challenges_browser ON auth_challenges(browser_id);
CREATE INDEX auth_challenges_expires ON auth_challenges(expires_at);

CREATE TABLE email_links (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK (purpose IN ('signin', 'google-confirm')),
  challenge_id TEXT REFERENCES auth_challenges(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX email_links_email ON email_links(email);
CREATE INDEX email_links_challenge ON email_links(challenge_id);
CREATE INDEX email_links_expires ON email_links(expires_at);

CREATE TABLE email_sends (
  email_hash TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX email_sends_email ON email_sends(email_hash, sent_at);
CREATE INDEX email_sends_sent ON email_sends(sent_at);

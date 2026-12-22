-- Optional accounts schema (ADR 0024, docs/superpowers/specs/2026-12-22-user-accounts-design.md).
-- Times are Unix milliseconds. Secrets are stored only as SHA-256 (base64url).
-- After the first production deploy, migrations are expand-only: preview uploads share
-- production bindings, so old code must keep working on the new schema.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);
CREATE INDEX users_last_active ON users(last_active_at);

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

CREATE TABLE email_links (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX email_links_email ON email_links(email);
CREATE INDEX email_links_expires ON email_links(expires_at);

CREATE TABLE email_sends (
  email_hash TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX email_sends_email ON email_sends(email_hash, sent_at);
CREATE INDEX email_sends_sent ON email_sends(sent_at);

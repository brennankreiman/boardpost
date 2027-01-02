-- 0006_accounts.sql: organizer sign-in (Phase 3, slice 1). Additive only: new tables, one new
-- nullable events column, new indexes.
--
-- Secrets are never stored: magic-link and session tokens are kept as the SHA-256 (hex) of the
-- token, so a copy of the database can't sign anyone in. Emails are stored trimmed and
-- lowercased. Times are ISO 8601 UTC strings written by the Worker (its clock, not SQLite's),
-- so string order is time order. worker/auth/ is the rule; these CHECKs are a backstop.
-- None of these tables are in the nightly R2 backup (that exports published events only).

-- One row per person, created on their first verified sign-in (never on request).
CREATE TABLE users (
  id              TEXT PRIMARY KEY CHECK (id GLOB 'usr-*' AND length(id) = 36 AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  email           TEXT NOT NULL UNIQUE
                       CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254
                              AND instr(email, '@') > 1),
  created_at      TEXT NOT NULL,
  last_sign_in_at TEXT,
  disabled_at     TEXT                          -- set by an admin; a disabled user can't sign in
);

-- A signed-in browser. The cookie holds the token; only its hash is here.
CREATE TABLE sessions (
  id                  TEXT PRIMARY KEY CHECK (id GLOB 'ses-*' AND length(id) = 36 AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  user_id             TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash          TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  created_at          TEXT NOT NULL,
  last_seen_at        TEXT NOT NULL,
  expires_at          TEXT NOT NULL,            -- idle expiry, pushed forward at most daily
  absolute_expires_at TEXT NOT NULL,            -- never moves
  revoked_at          TEXT,
  ip_prefix           TEXT,                     -- /32 (IPv4) or /64 (IPv6), not the full address
  user_agent          TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 200)
);
CREATE INDEX sessions_user ON sessions (user_id, revoked_at);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- Emailed sign-in and invite links: 15 minutes, single use.
CREATE TABLE magic_link_tokens (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  email      TEXT NOT NULL CHECK (email = lower(trim(email))),
  purpose    TEXT NOT NULL CHECK (purpose IN ('sign_in', 'invite')),
  invite_id  TEXT,                              -- purpose 'invite' (slice 2)
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  ip_prefix  TEXT
);
CREATE INDEX magic_link_tokens_expiry ON magic_link_tokens (expires_at);

-- Counters for the hourly sign-in limits (the Workers rate-limit binding only counts per minute).
--   key: '<limit>:<subject>', e.g. 'link_email:a@example.com' or 'link_ip:203.0.113.7'
CREATE TABLE auth_attempts (
  key          TEXT NOT NULL,
  window_start TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (key, window_start)
) WITHOUT ROWID;
CREATE INDEX auth_attempts_window ON auth_attempts (window_start);

-- Every organizer works inside an organization. A solo organizer's org is created for them, with
-- its name hidden in the UI (solo = 1); a named org must have a public name.
CREATE TABLE organizations (
  id               TEXT PRIMARY KEY CHECK (id GLOB 'org-*' AND length(id) = 36 AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  name             TEXT CHECK (name IS NULL OR length(trim(name)) BETWEEN 1 AND 120),
  solo             INTEGER NOT NULL DEFAULT 0 CHECK (solo IN (0, 1)),
  website          TEXT CHECK (website IS NULL OR length(website) <= 500),
  contact_email    TEXT CHECK (contact_email IS NULL OR contact_email = lower(trim(contact_email))),
  sanctioning_body TEXT CHECK (sanctioning_body IS NULL OR length(sanctioning_body) <= 120),
  sanctioning_id   TEXT CHECK (sanctioning_id IS NULL OR length(sanctioning_id) <= 80),
  status           TEXT NOT NULL DEFAULT 'applied'
                        CHECK (status IN ('applied', 'approved', 'rejected', 'suspended')),
  status_reason    TEXT CHECK (status_reason IS NULL OR length(status_reason) <= 280),
  reviewed_by      TEXT,                        -- 'admin:<email>'
  reviewed_at      TEXT,
  revision         INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  CHECK (solo = 1 OR name IS NOT NULL)
);
CREATE INDEX organizations_status ON organizations (status, created_at);

CREATE TABLE organization_members (
  org_id      TEXT NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  invited_by  TEXT,                             -- a user id; NULL for the org's creator
  invited_at  TEXT NOT NULL,
  accepted_at TEXT,
  removed_at  TEXT,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX organization_members_user ON organization_members (user_id) WHERE removed_at IS NULL;

-- Organizer events: events.organizer_id (reserved in 0001) holds the org id. source keeps its
-- 0001 CHECK ('seed', 'submission'): widening it would mean a table rebuild. created_by_user is
-- the member who created the event.
ALTER TABLE events ADD COLUMN created_by_user TEXT;
CREATE INDEX events_organizer ON events (organizer_id, event_date) WHERE organizer_id IS NOT NULL;

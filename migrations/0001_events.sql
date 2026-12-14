-- 0001_events.sql: Phase 1 event store (P1-API-1).
--
-- Contract: docs/api/phase-1-contract.md and docs/api/openapi.yaml.
-- Conventions:
--   * Timestamps are UTC ISO 8601 strings with milliseconds ("2026-12-14T18:03:07.123Z").
--   * Dates are "YYYY-MM-DD". public/lib validates real calendar dates; the CHECKs here only
--     guard the shape.
--   * Duplicate keys (name_key, url_key) are computed by public/lib/duplicates.js and stored.
--     SQL never re-implements normalization. The partial unique indexes are the race backstop
--     for the exact-duplicate 409; the near-match hint is computed in JS, never enforced here.
--   * sport and category are validated by public/lib/categories.js (per-sport lists), not by
--     CHECK constraints, so adding a sport is a code change, not a table rebuild.

CREATE TABLE events (
  id                    TEXT    PRIMARY KEY,                    -- "evt-" + hex; imported ids kept as-is
  slug                  TEXT    UNIQUE,                         -- NULL until Phase 3 hosted pages
  board                 TEXT    NOT NULL DEFAULT 'events'
                                CHECK (board IN ('events', 'local')),  -- only 'events' is served (D-8)
  sport                 TEXT    NOT NULL DEFAULT 'cycling'
                                CHECK (length(sport) BETWEEN 1 AND 40 AND sport = lower(sport)),
  name                  TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  event_date            TEXT    NOT NULL
                                CHECK (event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  registration_deadline TEXT    NOT NULL
                                CHECK (registration_deadline GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  cost_text             TEXT    NOT NULL CHECK (length(cost_text) BETWEEN 1 AND 40),  -- free text; cents arrive with ticketing (Phase 5)
  category              TEXT    NOT NULL,
  location              TEXT    CHECK (location IS NULL OR length(location) <= 80),
  region                TEXT    CHECK (region IS NULL OR length(region) <= 80),     -- local board (on hold)
  city                  TEXT    CHECK (city IS NULL OR length(city) <= 80),         -- local board (on hold)
  registration_url      TEXT,
  more_info_url         TEXT,
  description           TEXT    CHECK (description IS NULL OR length(description) <= 600),
  source                TEXT    NOT NULL CHECK (source IN ('seed', 'submission')),
  status                TEXT    NOT NULL DEFAULT 'pending'
                                CHECK (status IN ('pending', 'published', 'rejected', 'cancelled')),
  organizer_id          TEXT,                                   -- Phase 3
  submitted_by          TEXT,                                   -- Phase 2 accounts; NULL for anonymous
  published_by          TEXT    CHECK (published_by IS NULL
                                       OR published_by = 'import'
                                       OR published_by LIKE 'bot:%'
                                       OR published_by LIKE 'admin:%'
                                       OR published_by LIKE 'user:%'),
  published_at          TEXT,
  revision              INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),  -- +1 on every field edit
  -- Moderation flag (D-3 items 6 and 18). Persists across edits once set.
  flagged_at            TEXT,
  flag_actor            TEXT,
  flag_decision         TEXT    CHECK (flag_decision IS NULL OR flag_decision IN ('human_review', 'would_auto_post')),
  flag_criteria_version TEXT,
  flag_payload_json     TEXT,
  -- Dual-write (D-10 item 3): the GitHub issue opened for this submission, until Phase 2.
  github_issue_number   INTEGER,
  -- Duplicate keys from public/lib/duplicates.js (NFKC, D-4).
  name_key              TEXT    NOT NULL,
  url_key               TEXT,
  created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),  -- = submitted_at
  updated_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((status = 'published') = (published_at IS NOT NULL) OR status = 'cancelled')
);

-- GET /api/events: board + status, ordered by date, then name, then id (D-5).
CREATE INDEX events_board_status_date ON events (board, status, event_date, name, id);

-- Exact duplicates among live rows (pending or published) on the same board and date: 409.
-- Rejected and cancelled rows do not block a resubmission.
CREATE UNIQUE INDEX events_live_name_key ON events (board, event_date, name_key)
  WHERE status IN ('pending', 'published');
CREATE UNIQUE INDEX events_live_url_key ON events (board, event_date, url_key)
  WHERE url_key IS NOT NULL AND status IN ('pending', 'published');

-- GET /api/moderation/pending: oldest first, split by flag state.
CREATE INDEX events_pending_queue ON events (status, board, flagged_at, created_at, id);

-- Every moderation API call, including refused and unauthenticated ones (D-3 items 9 and 13).
-- Phase 2 (P2-API-1) folds this into audit_log.
CREATE TABLE moderation_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id          TEXT,                       -- NULL for list calls and unknown ids; no FK on purpose
  actor             TEXT    NOT NULL,           -- 'bot:boardpost-review' | 'admin:owner' | 'unauthenticated'
  actor_version     TEXT,
  action            TEXT    NOT NULL
                            CHECK (action IN ('list_pending', 'publish', 'reject', 'flag', 'unpublish')),
  decision          TEXT,
  reason_codes_json TEXT,
  reasons_json      TEXT,
  criteria_version  TEXT,
  idempotency_key   TEXT,
  revision          INTEGER,                    -- expectedRevision as sent
  lib_sha           TEXT,
  result_status     INTEGER NOT NULL,           -- HTTP status returned
  error_code        TEXT,                       -- error.code on 4xx/5xx
  request_id        TEXT    NOT NULL,           -- cf-ray, or a generated id
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX moderation_log_event ON moderation_log (event_id, created_at);
-- Daily publish ceiling (D-3 item 14): count successful publishes per actor per UTC day.
CREATE INDEX moderation_log_actor_action ON moderation_log (actor, action, result_status, created_at);

-- Idempotency-Key replay store (D-3 items 7 and 13). Only 2xx/409/412/422 results are stored.
-- Rows older than 30 days are pruned by the nightly cron (P1-API-5).
CREATE TABLE idempotency_keys (
  actor           TEXT    NOT NULL,
  key             TEXT    NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  request_hash    TEXT    NOT NULL,             -- SHA-256 hex of method, path and canonical body
  response_status INTEGER NOT NULL CHECK (response_status BETWEEN 200 AND 299
                                          OR response_status IN (409, 412, 422)),
  response_body   TEXT    NOT NULL,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (actor, key)
);

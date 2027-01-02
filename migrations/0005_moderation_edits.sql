-- 0005_moderation_edits.sql: the audit log for the admin edit action (admin queue PR 2). Additive.
--
-- moderation_log's action CHECK predates edits, and migrations stay additive (no table rebuild),
-- so edit calls are logged here, one row per call, refused ones included, like moderation_log.
-- GET /api/admin/history reads both tables.
--   changes_json: for a successful edit, the fields it changed, by public name:
--                 {"eventDate": {"from": "2027-05-01", "to": "2027-05-02"}, ...}. NULL otherwise.
--   reason:       the optional note the admin gave (at most 280 characters, checked in the Worker).

CREATE TABLE moderation_edits (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id        TEXT,                       -- NULL for malformed ids; no FK on purpose
  actor           TEXT    NOT NULL,           -- 'admin:<email>'
  revision        INTEGER,                    -- expectedRevision as sent
  changes_json    TEXT,
  reason          TEXT    CHECK (reason IS NULL OR length(reason) <= 280),
  idempotency_key TEXT,
  result_status   INTEGER NOT NULL,           -- HTTP status returned
  error_code      TEXT,                       -- error.code on 4xx/5xx
  request_id      TEXT    NOT NULL,           -- cf-ray, or a generated id
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX moderation_edits_event ON moderation_edits (event_id, created_at);
-- GET /api/admin/history: newest first, in both logs.
CREATE INDEX moderation_edits_recent ON moderation_edits (created_at, id);
CREATE INDEX moderation_log_recent ON moderation_log (created_at, id);

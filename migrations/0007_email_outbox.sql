-- 0007_email_outbox.sql: captured emails (Phase 3, slice 1). Additive.
--
-- With EMAIL_MODE=capture (dev and staging; never production), worker/email/ writes each
-- message here instead of sending it, so QA can read sign-in links without a real inbox or
-- provider quota. Read through GET /api/admin/dev/outbox (Cloudflare Access), which answers 404
-- unless the env is in capture mode. Pruned nightly after 7 days.
--
-- In capture mode this table holds raw sign-in links (inside text_body/html_body), unlike
-- 0006's tables, which store only token hashes: reading them is its purpose. Each link still
-- runs out after 15 minutes and works once, and rows are pruned after 7 days. Production
-- (EMAIL_MODE=send) never writes here.

CREATE TABLE email_outbox (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  to_email   TEXT NOT NULL CHECK (to_email = lower(trim(to_email))),
  subject    TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  text_body  TEXT NOT NULL,
  html_body  TEXT,
  tag        TEXT NOT NULL,
  created_at TEXT NOT NULL                      -- the Worker's clock, ISO 8601 UTC
);
CREATE INDEX email_outbox_to ON email_outbox (to_email, id);
CREATE INDEX email_outbox_created ON email_outbox (created_at);

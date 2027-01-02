-- 0008_org_applications.sql: organizer applications and the org history (Phase 3, slice 2). Additive.
--
-- organizations and organization_members are 0006's. This adds what applying needs:
--   application_note  the apply form's "Anything else?" (at most 600 characters)
--   applied_at        when the org last applied; a re-application after a rejection reuses the
--                     row and moves this, so the admin queue sorts by it
--   org_log           the org's history: applications, and (slice 2, PR B) the admin's decisions.
--                     A re-application overwrites the org row, so the earlier application lives
--                     on only here (detail_json holds what was sent).
--
-- org_log.action has no CHECK on purpose: later slices add actions (invites, members), and
-- widening a CHECK would mean rebuilding the table. worker/orgs/ validates the action instead.

ALTER TABLE organizations ADD COLUMN application_note TEXT
  CHECK (application_note IS NULL OR length(application_note) <= 600);
ALTER TABLE organizations ADD COLUMN applied_at TEXT;
CREATE INDEX organizations_applied ON organizations (status, applied_at);

CREATE TABLE org_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      TEXT NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  actor       TEXT NOT NULL,                    -- 'user:<user id>' or 'admin:<email>'
  action      TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  detail_json TEXT CHECK (detail_json IS NULL OR json_valid(detail_json)),
  created_at  TEXT NOT NULL                     -- the Worker's clock, ISO 8601 UTC
);
CREATE INDEX org_log_org ON org_log (org_id, id);

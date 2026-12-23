-- 0003_moderation_log_details.sql: the moderation API (P1-API-6) logs two body fields that
-- 0001 has no column for. Additive only.
--   public_summary: the reject or unpublish summary (at most 280 characters, checked in the Worker).
--   evidence_json:  the caller's evidence (at most 5 pages of 64,000 characters, inside the
--                   256 KiB body cap), so the log keeps what each decision was based on.
ALTER TABLE moderation_log ADD COLUMN public_summary TEXT;
ALTER TABLE moderation_log ADD COLUMN evidence_json TEXT;

-- 0004_event_end_date.sql: multi-day events. Additive only.
--   end_date: the last day of the event, YYYY-MM-DD, inclusive. NULL means a one-day event.
-- public/lib/end-date.js is the rule (on or after event_date, at most 14 days in all, real
-- calendar dates) and gives the visitor copy. These CHECKs guard the shape, the order and the
-- 14-day limit (13 days after event_date at most), as 0001 does for the other dates: a
-- backstop, not the validator. julianday() IS NOT NULL refuses impossible dates such as
-- 2027-13-01 or 2027-03-99, which would otherwise pass (a NULL CHECK passes).
ALTER TABLE events ADD COLUMN end_date TEXT
  CHECK (end_date IS NULL
         OR (end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND end_date >= event_date
             AND julianday(end_date) IS NOT NULL
             AND julianday(end_date) - julianday(event_date) <= 13));

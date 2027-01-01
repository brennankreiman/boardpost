/**
 * Multi-day events: the optional end date, shared by the form, the Worker, the board and the
 * year-file tools so they all agree.
 *
 * An event runs from eventDate to endDate, both inclusive, as all-day dates (YYYY-MM-DD). No
 * endDate means a one-day event. endDate must be on or after eventDate, and an event lasts at
 * most MAX_EVENT_DAYS calendar days (eventDate 2027-03-01 allows endDate up to 2027-03-14).
 */

import { isISODate } from "./validate-event.js";

/** The longest event, in calendar days counting both the first and the last day. */
export const MAX_EVENT_DAYS = 14;

/**
 * The visitor copy for the end-date rules. validate-submission.js folds these into DATE_ISSUES,
 * and the form maps them to the end-date field by these exact strings.
 */
export const END_DATE_ISSUES = Object.freeze({
  endBeforeEvent: "The end date must be on or after the event date.",
  endTooLong: `An event can run for at most ${MAX_EVENT_DAYS} days.`,
});

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Calendar days from eventDate to endDate, both inclusive (same day = 1). Both must be real dates. */
export function eventLengthDays(eventDate, endDate) {
  return Math.round((utcDay(endDate) - utcDay(eventDate)) / DAY_MS) + 1;
}

/** The day `days` after (or before, if negative) a YYYY-MM-DD date. */
export function addDays(iso, days) {
  return new Date(utcDay(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

/** True when `endDate` is missing, null or blank: a one-day event. */
export function hasNoEndDate(endDate) {
  return endDate == null || (typeof endDate === "string" && endDate.trim() === "");
}

/**
 * Problems with an optional endDate on `body` (an event or a submission). Empty when it is absent
 * or fine. A malformed endDate is reported as a format problem; the order and span rules are only
 * checked against a real eventDate (a bad eventDate is reported by the caller).
 */
export function endDateIssues(body) {
  if (!body || typeof body !== "object" || hasNoEndDate(body.endDate)) return [];
  const endDate = typeof body.endDate === "string" ? body.endDate.trim() : null;
  if (endDate === null || !isISODate(endDate)) return ["endDate must be YYYY-MM-DD"];
  const eventDate = typeof body.eventDate === "string" ? body.eventDate.trim() : "";
  if (!isISODate(eventDate)) return [];
  if (endDate < eventDate) return [END_DATE_ISSUES.endBeforeEvent];
  if (eventLengthDays(eventDate, endDate) > MAX_EVENT_DAYS) return [END_DATE_ISSUES.endTooLong];
  return [];
}

/**
 * The last day an event runs: its endDate when that is a valid end for it, else its eventDate.
 * For the board and the Worker's "upcoming" rule (an event stays upcoming through its last day).
 */
export function lastEventDay(event) {
  const eventDate = event?.eventDate;
  if (!isISODate(eventDate) || hasNoEndDate(event.endDate) || endDateIssues(event).length) return eventDate;
  return event.endDate.trim();
}

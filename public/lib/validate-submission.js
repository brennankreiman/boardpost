import { isKnownSport, listCategories } from "./categories.js";
import { END_DATE_ISSUES, endDateIssues, hasNoEndDate } from "./end-date.js";
import { optionalDetailFields, optionalDetailIssues } from "./event-detail.js";
import { isISODate } from "./validate-event.js";

const LIMITS = {
  name: 120,
  cost: 40,
  location: 80,
};

function requiredText(value, key, max) {
  if (typeof value !== "string" || !value.trim()) return `${key} is required`;
  if (value.trim().length > max) return `${key} must be ${max} characters or fewer`;
  return null;
}

/** Boards a submission may target. `local` is on hold (D-8); the column exists for later. */
export const SUBMISSION_BOARDS = Object.freeze(["events"]);

/**
 * Problems with a visitor submission. An id is assigned later, so it is not required.
 * `sport` is optional (default cycling) and picks the category list. `board` is optional
 * (default events); any other board is refused.
 */
export function submissionIssues(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return ["Submission must be an object"];

  const issues = [];
  const sport = trimmedOr(body.sport, "cycling");
  const knownSport = typeof sport === "string" && isKnownSport(sport);
  if (!knownSport) issues.push("sport is not supported");
  if (!SUBMISSION_BOARDS.includes(trimmedOr(body.board, "events"))) issues.push("board must be events");

  for (const key of ["name", "cost"]) {
    const issue = requiredText(body[key], key, LIMITS[key]);
    if (issue) issues.push(issue);
  }

  if (typeof body.eventDate !== "string" || !isISODate(body.eventDate)) {
    issues.push("eventDate must be YYYY-MM-DD");
  }
  if (typeof body.registrationDeadline !== "string" || !isISODate(body.registrationDeadline)) {
    issues.push("registrationDeadline must be YYYY-MM-DD");
  }
  // Optional end date (multi-day events): on or after eventDate, at most 14 days in all. Part of
  // submissionIssues, not the new-only date rules, because it never changes with time: publish
  // and edit re-check it too.
  issues.push(...endDateIssues(body));

  if (typeof body.category !== "string" || !body.category.trim()) {
    issues.push("category is required");
  } else if (knownSport && !listCategories(sport).includes(body.category)) {
    issues.push(`category must be one of: ${listCategories(sport).join(", ")}`);
  }

  if (body.location != null && body.location !== "") {
    if (typeof body.location !== "string" || body.location.trim().length > LIMITS.location) {
      issues.push(`location must be ${LIMITS.location} characters or fewer`);
    }
  }

  if (body.registrationUrl != null && body.registrationUrl !== "") {
    if (typeof body.registrationUrl !== "string" || !/^https?:\/\//i.test(body.registrationUrl.trim())) {
      issues.push("registrationUrl must start with http:// or https://");
    }
  }

  issues.push(...optionalDetailIssues(body));
  return issues;
}

// The westernmost time zone is UTC-12, so the date there is the earliest "today" anywhere.
const EARLIEST_ZONE_OFFSET_MS = 12 * 60 * 60 * 1000;

/**
 * The earliest calendar date that is "today" somewhere on Earth (UTC-12), as YYYY-MM-DD. The
 * Worker checks new submissions against it, so a same-day event is never refused for any
 * visitor, whatever their time zone (Hawaii is UTC-10). The browser passes its own local today.
 */
export function earliestToday(now = new Date()) {
  return new Date(now.getTime() - EARLIEST_ZONE_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * The date-rule messages. They are visitor copy (the form shows the server's `message` as is)
 * and the form maps them to fields by these exact values, so import them rather than repeating
 * the text.
 */
export const DATE_ISSUES = Object.freeze({
  eventDatePast: "The event date can't be in the past.",
  deadlineAfterEvent: "Register by must be on or before the event date.",
  // From submissionIssues (public/lib/end-date.js), so they apply at publish and edit as well.
  ...END_DATE_ISSUES,
});

/**
 * Date rules for NEW submissions only: the event must not be over, and registration must close
 * on or before the event. Not part of submissionIssues on purpose: publish re-runs that
 * (worker/moderation), and a pending event whose date has since passed, or an imported or
 * existing row, must stay publishable. Dates that are missing or malformed are left to
 * submissionIssues, so each problem is reported once.
 *
 * @param {object} body the submission
 * @param {{ today: string }} options today as YYYY-MM-DD: earliestToday() in the Worker, the
 *   visitor's local date in the form
 */
export function submissionDateIssues(body, { today }) {
  const eventDate = typeof body?.eventDate === "string" ? body.eventDate.trim() : "";
  const deadline = typeof body?.registrationDeadline === "string" ? body.registrationDeadline.trim() : "";
  const issues = [];
  if (isISODate(eventDate) && eventDate < today) {
    issues.push(DATE_ISSUES.eventDatePast);
  }
  if (isISODate(eventDate) && isISODate(deadline) && deadline > eventDate) {
    issues.push(DATE_ISSUES.deadlineAfterEvent);
  }
  return issues;
}

/** Trimmed event fields from a valid submission, omitting empty optional values (endDate is null when absent). */
export function submissionRecord(body) {
  const record = {
    name: body.name.trim(),
    eventDate: body.eventDate.trim(),
    endDate: hasNoEndDate(body.endDate) ? null : body.endDate.trim(),
    registrationDeadline: body.registrationDeadline.trim(),
    cost: body.cost.trim(),
    category: body.category.trim(),
  };
  const location = typeof body.location === "string" ? body.location.trim() : "";
  const registrationUrl = typeof body.registrationUrl === "string" ? body.registrationUrl.trim() : "";
  if (location) record.location = location;
  if (registrationUrl) record.registrationUrl = registrationUrl;
  Object.assign(record, optionalDetailFields(body));
  return record;
}

/** Where a valid submission goes: `{ sport, board }`, trimmed, with the defaults applied. */
export function submissionTarget(body) {
  return { sport: trimmedOr(body?.sport, "cycling"), board: trimmedOr(body?.board, "events") };
}

/** A trimmed string, or the fallback when the value is missing or blank. Other types pass through. */
function trimmedOr(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== "string") return value;
  return value.trim() || fallback;
}

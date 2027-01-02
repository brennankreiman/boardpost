/**
 * Submit form: field errors for the date rules (A1). The rules themselves are
 * submissionDateIssues in public/lib/validate-submission.js, shared with the Worker; this maps
 * its issue strings (DATE_ISSUES, also sent in a 400's detail.issues) to their fields.
 *
 * Pure: no DOM, so it is unit-tested with node:test.
 */

import { DATE_ISSUES } from "./lib/validate-submission.js";

// The issue strings ARE the visitor copy (the server sends them as error.message too), so the
// field text and the mapping both come from DATE_ISSUES and can't drift from the validator.
export const DATE_FIELD_COPY = Object.freeze({
  eventDate: DATE_ISSUES.eventDatePast,
  registrationDeadline: DATE_ISSUES.deadlineAfterEvent,
});

// Issue strings from submissionDateIssues and the end-date rules, mapped to their field. The
// field shows the issue string itself (End date has two: before the event, and too long).
const ISSUE_FIELDS = Object.freeze({
  [DATE_ISSUES.eventDatePast]: "eventDate",
  [DATE_ISSUES.deadlineAfterEvent]: "registrationDeadline",
  [DATE_ISSUES.endBeforeEvent]: "endDate",
  [DATE_ISSUES.endTooLong]: "endDate",
});

const FIELD_ORDER = ["eventDate", "endDate", "registrationDeadline"];

/**
 * Field errors for the date issues in `issues`, in field order. Other issues are ignored, so the
 * caller can fall back to the general form note for them.
 * @param {unknown} issues
 * @returns {{ eventDate?: string, endDate?: string, registrationDeadline?: string }}
 */
export function dateFieldErrors(issues) {
  const errors = {};
  for (const issue of Array.isArray(issues) ? issues : []) {
    const field = ISSUE_FIELDS[issue];
    if (field && !errors[field]) errors[field] = issue;
  }
  const ordered = {};
  for (const field of FIELD_ORDER) {
    if (errors[field]) ordered[field] = errors[field];
  }
  return ordered;
}

/** The issues list from a 400 body: `{ error: { detail: { issues: [...] } } }`. */
export function responseIssues(payload) {
  const issues = payload?.error?.detail?.issues;
  return Array.isArray(issues) ? issues.filter((issue) => typeof issue === "string") : [];
}

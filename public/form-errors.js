/**
 * Submit form: field errors for the date rules (A1). The rules themselves are
 * submissionDateIssues in public/lib/validate-submission.js, shared with the Worker; this maps
 * its issue strings (and the same strings in a 400's detail.issues) to visitor copy.
 *
 * Pure: no DOM, so it is unit-tested with node:test.
 */

export const DATE_FIELD_COPY = Object.freeze({
  eventDate: "The event date can't be in the past.",
  registrationDeadline: "Register by must be on or before the event date.",
});

// Issue strings from submissionDateIssues, mapped to the field they belong to.
const ISSUE_FIELDS = Object.freeze({
  "eventDate must be today or later": "eventDate",
  "registrationDeadline must be on or before eventDate": "registrationDeadline",
});

/**
 * Field errors for the date issues in `issues`, in field order. Other issues are ignored, so the
 * caller can fall back to the general form note for them.
 * @param {unknown} issues
 * @returns {{ eventDate?: string, registrationDeadline?: string }}
 */
export function dateFieldErrors(issues) {
  const errors = {};
  for (const issue of Array.isArray(issues) ? issues : []) {
    const field = ISSUE_FIELDS[issue];
    if (field) errors[field] = DATE_FIELD_COPY[field];
  }
  const ordered = {};
  for (const field of ["eventDate", "registrationDeadline"]) {
    if (errors[field]) ordered[field] = errors[field];
  }
  return ordered;
}

/** The issues list from a 400 body: `{ error: { detail: { issues: [...] } } }`. */
export function responseIssues(payload) {
  const issues = payload?.error?.detail?.issues;
  return Array.isArray(issues) ? issues.filter((issue) => typeof issue === "string") : [];
}

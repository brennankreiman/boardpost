/**
 * Where the submit form posts, and how to read its error body (QA-P0-03).
 *
 * The board posts to the relative `api/submissions`, which the Worker routes to the submission
 * handler on the same origin. GitHub Pages is retired, so there is no other host to post from.
 *
 * Pure: no DOM access, so it can be unit-tested with node:test.
 */

export const SUBMISSION_URL = "api/submissions";

/**
 * The visitor-safe message from an error body, or "" when there isn't one.
 * Reads `{ "error": { "code", "message" } }`, and the older `{ "error": "..." }` string.
 */
export function submissionErrorMessage(payload) {
  const error = payload?.error;
  if (typeof error === "string") return error.trim();
  if (error && typeof error.message === "string") return error.message.trim();
  return "";
}

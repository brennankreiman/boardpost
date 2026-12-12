/**
 * Where the submit form posts, and how to read its error body (QA-P0-03).
 *
 * The board posts to the relative `api/submissions`, which the staging and production Workers
 * route to the submission handler on the same origin.
 *
 * Until cutover, GitHub Pages still serves this same `public/` folder. Pages is static, so a
 * relative POST there fails. On `*.github.io` the form keeps posting to the legacy
 * `boardpost-submissions` Worker, whose ALLOWED_ORIGINS already lists that origin. Remove the
 * fallback once Pages serves only the redirect stub.
 *
 * Pure: no DOM access, so it can be unit-tested with node:test.
 */

export const RELATIVE_SUBMISSION_URL = "api/submissions";
export const LEGACY_SUBMISSION_URL = "https://boardpost-submissions.brennankreiman.workers.dev";

/** @param {string} hostname e.g. `location.hostname` */
export function submissionUrl(hostname) {
  return /\.github\.io$/i.test(String(hostname ?? "")) ? LEGACY_SUBMISSION_URL : RELATIVE_SUBMISSION_URL;
}

/**
 * The visitor-safe message from an error body, or "" when there isn't one.
 * Reads today's `{ "error": "..." }` and the Phase 1 `{ "error": { "code", "message" } }`.
 */
export function submissionErrorMessage(payload) {
  const error = payload?.error;
  if (typeof error === "string") return error.trim();
  if (error && typeof error.message === "string") return error.message.trim();
  return "";
}

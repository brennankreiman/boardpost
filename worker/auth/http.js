/**
 * Response and body helpers shared by the cookie-session routes: sign-in (routes.js) and the
 * organizer's own org (worker/orgs/routes.js).
 */

import { readLimitedBody } from "../body.js";

export function jsonError(status, code, message, headers = {}, detail = null) {
  const error = { code, message };
  if (detail) error.detail = detail;
  return Response.json({ error }, { status, headers });
}

export function tooMany(retryAfterSeconds) {
  return jsonError(429, "rate_limited", "Too many tries. Wait a little and try again.", { "Retry-After": String(retryAfterSeconds) });
}

export function methodNotAllowed(allow) {
  return jsonError(405, "method_not_allowed", `Use ${allow.split(", ")[0]}.`, { Allow: allow });
}

/** A JSON object body of at most maxBytes: { value } or { error: Response }. */
export async function readJson(request, maxBytes) {
  let text;
  try {
    text = await readLimitedBody(request, maxBytes);
  } catch (err) {
    if (err?.code === "too_large") return { error: jsonError(413, "too_large", "The request is too large.") };
    throw err;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: jsonError(400, "invalid_body", "The body must be JSON.") };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: jsonError(400, "invalid_body", "The body must be a JSON object.") };
  return { value };
}

// Per-minute burst limit on the IP prefix (the Workers rate-limit binding). Without the binding
// (tests, local dev without it) only the D1 limits apply.
export async function burstLimited(env, ipPrefix) {
  const limiter = env?.AUTH_RATE_LIMITER;
  if (!limiter?.limit) return null;
  const { success } = await limiter.limit({ key: ipPrefix ?? "unknown" });
  return success ? null : tooMany(60);
}

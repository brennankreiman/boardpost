/**
 * Organizer sign-in routes (Phase 3, slice 1, PR 3). The confirm page the emailed link opens
 * (GET /auth/verify) is a static page, added with the UI; it reads the token from the URL and
 * POSTs it here, so a mail scanner that fetches the link uses nothing up.
 *
 *   GET  /api/auth/config   { turnstileSiteKey } for the sign-in page
 *   POST /api/auth/start    { email, turnstileToken } → 202; emails a sign-in link
 *   POST /api/auth/verify   { token } → 200 and the session cookie
 *   POST /api/auth/logout   → 204; ends this browser's session
 *   POST /api/auth/logout-all → 204; ends every session of the signed-in user, on every device
 *   GET  /api/me            { user } when signed in, or 200 { user: null } when signed out
 *
 * Every response is private (no-store, noindex) and carries no CORS headers. Every POST must be same-origin
 * (worker/admin/same-origin.js) and declare a JSON body (415 otherwise): with SameSite=Lax on the
 * cookie, that closes CSRF without a token. These routes read only the session cookie; the admin
 * API reads only Cloudflare Access, and neither opens the other.
 *
 * /api/auth/start answers 202 "check your email" whether or not the address has an account, and
 * also when an hourly limit stops the email, so it never tells anyone which addresses exist.
 */

import { isJsonRequest, isSameOriginRequest } from "../admin/same-origin.js";
import { readLimitedBody } from "../body.js";
import { EmailError, sendEmail } from "../email/index.js";
import { signInEmail } from "../email/templates.js";
import { attemptCount, countAttempt } from "./attempts.js";
import { turnstileConfig } from "./config.js";
import { clearSessionCookie, readSessionCookie, sessionCookie } from "./cookies.js";
import { normalizeEmail, requestIpPrefix } from "./identity.js";
import { createMagicLink } from "./magic-link.js";
import { readSession, revokeSession, revokeUserSessions } from "./sessions.js";
import { verifyTurnstile } from "./turnstile.js";
import { completeSignIn } from "./users.js";

export const AUTH_API_PREFIX = "/api/auth/";
export const MAX_AUTH_BODY_BYTES = 4 * 1024;
export const VERIFY_PATH = "/auth/verify";
export const TURNSTILE_ACTION = "sign_in";

const CHECK_EMAIL = "If that address can sign in, we've emailed it a link. It works once, for 15 minutes.";
const UNAVAILABLE = "Sign-in isn't available right now. Try again later.";
const BAD_LINK = "This link has expired or was already used. Request a new one.";

/** True for the paths these routes answer. */
export function isAuthApiPath(pathname) {
  return pathname === "/api/me" || pathname.startsWith(AUTH_API_PREFIX);
}

/**
 * @param {Request} request
 * @param {object} env DB, DEPLOY_ENV, EMAIL_*, TURNSTILE_*, AUTH_RATE_LIMITER
 * @param {{ now?: () => Date, fetch?: typeof fetch }} [options] fetch is used for siteverify and the email provider
 */
export async function handleAuth(request, env, { now = () => new Date(), fetch = globalThis.fetch } = {}) {
  const { pathname } = new URL(request.url);
  const context = { env, now: now(), fetch, ipPrefix: requestIpPrefix(request) };
  let response;
  try {
    response = await route(request, pathname, context);
  } catch (err) {
    console.error(JSON.stringify({ message: "auth route failed", path: pathname, error: err?.name ?? "Error" }));
    response = jsonError(500, "internal_error", "Something went wrong. Try again.");
  }
  return privateResponse(response);
}

async function route(request, pathname, context) {
  const read = request.method === "GET" || request.method === "HEAD";
  if (pathname === "/api/auth/config") {
    if (!read) return methodNotAllowed("GET, HEAD");
    return config(context);
  }
  if (pathname === "/api/me") {
    if (!read) return methodNotAllowed("GET, HEAD");
    return me(request, context);
  }
  const post = {
    "/api/auth/start": start,
    "/api/auth/verify": verify,
    "/api/auth/logout": logout,
    "/api/auth/logout-all": logoutAll,
  }[pathname];
  if (!post) return jsonError(404, "not_found", "Not found.");
  if (request.method !== "POST") return methodNotAllowed("POST");
  if (!isSameOriginRequest(request)) return jsonError(403, "cross_origin", "This request must come from boardpost itself.");
  if (!isJsonRequest(request)) return jsonError(415, "unsupported_media_type", "Send the body as application/json.");
  if (!context.env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return jsonError(503, "sign_in_unavailable", UNAVAILABLE);
  }
  return post(request, context);
}

function config({ env }) {
  const turnstile = turnstileConfig(env);
  if (!turnstile.ok) {
    console.error(JSON.stringify({ message: "turnstile", outcome: "turnstile_unconfigured", detail: turnstile.reason }));
    return jsonError(503, "sign_in_unavailable", UNAVAILABLE);
  }
  return Response.json({ turnstileSiteKey: turnstile.siteKey });
}

async function start(request, context) {
  const { env, now, fetch, ipPrefix } = context;
  const body = await readJson(request);
  if (body.error) return body.error;
  const email = normalizeEmail(body.value.email);
  if (!email) return jsonError(400, "invalid_email", "Enter a valid email address.");

  const burst = await burstLimited(env, ipPrefix);
  if (burst) return burst;

  const human = await verifyTurnstile(env, body.value.turnstileToken, {
    action: TURNSTILE_ACTION,
    hostname: new URL(request.url).hostname,
    remoteIp: request.headers.get("CF-Connecting-IP"),
    fetch,
  });
  if (!human.ok) {
    if (human.code === "turnstile_missing" || human.code === "turnstile_failed") {
      return jsonError(400, "turnstile_failed", "Please complete the check and try again.");
    }
    return jsonError(503, "sign_in_unavailable", UNAVAILABLE);
  }

  // Both hourly limits count every accepted request. Past either, the answer is the same 202
  // and no email goes out: no inbox flooding, no probing, no burning the provider's daily cap.
  const byIp = await countAttempt(env.DB, "link_ip", ipPrefix, { now });
  const byEmail = await countAttempt(env.DB, "link_email", email, { now });
  if (!byIp.allowed || !byEmail.allowed) {
    console.log(JSON.stringify({ message: "sign-in link limited", limit: byIp.allowed ? "link_email" : "link_ip" }));
    return checkEmail();
  }

  const { token } = await createMagicLink(env.DB, { email, ipPrefix, now });
  const link = `${new URL(request.url).origin}${VERIFY_PATH}#t=${token}`;
  try {
    await sendEmail(env, { to: email, ...signInEmail({ link }) }, { fetch, now });
  } catch (err) {
    if (!(err instanceof EmailError)) throw err;
    // sendEmail already logged why (without the address or link).
    if (err.code === "email_unavailable") {
      return jsonError(503, "email_unavailable", "We can't send sign-in emails right now. Try again later.", { "Retry-After": "300" });
    }
    return jsonError(503, "sign_in_unavailable", UNAVAILABLE);
  }
  return checkEmail();
}

async function verify(request, context) {
  const { env, now, ipPrefix } = context;
  const failed = await attemptCount(env.DB, "verify_fail_ip", ipPrefix, { now });
  if (failed.over) return tooMany(failed.retryAfterSeconds);
  const burst = await burstLimited(env, ipPrefix);
  if (burst) return burst;

  const body = await readJson(request);
  if (body.error) return body.error;
  const result = await completeSignIn(env.DB, body.value.token, {
    ipPrefix,
    userAgent: request.headers.get("User-Agent"),
    now,
  });
  if (result.error === "invalid_link") {
    await countAttempt(env.DB, "verify_fail_ip", ipPrefix, { now });
    return jsonError(400, "invalid_link", BAD_LINK);
  }
  if (result.error === "disabled") return jsonError(403, "account_disabled", "This account can't sign in. Contact hello@boardpost.app.");

  // A browser that was signed in as someone (or something) else: that session ends here.
  const previous = readSessionCookie(request);
  if (previous) await revokeSession(env.DB, previous, { now });

  const response = Response.json({
    user: { id: result.user.id, email: result.user.email },
    session: { expiresAt: result.session.expiresAt },
  });
  response.headers.append("Set-Cookie", sessionCookie(result.token, result.session.expiresAt, { now }));
  return response;
}

async function logout(request, { env, now }) {
  const token = readSessionCookie(request);
  if (token) await revokeSession(env.DB, token, { now });
  const response = new Response(null, { status: 204 });
  response.headers.append("Set-Cookie", clearSessionCookie());
  return response;
}

// Sign out everywhere. Only a live session names the user: an expired, revoked or unknown cookie
// ends nothing (the other sessions stay), and the answer is the same 204 either way.
async function logoutAll(request, { env, now }) {
  const token = readSessionCookie(request);
  const current = token ? await readSession(env.DB, token, { now }) : null;
  if (current) await revokeUserSessions(env.DB, current.user.id, { now });
  const response = new Response(null, { status: 204 });
  response.headers.append("Set-Cookie", clearSessionCookie());
  return response;
}

// Signed out is an ordinary answer here, not an error: every page asks on load, and a 401 would
// log a console error on each signed-out visit. A dead cookie is still cleared. Without D1 the
// answer is 503 and the cookie is left alone, so an outage never signs anyone out.
async function me(request, { env, now }) {
  if (!env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return jsonError(503, "sign_in_unavailable", UNAVAILABLE);
  }
  const token = readSessionCookie(request);
  const hadCookie = (request.headers.get("Cookie") ?? "").includes("__Host-bp_session=");
  const current = token ? await readSession(env.DB, token, { now }) : null;
  if (!current) {
    const response = Response.json({ user: null });
    if (hadCookie) response.headers.append("Set-Cookie", clearSessionCookie());
    return response;
  }
  const response = Response.json({ user: current.user, session: { expiresAt: current.session.expiresAt } });
  if (current.refreshed) response.headers.append("Set-Cookie", sessionCookie(token, current.session.expiresAt, { now }));
  return response;
}

// Per-minute burst limit on the IP prefix (the Workers rate-limit binding). Without the binding
// (tests, local dev without it) only the hourly D1 limits apply.
async function burstLimited(env, ipPrefix) {
  const limiter = env?.AUTH_RATE_LIMITER;
  if (!limiter?.limit) return null;
  const { success } = await limiter.limit({ key: ipPrefix ?? "unknown" });
  return success ? null : tooMany(60);
}

async function readJson(request) {
  let text;
  try {
    text = await readLimitedBody(request, MAX_AUTH_BODY_BYTES);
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

function checkEmail() {
  return Response.json({ status: "sent", message: CHECK_EMAIL }, { status: 202 });
}

function tooMany(retryAfterSeconds) {
  return jsonError(429, "rate_limited", "Too many tries. Wait a little and try again.", { "Retry-After": String(retryAfterSeconds) });
}

function methodNotAllowed(allow) {
  return jsonError(405, "method_not_allowed", `Use ${allow.split(", ")[0]}.`, { Allow: allow });
}

function jsonError(status, code, message, headers = {}) {
  return Response.json({ error: { code, message } }, { status, headers });
}

/** No caching, no indexing: these answers are per person. (No route here sets CORS headers.) */
function privateResponse(response) {
  const out = new Response(response.body, response);
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Robots-Tag", "noindex");
  return out;
}

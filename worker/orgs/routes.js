/**
 * The signed-in organizer's own org (Phase 3, slice 2). Served through the sign-in handler
 * (worker/auth/routes.js), which applies the same gate: private answers, and POSTs only as
 * same-origin JSON.
 *
 *   GET  /api/org        { org } for the signed-in user; org is null before applying
 *   POST /api/org/apply  the apply form → 201 { org }; after a rejection, 200 { org } (re-applied)
 *
 * Both need a live session (401 otherwise). Applying also needs Turnstile (action "apply") and
 * stays under AUTH_LIMITS.apply_user (5 a day per user).
 */

import { countAttempt } from "../auth/attempts.js";
import { readSessionCookie, sessionCookie } from "../auth/cookies.js";
import { burstLimited, jsonError, readJson, tooMany } from "../auth/http.js";
import { readSession } from "../auth/sessions.js";
import { verifyTurnstile } from "../auth/turnstile.js";
import { readApplication } from "./application.js";
import { applyForOrg, findUserOrg, orgView } from "./store.js";

export const ORG_API_PATH = "/api/org";
export const APPLY_PATH = "/api/org/apply";
export const APPLY_TURNSTILE_ACTION = "apply";
// Longer than sign-in's 4 KiB: the note alone may be 600 characters of up to 4 bytes each.
export const MAX_APPLY_BODY_BYTES = 8 * 1024;

const UNAVAILABLE = "Applications aren't available right now. Try again later.";

/** True for /api/org and everything under it. */
export function isOrgApiPath(pathname) {
  return pathname === ORG_API_PATH || pathname.startsWith(`${ORG_API_PATH}/`);
}

export async function orgRead(request, { env, now }) {
  if (!env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return orgUnavailable();
  }
  const signedIn = await currentSession(request, env, now);
  if (!signedIn) return signInFirst();
  const row = await findUserOrg(env.DB, signedIn.user.id);
  return refreshed(Response.json({ org: orgView(row) }), signedIn, now);
}

export async function orgApply(request, context) {
  const { env, now, fetch, ipPrefix } = context;
  const signedIn = await currentSession(request, env, now);
  if (!signedIn) return signInFirst();

  const burst = await burstLimited(env, ipPrefix);
  if (burst) return burst;

  const body = await readJson(request, MAX_APPLY_BODY_BYTES);
  if (body.error) return body.error;
  // The form is checked before Turnstile: a token works once, so a form with mistakes shouldn't
  // spend it.
  const application = readApplication(body.value);
  if (application.fields) {
    const [first] = Object.values(application.fields);
    return jsonError(400, "invalid_application", first, {}, { fields: application.fields });
  }

  const human = await verifyTurnstile(env, body.value.turnstileToken, {
    action: APPLY_TURNSTILE_ACTION,
    hostname: new URL(request.url).hostname,
    remoteIp: request.headers.get("CF-Connecting-IP"),
    fetch,
  });
  if (!human.ok) {
    if (human.code === "turnstile_missing" || human.code === "turnstile_failed") {
      return jsonError(400, "turnstile_failed", "Please complete the check and try again.");
    }
    return orgUnavailable();
  }

  const limit = await countAttempt(env.DB, "apply_user", signedIn.user.id, { now });
  if (!limit.allowed) return tooMany(limit.retryAfterSeconds);

  const result = await applyForOrg(env.DB, signedIn.user.id, application.value, { now });
  if (result.error === "already_member") {
    return jsonError(409, "already_member", "You already have an organizer application or account.", {}, { org: orgView(result.org) });
  }
  if (result.error === "not_owner") return jsonError(403, "not_owner", "Only the organization's owner can apply again.");
  if (result.error === "conflict") return jsonError(409, "conflict", "Your application changed meanwhile. Reload and try again.");

  console.log(JSON.stringify({ message: "org application", outcome: result.outcome, org: result.org.id }));
  const status = result.outcome === "applied" ? 201 : 200;
  return refreshed(Response.json({ org: orgView(result.org) }, { status }), signedIn, now);
}

async function currentSession(request, env, now) {
  const token = readSessionCookie(request);
  const current = token ? await readSession(env.DB, token, { now }) : null;
  return current ? { ...current, token } : null;
}

/** Re-sends the cookie when reading the session pushed its expiry forward (as GET /api/me does). */
function refreshed(response, signedIn, now) {
  if (signedIn.refreshed) response.headers.append("Set-Cookie", sessionCookie(signedIn.token, signedIn.session.expiresAt, { now }));
  return response;
}

function signInFirst() {
  return jsonError(401, "unauthorized", "Sign in first.");
}

export function orgUnavailable() {
  return jsonError(503, "apply_unavailable", UNAVAILABLE);
}

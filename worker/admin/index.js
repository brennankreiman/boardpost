/**
 * The admin area, signed in with Cloudflare Access (worker/admin/access.js).
 *
 *   /admin, /admin/*, /admin.*         the admin page (static files from public/, behind the check)
 *   GET  /api/admin/whoami             {email, rejectReasonCodes} for whoever is signed in
 *   GET  /api/admin/history            recent moderation actions (worker/admin/history.js)
 *   GET  /api/admin/dev/outbox         captured emails, EMAIL_MODE=capture only (worker/email/outbox.js)
 *   GET  /api/admin/events             events by date, any status, for the Published tab
 *   GET  /api/admin/events/:id         one event (worker/admin/events.js)
 *   POST /api/admin/events/:id/edit    edit an event's fields (worker/admin/edit.js)
 *   GET  /api/admin/pending            the moderation queue         } the moderation API's calls
 *   POST /api/admin/events/:id/publish | reject | unpublish          } for actor admin:<email>
 *
 * Every admin response fails closed and is private: a request that doesn't verify gets 401/403
 * JSON on /api/admin/* and a plain 403 page on /admin*, and 503 when the Access certs can't be
 * fetched. Admin responses, every status included, are Cache-Control: no-store,
 * X-Robots-Tag: noindex, carry no CORS headers, and never go through worker/edge-cache.js.
 * After sign-in, a state-changing method must also pass the same-origin check
 * (worker/admin/same-origin.js) and declare a JSON body (Content-Type: application/json, else
 * 415), so a cross-site form can't post here. The actor is logged as admin:<email>; the token
 * never is.
 *
 * The Bearer-token moderation API (/api/moderation/*) is separate and unchanged.
 */

import { AccessError, verifyAccess } from "./access.js";
import { handleEdit } from "./edit.js";
import { handleOutbox } from "../email/outbox.js";
import { handleEventGet, handleEventList } from "./events.js";
import { handleHistory } from "./history.js";
import { CURRENT_REJECT_REASON_CODES } from "../moderation/checks.js";
import { handleAdminModeration } from "../moderation/index.js";
import { isJsonRequest, isSameOriginRequest } from "./same-origin.js";

export const ADMIN_API_PREFIX = "/api/admin/";

/** True for the admin page paths: /admin, /admin/..., /admin.html and the like. */
export function isAdminPagePath(pathname) {
  return pathname === "/admin" || pathname.startsWith("/admin/") || pathname.startsWith("/admin.");
}

/** True for the admin API: /api/admin and /api/admin/... */
export function isAdminApiPath(pathname) {
  return pathname === "/api/admin" || pathname.startsWith(ADMIN_API_PREFIX);
}

/**
 * @param {Request} request
 * @param {object} env ACCESS_TEAM_DOMAIN, ACCESS_AUD, optional ADMIN_EMAILS, ASSETS
 * @param {{ now?: () => number, fetch?: typeof fetch }} [options] passed to verifyAccess; `now`
 *   (ms) is also the clock for edits
 */
export async function handleAdmin(request, env, options = {}) {
  const { pathname } = new URL(request.url);
  const api = isAdminApiPath(pathname);

  let identity;
  try {
    identity = await verifyAccess(request, env, options);
  } catch (err) {
    const code = err instanceof AccessError ? err.code : "invalid_token";
    // AccessError messages are fixed strings (never the token); anything else is logged by name only.
    logAdmin({ actor: "unauthenticated", request, pathname, outcome: code, detail: err instanceof AccessError ? err.message : err?.name });
    return api ? apiDenied(code) : pageDenied(request, code);
  }

  if (!isSameOriginRequest(request)) {
    logAdmin({ actor: identity.actor, request, pathname, outcome: "cross_origin" });
    return api
      ? privateResponse(jsonError(403, "cross_origin", "This request must come from the admin page."))
      : pageDenied(request);
  }

  logAdmin({ actor: identity.actor, request, pathname, outcome: "ok" });

  if (api) return privateResponse(await routeApi(request, env, pathname, identity, options));

  // The page itself: public/admin* through the assets binding (the 404 page until it exists).
  return privateResponse(await env.ASSETS.fetch(request));
}

const EVENT_PATH = /^\/api\/admin\/events\/([^/]+)$/;
const EDIT_PATH = /^\/api\/admin\/events\/([^/]+)\/edit$/;
// Flag is the review bot's structured check record, not a human action, so it isn't offered here
// (the admin token's scopes don't include it either).
const MODERATE_PATH = /^\/api\/admin\/events\/([^/]+)\/(publish|reject|unpublish)$/;

async function routeApi(request, env, pathname, identity, options) {
  const read = request.method === "GET" || request.method === "HEAD";
  if (pathname === "/api/admin/whoami") {
    if (!read) return methodNotAllowed("GET, HEAD");
    return Response.json({ email: identity.email, rejectReasonCodes: CURRENT_REJECT_REASON_CODES });
  }
  if (pathname === "/api/admin/dev/outbox") {
    if (!read) return methodNotAllowed("GET, HEAD");
    return handleOutbox(request, env);
  }
  if (pathname === "/api/admin/history") {
    if (!read) return methodNotAllowed("GET, HEAD");
    return handleHistory(request, env);
  }
  if (pathname === "/api/admin/events") {
    if (!read) return methodNotAllowed("GET, HEAD");
    return handleEventList(request, env);
  }
  const event = EVENT_PATH.exec(pathname);
  if (event) {
    if (!read) return methodNotAllowed("GET, HEAD");
    return handleEventGet(request, env, safeDecode(event[1]));
  }
  const now = options.now ? () => new Date(options.now()) : () => new Date();
  if (pathname === "/api/admin/pending") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return handleAdminModeration(request, env, { actor: identity.actor, route: { action: "list_pending", id: null }, path: pathname, now });
  }
  const moderate = MODERATE_PATH.exec(pathname);
  if (moderate) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    if (!isJsonRequest(request)) return jsonError(415, "unsupported_media_type", "Send the body as application/json.");
    const route = { action: moderate[2], id: safeDecode(moderate[1]) };
    return handleAdminModeration(request, env, { actor: identity.actor, route, path: pathname, now });
  }
  const edit = EDIT_PATH.exec(pathname);
  if (edit) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    if (!isJsonRequest(request)) return jsonError(415, "unsupported_media_type", "Send the body as application/json.");
    return handleEdit(request, env, { actor: identity.actor, id: safeDecode(edit[1]), path: pathname, now });
  }
  return jsonError(404, "not_found", "Not found.");
}

function methodNotAllowed(allow) {
  const res = jsonError(405, "method_not_allowed", `Use ${allow.split(", ")[0]}.`);
  res.headers.set("Allow", allow);
  return res;
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function apiDenied(code) {
  if (code === "forbidden") return privateResponse(jsonError(403, "forbidden", "This account can't use the admin area."));
  if (code === "unconfigured") return privateResponse(jsonError(403, "admin_unconfigured", "The admin sign-in isn't set up."));
  if (code === "unavailable") {
    return privateResponse(jsonError(503, "admin_unavailable", "The admin sign-in can't be checked right now. Try again in a moment."), {
      "Retry-After": "30",
    });
  }
  return privateResponse(jsonError(401, "unauthorized", "Sign in to use the admin area."));
}

function pageDenied(request, code) {
  const unavailable = code === "unavailable";
  const text = unavailable
    ? "503 Service Unavailable: the admin sign-in can't be checked right now. Try again in a moment.\n"
    : "403 Forbidden: sign in to use the admin area.\n";
  return privateResponse(
    new Response(request.method === "HEAD" ? null : text, {
      status: unavailable ? 503 : 403,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    })
  );
}

function jsonError(status, code, message) {
  return Response.json({ error: { code, message } }, { status });
}

/** A copy of the response marked private: no-store, noindex. */
export function privateResponse(response, extra = {}) {
  const out = new Response(response.body, response);
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Robots-Tag", "noindex");
  out.headers.delete("ETag");
  out.headers.delete("Last-Modified");
  for (const name of [...out.headers.keys()]) {
    if (name.startsWith("access-control-")) out.headers.delete(name);
  }
  for (const [name, value] of Object.entries(extra)) out.headers.set(name, value);
  return out;
}

function logAdmin({ actor, request, pathname, outcome, detail }) {
  console.log(
    JSON.stringify({
      message: "admin request",
      actor,
      method: request.method,
      path: pathname,
      outcome,
      ...(detail && outcome !== "ok" ? { detail } : {}),
    })
  );
}

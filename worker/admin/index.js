/**
 * The admin area, signed in with Cloudflare Access (worker/admin/access.js).
 *
 *   /admin, /admin/*, /admin.*   the admin page (static files from public/, behind the check)
 *   GET /api/admin/whoami        {email} for whoever is signed in
 *
 * Every admin response fails closed and is private: a request that doesn't verify gets 401/403
 * JSON on /api/admin/* and a plain 403 page on /admin*. Admin responses are Cache-Control:
 * no-store, X-Robots-Tag: noindex, and never go through worker/edge-cache.js. The actor is
 * logged as admin:<email>.
 *
 * The Bearer-token moderation API (/api/moderation/*) is separate and unchanged.
 */

import { AccessError, verifyAccess } from "./access.js";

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
 * @param {{ now?: () => number, fetch?: typeof fetch }} [options] passed to verifyAccess
 */
export async function handleAdmin(request, env, options = {}) {
  const { pathname } = new URL(request.url);
  const api = isAdminApiPath(pathname);

  let identity;
  try {
    identity = await verifyAccess(request, env, options);
  } catch (err) {
    const code = err instanceof AccessError ? err.code : "invalid_token";
    logAdmin({ actor: "unauthenticated", request, pathname, outcome: code, detail: err?.message });
    return api ? apiDenied(code) : pageDenied(request);
  }

  logAdmin({ actor: identity.actor, request, pathname, outcome: "ok" });

  if (api) {
    if (pathname === "/api/admin/whoami") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return privateResponse(jsonError(405, "method_not_allowed", "Use GET."), { Allow: "GET, HEAD" });
      }
      return privateResponse(Response.json({ email: identity.email }));
    }
    return privateResponse(jsonError(404, "not_found", "Not found."));
  }

  // The page itself: public/admin* through the assets binding (the 404 page until it exists).
  return privateResponse(await env.ASSETS.fetch(request));
}

function apiDenied(code) {
  if (code === "forbidden") return privateResponse(jsonError(403, "forbidden", "This account can't use the admin area."));
  if (code === "unconfigured") return privateResponse(jsonError(403, "admin_unconfigured", "The admin sign-in isn't set up."));
  return privateResponse(jsonError(401, "unauthorized", "Sign in to use the admin area."));
}

function pageDenied(request) {
  return privateResponse(
    new Response(request.method === "HEAD" ? null : "403 Forbidden: sign in to use the admin area.\n", {
      status: 403,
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

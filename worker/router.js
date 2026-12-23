/**
 * Request router for the boardpost Worker (P0-API-1).
 *
 * With the static-assets binding, Cloudflare serves matching files from `public/` before the
 * Worker runs. `run_worker_first: ["/api/*"]` sends every `/api/*` request here instead.
 * Everything else reaches this code only when no asset matched, and then falls through to
 * `env.ASSETS` for the configured not-found handling.
 *
 * Handlers are injected so the router can be tested with fakes. Unknown `/api` paths answer
 * with the API error shape `{error: {code, message}}`.
 */

export const API_PREFIX = "/api/";

/**
 * @param {Request} request
 * @param {object} env Worker env. `env.ASSETS` is the static-assets binding (absent on the legacy Worker).
 * @param {{
 *   submissions: (request: Request, env: object) => Promise<Response>,
 *   events?: (request: Request, env: object) => Promise<Response>,
 *   moderation?: (request: Request, env: object) => Promise<Response>,
 * }} handlers
 */
export async function routeRequest(request, env, handlers) {
  // No assets binding: the legacy top-level boardpost-submissions Worker. Its behavior stays
  // byte-identical to before the router existed: every request, at any path, goes to the
  // submission handler. This is also why the legacy POST-to-root URL cannot move onto an
  // assets-enabled Worker: verified in wrangler dev 2026-12-04, a POST or OPTIONS to an asset
  // path such as "/" gets 405 from the assets layer and never reaches the Worker.
  if (!env?.ASSETS) {
    return handlers.submissions(request, env);
  }

  const { pathname } = new URL(request.url);

  if (pathname === "/api/submissions") {
    return handlers.submissions(request, env);
  }

  if (pathname === "/api/events" && handlers.events) {
    return handlers.events(request, env);
  }

  if (pathname.startsWith("/api/moderation/") && handlers.moderation) {
    return handlers.moderation(request, env);
  }

  if (pathname.startsWith(API_PREFIX) || pathname === "/api") {
    return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  }

  return env.ASSETS.fetch(request);
}

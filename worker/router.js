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
 * @param {object} env Worker env. `env.ASSETS` is the static-assets binding; every config binds it
 *   (test/worker-config.test.js), and only non-API misses use it.
 * @param {{
 *   submissions: (request: Request, env: object) => Promise<Response>,
 *   events?: (request: Request, env: object) => Promise<Response>,
 *   moderation?: (request: Request, env: object) => Promise<Response>,
 * }} handlers
 */
export async function routeRequest(request, env, handlers) {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/submissions") {
    return handlers.submissions(request, env);
  }

  if ((pathname === "/api/events" || pathname.startsWith("/api/events/")) && handlers.events) {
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

/**
 * Request router for the boardpost Worker (P0-API-1).
 *
 * With the static-assets binding, Cloudflare serves matching files from `public/` before the
 * Worker runs. `run_worker_first: ["/api/*"]` sends every `/api/*` request here instead.
 * Everything else reaches this code only when no asset matched, and then falls through to
 * `env.ASSETS` for the configured not-found handling.
 *
 * Handlers are injected so the router can be tested with fakes and so the submission handler
 * (`handleRequest` in `worker/index.js`) stays unchanged in Phase 0.
 */

export const API_PREFIX = "/api/";

/**
 * @param {Request} request
 * @param {object} env Worker env. `env.ASSETS` is the static-assets binding (absent on the legacy Worker).
 * @param {{ submissions: (request: Request, env: object) => Promise<Response> }} handlers
 */
export async function routeRequest(request, env, handlers) {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/submissions") {
    return handlers.submissions(request, env);
  }

  if (pathname.startsWith(API_PREFIX) || pathname === "/api") {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  if (env?.ASSETS) {
    return env.ASSETS.fetch(request);
  }

  // No assets binding (the legacy boardpost-submissions Worker): keep today's behavior, where every
  // request is a submission request. This is why the legacy POST-to-root URL cannot move onto an
  // assets-enabled Worker: verified in wrangler dev 2026-12-04, a POST or OPTIONS to an asset path
  // such as "/" gets 405 from the assets layer and never reaches the Worker.
  return handlers.submissions(request, env);
}

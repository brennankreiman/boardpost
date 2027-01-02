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

import { isAdminApiPath, isAdminPagePath } from "./admin/index.js";
import { isAuthApiPath } from "./auth/routes.js";

export const API_PREFIX = "/api/";

/**
 * @param {Request} request
 * @param {object} env Worker env. `env.ASSETS` is the static-assets binding; every config binds it
 *   (test/worker-config.test.js), and only non-API misses use it.
 * @param {{
 *   submissions: (request: Request, env: object) => Promise<Response>,
 *   events?: (request: Request, env: object) => Promise<Response>,
 *   moderation?: (request: Request, env: object) => Promise<Response>,
 *   admin?: (request: Request, env: object) => Promise<Response>,
 *   auth?: (request: Request, env: object) => Promise<Response>,
 *   page?: (request: Request, env: object) => Promise<Response>,
 *   robots?: (request: Request, env: object) => Response,
 *   sitemap?: (request: Request, env: object) => Promise<Response>,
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

  // Organizer sign-in (session cookie; worker/auth/routes.js).
  if (isAuthApiPath(pathname) && handlers.auth) {
    return handlers.auth(request, env);
  }

  // The admin area (Cloudflare Access). Fails closed: with no admin handler wired, it is never
  // served as a plain asset.
  if (isAdminApiPath(pathname) || isAdminPagePath(pathname)) {
    if (handlers.admin) return handlers.admin(request, env);
    return new Response("Forbidden.\n", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }

  if (pathname.startsWith(API_PREFIX) || pathname === "/api") {
    return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  }

  // run_worker_first sends these here: `/` so /?event=<id> can carry that event's share tags,
  // and robots.txt and sitemap.xml, which are generated (an asset miss would get the 404 page).
  const read = request.method === "GET" || request.method === "HEAD";
  if (pathname === "/" && read && handlers.page) return handlers.page(request, env);
  if (pathname === "/robots.txt" && read && handlers.robots) return handlers.robots(request, env);
  if (pathname === "/sitemap.xml" && read && handlers.sitemap) return handlers.sitemap(request, env);

  return env.ASSETS.fetch(request);
}

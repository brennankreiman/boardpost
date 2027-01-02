/**
 * CSRF guard for the admin area. Cloudflare Access signs browsers in with a cookie and adds the
 * JWT to every request, so a signed-in admin's browser would also carry it on a request another
 * site triggers. Every state-changing admin request must therefore come from the admin page
 * itself:
 * - Sec-Fetch-Site, when the browser sends it, must be "same-origin".
 * - Otherwise Origin must be present and equal the request's own origin.
 * Safe methods (GET, HEAD) pass. Admin responses never carry CORS headers, so a cross-origin
 * preflight never succeeds either.
 */

export const SAFE_METHODS = new Set(["GET", "HEAD"]);

/**
 * True when the request declares a JSON body (Content-Type: application/json, parameters such as
 * charset allowed). A cross-site HTML form can only send form encodings or text/plain, so together
 * with the same-origin check this closes CSRF for every state-changing admin route.
 */
export function isJsonRequest(request) {
  const type = (request.headers.get("Content-Type") || "").split(";", 1)[0].trim().toLowerCase();
  return type === "application/json";
}

/** True when the request may change state: a safe method, or same-origin by the rules above. */
export function isSameOriginRequest(request) {
  if (SAFE_METHODS.has(request.method)) return true;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null) return site === "same-origin";
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  return origin === new URL(request.url).origin;
}

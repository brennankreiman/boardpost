/**
 * Security headers (board improvements B8). Static assets get them from public/_headers; that
 * file is not applied to responses the Worker builds or forwards (the API, the 404 page served
 * through env.ASSETS for a miss, error pages), so the Worker adds the same set here.
 * test/security-headers.test.js keeps the two copies identical.
 */

// What the site loads: its own files, inline <style> in the 404 and error pages, data: images
// (the 404 page's grain and icon), and the Cloudflare Web Analytics beacon if it is turned on.
// frame-ancestors 'self' keeps same-origin iframes (narrow-width QA) working.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://cloudflareinsights.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

export const SECURITY_HEADERS = Object.freeze({
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
});

/** The response with the security headers set (a copy when its headers are immutable). */
export function withSecurityHeaders(response) {
  let out = response;
  try {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  } catch {
    out = new Response(response.body, response);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  }
  return out;
}

/**
 * Cloudflare Turnstile, checked server-side (siteverify) on sign-in, and later on apply and
 * submit. The site key is public (the page uses it); TURNSTILE_SECRET is a Worker secret.
 *
 * Fails closed: without TURNSTILE_SECRET every check fails with turnstile_unconfigured.
 * Cloudflare's documented test secrets (TURNSTILE_TEST_SECRETS) are accepted only when the request
 * is for localhost, so a test key set by mistake on staging or production passes nothing.
 * With a real secret, the answer must be success for the expected action and hostname.
 *
 * Result codes (the route maps them to its answer):
 *   turnstile_unconfigured  no secret, or a test secret off localhost
 *   turnstile_missing       no token, or not a plausible token
 *   turnstile_failed        Cloudflare said no (bad, expired or reused token, wrong action or host)
 *   turnstile_unavailable   siteverify didn't answer in time, or answered with an error
 */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_TIMEOUT_MS = 5000;
export const MAX_TURNSTILE_TOKEN_CHARS = 2048;
// Cloudflare's documented test secrets (developers.cloudflare.com/turnstile/troubleshooting/testing/):
// 1x0000000000000000000000000000000AA always passes, 2x… always fails, 3x… answers "token spent".
export const TURNSTILE_TEST_SECRETS = Object.freeze([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * @param {object} env TURNSTILE_SECRET
 * @param {unknown} token the widget's response (cf-turnstile-response)
 * @param {{ action: string, hostname: string, remoteIp?: string | null, fetch?: typeof fetch }} options
 *   hostname: the host the request came to (new URL(request.url).hostname)
 * @returns {Promise<{ ok: true } | { ok: false, code: string }>}
 */
export async function verifyTurnstile(env, token, { action, hostname, remoteIp = null, fetch = globalThis.fetch }) {
  const secret = String(env?.TURNSTILE_SECRET ?? "").trim();
  if (!secret) return fail("turnstile_unconfigured", "TURNSTILE_SECRET is not set");
  const testSecret = TURNSTILE_TEST_SECRETS.includes(secret);
  if (testSecret && !LOCAL_HOSTS.has(hostname)) return fail("turnstile_unconfigured", "a Turnstile test secret is set off localhost");
  if (typeof token !== "string" || !token || token.length > MAX_TURNSTILE_TOKEN_CHARS) return { ok: false, code: "turnstile_missing" };

  const form = new URLSearchParams({ secret, response: token });
  if (remoteIp) form.set("remoteip", remoteIp);
  let outcome;
  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    });
    if (!response.ok) return fail("turnstile_unavailable", `siteverify answered ${response.status}`);
    outcome = await response.json();
  } catch (err) {
    return fail("turnstile_unavailable", err?.name === "TimeoutError" || err?.name === "AbortError" ? "siteverify timed out" : "siteverify failed");
  }
  if (outcome?.success !== true) return { ok: false, code: "turnstile_failed" };
  // Test secrets answer with placeholder action and hostname, so only real ones are matched.
  if (!testSecret && (outcome.action !== action || outcome.hostname !== hostname)) return { ok: false, code: "turnstile_failed" };
  return { ok: true };
}

function fail(code, detail) {
  console.error(JSON.stringify({ message: "turnstile", outcome: code, detail }));
  return { ok: false, code };
}

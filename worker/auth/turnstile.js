/**
 * Cloudflare Turnstile, checked server-side (siteverify) on sign-in, and later on apply and
 * submit. Which keys apply comes from ./config.js (turnstileConfig): the real keys on production,
 * where test keys are refused; Cloudflare's always-pass test keys on dev and staging unless real
 * ones are set.
 *
 * Fails closed: with no usable keys every check fails with turnstile_unconfigured. With a real
 * secret, the answer must be success for the expected action and hostname. A test secret's
 * answer has a placeholder hostname (example.com) and no action, so only success is checked for
 * it, and only off production.
 *
 * Result codes (the route maps them to its answer):
 *   turnstile_unconfigured  no usable keys (see turnstileConfig)
 *   turnstile_missing       no token, or not a plausible token
 *   turnstile_failed        Cloudflare said no (bad, expired or reused token, wrong action or host)
 *   turnstile_unavailable   siteverify didn't answer in time, or answered with an error
 */

import { TURNSTILE_TEST_SECRETS, turnstileConfig } from "./config.js";

export { TURNSTILE_TEST_SECRETS };

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_TIMEOUT_MS = 5000;
export const MAX_TURNSTILE_TOKEN_CHARS = 2048;

/**
 * @param {object} env DEPLOY_ENV, TURNSTILE_SITE_KEY, TURNSTILE_SECRET
 * @param {unknown} token the widget's response (cf-turnstile-response)
 * @param {{ action: string, hostname: string, remoteIp?: string | null, fetch?: typeof fetch }} options
 *   hostname: the host the request came to (new URL(request.url).hostname)
 * @returns {Promise<{ ok: true } | { ok: false, code: string }>}
 */
export async function verifyTurnstile(env, token, { action, hostname, remoteIp = null, fetch = globalThis.fetch }) {
  const config = turnstileConfig(env);
  if (!config.ok) return fail("turnstile_unconfigured", config.reason);
  const { secret, test: testSecret } = config;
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

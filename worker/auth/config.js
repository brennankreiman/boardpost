/**
 * Which deployment this is, and the Turnstile keys for it.
 *
 * DEPLOY_ENV (a plain wrangler.jsonc var): exactly dev, staging or production. Missing, blank or
 * any other value ("Staging", "staging ") counts as production, the strictest: a mistake can only lock sign-in, never open
 * it.
 *
 * Turnstile keys:
 * - production: TURNSTILE_SITE_KEY (var, public) and TURNSTILE_SECRET (secret) are required, and
 *   Cloudflare's test keys are refused. Either missing means sign-in is unavailable (503).
 * - dev and staging: Cloudflare's documented always-pass test keys, unless the env sets real ones.
 *   Staging sign-in emails are captured, never sent, so bot protection isn't needed there, and QA
 *   can script sign-in end to end with the dummy token.
 */

export const DEPLOY_ENVS = Object.freeze(["dev", "staging", "production"]);

// developers.cloudflare.com/turnstile/troubleshooting/testing/ (public test values, not secrets).
export const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
export const TURNSTILE_TEST_PASS_SECRET = "1x0000000000000000000000000000000AA";
// Every documented test secret:
// 1x0000000000000000000000000000000AA always passes, 2x… always fails, 3x… answers "token spent".
export const TURNSTILE_TEST_SECRETS = Object.freeze([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);

// Every documented test site key (always pass, always fail, invisible, forced interactive).
export const TURNSTILE_TEST_SITE_KEYS = Object.freeze([
  "1x00000000000000000000AA",
  "2x00000000000000000000AB",
  "1x00000000000000000000BB",
  "2x00000000000000000000BB",
  "3x00000000000000000000FF",
]);

/** dev, staging or production; anything else is production. */
export function deployEnv(env) {
  // Exact match only (no trimming or case folding): anything unexpected is production.
  const value = env?.DEPLOY_ENV;
  return typeof value === "string" && DEPLOY_ENVS.includes(value) ? value : "production";
}

/**
 * The Turnstile keys for this env, or why there are none.
 * @returns {{ ok: true, siteKey: string, secret: string, test: boolean } | { ok: false, reason: string }}
 */
export function turnstileConfig(env) {
  const production = deployEnv(env) === "production";
  let siteKey = String(env?.TURNSTILE_SITE_KEY ?? "").trim();
  let secret = String(env?.TURNSTILE_SECRET ?? "").trim();
  if (production) {
    if (!secret) return { ok: false, reason: "TURNSTILE_SECRET is not set" };
    if (!siteKey) return { ok: false, reason: "TURNSTILE_SITE_KEY is not set" };
    if (TURNSTILE_TEST_SECRETS.includes(secret)) return { ok: false, reason: "a Turnstile test secret is set on production" };
    if (TURNSTILE_TEST_SITE_KEYS.includes(siteKey)) return { ok: false, reason: "a Turnstile test site key is set on production" };
    return { ok: true, siteKey, secret, test: false };
  }
  if (!secret) secret = TURNSTILE_TEST_PASS_SECRET;
  if (!siteKey) siteKey = TURNSTILE_TEST_SITE_KEY;
  return { ok: true, siteKey, secret, test: TURNSTILE_TEST_SECRETS.includes(secret) };
}

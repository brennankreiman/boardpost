/**
 * Cloudflare Access sign-in for the admin area (/admin*, /api/admin/*).
 *
 * Cloudflare Access sits in front of the admin paths and, once someone signs in, adds a signed
 * JWT to every request: the Cf-Access-Jwt-Assertion header, with the CF_Authorization cookie as
 * a fallback. The Worker never trusts that Access ran; it verifies the token itself on every
 * request:
 * - RS256 only, signed by a key from https://<team>.cloudflareaccess.com/cdn-cgi/access/certs.
 *   Keys are cached per team domain and refetched when a token names an unknown kid (Access
 *   rotates keys), at most once per REFETCH_MIN_MS so forged kids can't hammer the endpoint.
 * - iss is the team domain, aud includes ACCESS_AUD (the Access application's audience tag).
 * - exp and nbf hold, and iat is not in the future, with LEEWAY_SECONDS of clock skew.
 * - an email claim is present (an Access service token has none, so it is denied). If
 *   ADMIN_EMAILS is set, the email must also be on that list.
 *
 * Identity comes only from the verified token's email claim. Headers such as
 * Cf-Access-Authenticated-User-Email are never read. The alg is fixed by the verifier (RS256),
 * and the certs URL comes from config, never from the token. Tokens are never logged.
 *
 * If the certs can't be fetched and no keys are cached, verification fails with "unavailable"
 * (503). Failed fetches are throttled like refetches and never cached as "no keys".
 *
 * Config: ACCESS_TEAM_DOMAIN and ACCESS_AUD are plain vars per env in wrangler.jsonc (not secrets;
 * missing config fails closed). ADMIN_EMAILS (comma-separated, optional) is a Worker secret set by
 * the product owner, never a var: the repo is public. Unset means no allowlist.
 */

export const LEEWAY_SECONDS = 60;
export const KEY_CACHE_TTL_MS = 60 * 60 * 1000;
export const REFETCH_MIN_MS = 30 * 1000;
export const CERTS_TIMEOUT_MS = 5000;
export const ACCESS_HEADER = "Cf-Access-Jwt-Assertion";
export const ACCESS_COOKIE = "CF_Authorization";

// Per isolate: team origin -> { keys: Map<kid, CryptoKey>, fetchedAt }.
const keyCache = new Map();
// Per isolate: team origin -> time of the last failed certs fetch.
const failedAt = new Map();

/** Test hook: forget cached keys. */
export function clearAccessKeyCache() {
  keyCache.clear();
  failedAt.clear();
}

export class AccessError extends Error {
  /** @param {"unconfigured" | "missing_token" | "invalid_token" | "forbidden" | "unavailable"} code */
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
  }
}

/** "team", "team.cloudflareaccess.com" or "https://team.cloudflareaccess.com/" -> the https origin, or null. */
export function teamOrigin(value) {
  let text = String(value ?? "").trim().replace(/\/+$/, "");
  if (!text) return null;
  if (!text.includes(".") && !text.includes("/")) text = `${text}.cloudflareaccess.com`;
  if (!/^https:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The Access token from the request: header first, then the cookie. */
export function accessToken(request) {
  const header = request.headers.get(ACCESS_HEADER);
  if (header && header.trim()) return header.trim();
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === ACCESS_COOKIE) {
      const value = part.slice(eq + 1).trim();
      if (value) return value;
    }
  }
  return null;
}

/**
 * Verify the request's Access token.
 * @param {Request} request
 * @param {object} env ACCESS_TEAM_DOMAIN, ACCESS_AUD, optional ADMIN_EMAILS
 * @param {{ now?: () => number, fetch?: typeof fetch }} [options] now in ms
 * @returns {Promise<{ email: string, actor: string }>}
 * @throws {AccessError}
 */
export async function verifyAccess(request, env, { now = () => Date.now(), fetch: fetchFn = fetch } = {}) {
  const origin = teamOrigin(env?.ACCESS_TEAM_DOMAIN);
  const audience = String(env?.ACCESS_AUD ?? "").trim();
  if (!origin || !audience) throw new AccessError("unconfigured", "ACCESS_TEAM_DOMAIN and ACCESS_AUD must be set");

  const token = accessToken(request);
  if (!token) throw new AccessError("missing_token");

  const claims = await verifyJwt(token, { origin, audience, now: now(), fetchFn });
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email) throw new AccessError("invalid_token", "no email claim");

  const allowed = String(env?.ADMIN_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length && !allowed.includes(email)) throw new AccessError("forbidden", "email not in ADMIN_EMAILS");

  return { email, actor: `admin:${email}` };
}

async function verifyJwt(token, { origin, audience, now, fetchFn }) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw new AccessError("invalid_token", "malformed");
  }
  const header = decodeJson(parts[0]);
  const claims = decodeJson(parts[1]);
  if (!header || !claims) throw new AccessError("invalid_token", "malformed");
  if (header.alg !== "RS256") throw new AccessError("invalid_token", "alg");
  if (typeof header.kid !== "string" || !header.kid) throw new AccessError("invalid_token", "kid");

  const key = await signingKey(origin, header.kid, now, fetchFn);
  if (!key) throw new AccessError("invalid_token", "unknown kid");
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64UrlBytes(parts[2]), signed);
  if (!valid) throw new AccessError("invalid_token", "signature");

  if (claims.iss !== origin) throw new AccessError("invalid_token", "iss");
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(audience)) throw new AccessError("invalid_token", "aud");
  const seconds = now / 1000;
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_SECONDS < seconds) throw new AccessError("invalid_token", "exp");
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf - LEEWAY_SECONDS > seconds)) {
    throw new AccessError("invalid_token", "nbf");
  }
  if (claims.iat !== undefined && (typeof claims.iat !== "number" || claims.iat - LEEWAY_SECONDS > seconds)) {
    throw new AccessError("invalid_token", "iat");
  }
  return claims;
}

async function signingKey(origin, kid, now, fetchFn) {
  let entry = keyCache.get(origin);
  const stale = !entry || now - entry.fetchedAt > KEY_CACHE_TTL_MS;
  const unknown = entry && !entry.keys.has(kid) && now - entry.fetchedAt >= REFETCH_MIN_MS;
  const recentlyFailed = failedAt.has(origin) && now - failedAt.get(origin) < REFETCH_MIN_MS;
  if ((stale || unknown) && !recentlyFailed) {
    try {
      entry = { keys: await fetchKeys(origin, fetchFn), fetchedAt: now };
      keyCache.set(origin, entry);
      failedAt.delete(origin);
    } catch (err) {
      failedAt.set(origin, now);
      // Keep serving cached keys if a refresh fails; with none cached, fail closed.
      if (!entry) throw new AccessError("unavailable", `certs: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (!entry) throw new AccessError("unavailable", "certs: recent fetch failed");
  return entry.keys.get(kid) || null;
}

async function fetchKeys(origin, fetchFn) {
  const response = await fetchFn(`${origin}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(CERTS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  const keys = new Map();
  for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
    if (!jwk || jwk.kty !== "RSA" || typeof jwk.kid !== "string") continue;
    if (jwk.alg && jwk.alg !== "RS256") continue;
    if (jwk.use && jwk.use !== "sig") continue;
    try {
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
      keys.set(jwk.kid, key);
    } catch {
      // Skip a key that doesn't import; the others still work.
    }
  }
  if (!keys.size) throw new Error("no usable keys");
  return keys;
}

function base64UrlBytes(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJson(part) {
  try {
    const value = JSON.parse(new TextDecoder().decode(base64UrlBytes(part)));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

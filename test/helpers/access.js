/**
 * Cloudflare Access test identity: a locally generated RSA key, a stubbed certs endpoint and
 * signed tokens, for suites that call the admin API through handleAdmin. Nothing here reaches
 * the network. test/admin-auth.test.js covers the verifier itself.
 */
import { clearAccessKeyCache } from "../../worker/admin/access.js";

export const ACCESS_TEAM = "https://example-team.cloudflareaccess.com";
export const ACCESS_AUD = "aud-tag-test";
export const ADMIN_EMAIL = "owner@example.com";

const ALG = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const b64json = (value) => b64url(Buffer.from(JSON.stringify(value)));

let keyPromise = null;

/** The signing key (generated once per process) and its JWK. */
async function key() {
  keyPromise ??= (async () => {
    const pair = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    return { kid: "kid-test", privateKey: pair.privateKey, jwk: { kty: "RSA", kid: "kid-test", alg: "RS256", use: "sig", n: jwk.n, e: jwk.e } };
  })();
  return keyPromise;
}

/** A valid Access JWT for `email`, unexpired at the real current time. */
export async function accessToken(email = ADMIN_EMAIL) {
  const k = await key();
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64json({ alg: "RS256", kid: k.kid, typ: "JWT" })}.${b64json({ iss: ACCESS_TEAM, aud: [ACCESS_AUD], email, iat: now - 10, exp: now + 600 })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", k.privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** Env vars for Access, to spread into a test env. */
export const accessEnv = { ACCESS_TEAM_DOMAIN: ACCESS_TEAM, ACCESS_AUD };

/** handleAdmin options: the stubbed certs fetch. Clears the verifier's key cache. */
export async function accessOptions() {
  clearAccessKeyCache();
  const k = await key();
  return { fetch: async () => Response.json({ keys: [k.jwk] }) };
}

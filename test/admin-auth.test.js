import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LEEWAY_SECONDS,
  REFETCH_MIN_MS,
  accessToken,
  clearAccessKeyCache,
  teamOrigin,
  verifyAccess,
} from "../worker/admin/access.js";
import { handleAdmin, isAdminApiPath, isAdminPagePath } from "../worker/admin/index.js";
import { routeRequest } from "../worker/router.js";
import worker from "../worker/index.js";

const TEAM = "https://example-team.cloudflareaccess.com";
const AUD = "aud-tag-0123456789abcdef";
const NOW_MS = Date.parse("2026-12-31T12:00:00Z");
const NOW = NOW_MS / 1000;
const HOST = "https://board.example";

const ALG = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

async function makeKey(kid) {
  const pair = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { kty: "RSA", kid, alg: "RS256", use: "sig", n: jwk.n, e: jwk.e } };
}

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const b64json = (value) => b64url(Buffer.from(JSON.stringify(value)));

async function sign(key, claims = {}, headerOverrides = {}) {
  const header = { alg: "RS256", kid: key.kid, typ: "JWT", ...headerOverrides };
  const body = { iss: TEAM, aud: [AUD], email: "Owner@Example.com", iat: NOW - 10, nbf: NOW - 10, exp: NOW + 600, sub: "u1", ...claims };
  const input = `${b64json(header)}.${b64json(body)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** A certs endpoint whose key set can change between calls; counts fetches. */
function certsServer(...initial) {
  const server = {
    keys: initial,
    calls: [],
    fetch: async (url) => {
      server.calls.push(String(url));
      return Response.json({ keys: server.keys.map((k) => k.jwk), public_cert: {}, public_certs: [] });
    },
  };
  return server;
}

const env = (extra = {}) => ({ ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com", ACCESS_AUD: AUD, ...extra });
const request = (path, token, init = {}) =>
  new Request(`${HOST}${path}`, { ...init, headers: { ...(token ? { "Cf-Access-Jwt-Assertion": token } : {}), ...(init.headers || {}) } });

let key1;
let key2;
let stranger;
let clock;

beforeEach(async () => {
  clearAccessKeyCache();
  clock = { ms: NOW_MS };
  key1 ??= await makeKey("kid-1");
  key2 ??= await makeKey("kid-2");
  stranger ??= await makeKey("kid-1"); // same kid as key1, different key: a forgery
});

const opts = (server) => ({ now: () => clock.ms, fetch: server.fetch });

async function rejects(promise, code, detail) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code);
    if (detail) assert.match(err.message, detail);
    return true;
  });
}

describe("verifyAccess", () => {
  it("accepts a valid token and returns the lowercased email and admin:<email> actor", async () => {
    const server = certsServer(key1);
    const identity = await verifyAccess(request("/api/admin/whoami", await sign(key1)), env(), opts(server));
    assert.deepEqual(identity, { email: "owner@example.com", actor: "admin:owner@example.com" });
    assert.deepEqual(server.calls, [`${TEAM}/cdn-cgi/access/certs`]);
  });

  it("accepts aud as a plain string", async () => {
    const token = await sign(key1, { aud: AUD });
    assert.equal((await verifyAccess(request("/admin", token), env(), opts(certsServer(key1)))).email, "owner@example.com");
  });

  it("falls back to the CF_Authorization cookie", async () => {
    const token = await sign(key1);
    const req = request("/admin", null, { headers: { Cookie: `theme=x; CF_Authorization=${token}; other=y` } });
    assert.equal((await verifyAccess(req, env(), opts(certsServer(key1)))).email, "owner@example.com");
  });

  it("rejects a forged signature (right kid, wrong key)", async () => {
    await rejects(verifyAccess(request("/admin", await sign(stranger)), env(), opts(certsServer(key1))), "invalid_token", /signature/);
  });

  it("rejects a token whose payload was altered after signing", async () => {
    const [h, , s] = (await sign(key1)).split(".");
    const tampered = `${h}.${b64json({ iss: TEAM, aud: [AUD], email: "attacker@example.com", exp: NOW + 600 })}.${s}`;
    await rejects(verifyAccess(request("/admin", tampered), env(), opts(certsServer(key1))), "invalid_token", /signature/);
  });

  it("rejects the wrong audience", async () => {
    const token = await sign(key1, { aud: ["some-other-app"] });
    await rejects(verifyAccess(request("/admin", token), env(), opts(certsServer(key1))), "invalid_token", /aud/);
  });

  it("rejects the wrong issuer", async () => {
    const token = await sign(key1, { iss: "https://other-team.cloudflareaccess.com" });
    await rejects(verifyAccess(request("/admin", token), env(), opts(certsServer(key1))), "invalid_token", /iss/);
  });

  it("rejects an expired token, allowing the leeway", async () => {
    const server = certsServer(key1);
    const justExpired = await sign(key1, { exp: NOW - LEEWAY_SECONDS + 5 });
    assert.ok(await verifyAccess(request("/admin", justExpired), env(), opts(server)));
    const expired = await sign(key1, { exp: NOW - LEEWAY_SECONDS - 5 });
    await rejects(verifyAccess(request("/admin", expired), env(), opts(server)), "invalid_token", /exp/);
  });

  it("rejects a token with no exp", async () => {
    const token = await sign(key1, { exp: undefined });
    await rejects(verifyAccess(request("/admin", token), env(), opts(certsServer(key1))), "invalid_token", /exp/);
  });

  it("rejects a token not valid yet (nbf), allowing the leeway", async () => {
    const server = certsServer(key1);
    assert.ok(await verifyAccess(request("/admin", await sign(key1, { nbf: NOW + LEEWAY_SECONDS - 5 })), env(), opts(server)));
    const early = await sign(key1, { nbf: NOW + LEEWAY_SECONDS + 5 });
    await rejects(verifyAccess(request("/admin", early), env(), opts(server)), "invalid_token", /nbf/);
  });

  it("rejects a token with no email claim", async () => {
    const token = await sign(key1, { email: undefined });
    await rejects(verifyAccess(request("/admin", token), env(), opts(certsServer(key1))), "invalid_token", /email/);
  });

  it("rejects alg other than RS256, including none", async () => {
    const server = certsServer(key1);
    await rejects(verifyAccess(request("/admin", await sign(key1, {}, { alg: "HS256" })), env(), opts(server)), "invalid_token", /alg/);
    const [, p] = (await sign(key1)).split(".");
    const none = `${b64json({ alg: "none", kid: "kid-1" })}.${p}.`;
    await rejects(verifyAccess(request("/admin", none), env(), opts(server)), "invalid_token");
  });

  it("rejects malformed tokens", async () => {
    for (const token of ["abc", "a.b", "a.b.c.d", "!!.??.**"]) {
      await rejects(verifyAccess(request("/admin", token), env(), opts(certsServer(key1))), "invalid_token");
    }
  });

  it("missing token", async () => {
    await rejects(verifyAccess(request("/admin"), env(), opts(certsServer(key1))), "missing_token");
  });

  it("unconfigured env fails closed before looking at the token", async () => {
    const server = certsServer(key1);
    const token = await sign(key1);
    for (const bad of [{}, { ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" }, { ACCESS_TEAM_DOMAIN: TEAM }, { ACCESS_AUD: AUD }]) {
      await rejects(verifyAccess(request("/admin", token), bad, opts(server)), "unconfigured");
    }
    assert.equal(server.calls.length, 0);
  });

  it("refetches the certs once when a token names an unknown kid (key rotation)", async () => {
    const server = certsServer(key1);
    await verifyAccess(request("/admin", await sign(key1)), env(), opts(server));
    server.keys = [key1, key2];
    clock.ms += REFETCH_MIN_MS;
    assert.ok(await verifyAccess(request("/admin", await sign(key2)), env(), opts(server)));
    assert.equal(server.calls.length, 2);
    // Now cached: no further fetch for either key.
    await verifyAccess(request("/admin", await sign(key2)), env(), opts(server));
    await verifyAccess(request("/admin", await sign(key1)), env(), opts(server));
    assert.equal(server.calls.length, 2);
  });

  it("throttles refetches for unknown kids", async () => {
    const server = certsServer(key1);
    await verifyAccess(request("/admin", await sign(key1)), env(), opts(server));
    const bogus = await sign(await makeKey("kid-unknown"));
    for (let i = 0; i < 5; i++) {
      await rejects(verifyAccess(request("/admin", bogus), env(), opts(server)), "invalid_token", /unknown kid/);
    }
    assert.equal(server.calls.length, 1);
  });

  it("fails closed when the certs endpoint is down and nothing is cached", async () => {
    const down = { fetch: async () => new Response("no", { status: 502 }) };
    await rejects(verifyAccess(request("/admin", await sign(key1)), env(), opts(down)), "invalid_token", /certs/);
  });

  it("ADMIN_EMAILS, when set, is a second check (case-insensitive)", async () => {
    const server = certsServer(key1);
    const token = await sign(key1);
    assert.ok(await verifyAccess(request("/admin", token), env({ ADMIN_EMAILS: " someone@x.org , OWNER@example.com" }), opts(server)));
    await rejects(verifyAccess(request("/admin", token), env({ ADMIN_EMAILS: "someone@x.org" }), opts(server)), "forbidden");
  });
});

describe("Access helpers", () => {
  it("teamOrigin normalises the team domain and refuses odd values", () => {
    assert.equal(teamOrigin("example-team"), TEAM);
    assert.equal(teamOrigin("example-team.cloudflareaccess.com"), TEAM);
    assert.equal(teamOrigin(`${TEAM}/`), TEAM);
    for (const bad of ["", "  ", null, undefined, "http://example-team.cloudflareaccess.com", `${TEAM}/path`, `${TEAM}?q=1`]) {
      assert.equal(teamOrigin(bad), null, String(bad));
    }
  });

  it("accessToken prefers the header over the cookie", () => {
    const req = request("/admin", "from-header", { headers: { Cookie: "CF_Authorization=from-cookie" } });
    assert.equal(accessToken(req), "from-header");
    assert.equal(accessToken(request("/admin")), null);
  });

  it("admin path matching", () => {
    for (const p of ["/admin", "/admin/", "/admin/app.js", "/admin.html"]) assert.ok(isAdminPagePath(p), p);
    for (const p of ["/administrator", "/", "/api/admin"]) assert.ok(!isAdminPagePath(p), p);
    for (const p of ["/api/admin", "/api/admin/whoami"]) assert.ok(isAdminApiPath(p), p);
    assert.ok(!isAdminApiPath("/api/administrator"));
  });
});

function fakeAssets() {
  const calls = [];
  return {
    calls,
    fetch: async (req) => {
      calls.push(new URL(req.url).pathname);
      return new Response("<!doctype html><title>admin</title>", {
        headers: { "Content-Type": "text/html", "Cache-Control": "public, max-age=0, must-revalidate", ETag: '"abc"' },
      });
    },
  };
}

function assertPrivate(res) {
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
}

describe("handleAdmin", () => {
  it("GET /api/admin/whoami returns {email}, no-store and noindex, and logs admin:<email>", async (t) => {
    const logs = t.mock.method(console, "log", () => {});
    const res = await handleAdmin(request("/api/admin/whoami", await sign(key1)), env(), opts(certsServer(key1)));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { email: "owner@example.com" });
    assertPrivate(res);
    const line = JSON.parse(logs.mock.calls.at(-1).arguments[0]);
    assert.equal(line.actor, "admin:owner@example.com");
    assert.equal(line.outcome, "ok");
  });

  it("whoami refuses other methods", async (t) => {
    t.mock.method(console, "log", () => {});
    const res = await handleAdmin(request("/api/admin/whoami", await sign(key1), { method: "POST" }), env(), opts(certsServer(key1)));
    assert.equal(res.status, 405);
    assertPrivate(res);
  });

  it("unknown /api/admin paths are 404 only after sign-in, 401 before", async (t) => {
    t.mock.method(console, "log", () => {});
    const server = certsServer(key1);
    assert.equal((await handleAdmin(request("/api/admin/nope"), env(), opts(server))).status, 401);
    const res = await handleAdmin(request("/api/admin/nope", await sign(key1)), env(), opts(server));
    assert.equal(res.status, 404);
    assertPrivate(res);
  });

  it("API failures are JSON: 401 missing or invalid, 403 not allowed or unconfigured", async (t) => {
    const logs = t.mock.method(console, "log", () => {});
    const server = certsServer(key1);
    const cases = [
      [request("/api/admin/whoami"), env(), 401, "unauthorized"],
      [request("/api/admin/whoami", await sign(stranger)), env(), 401, "unauthorized"],
      [request("/api/admin/whoami", await sign(key1, { aud: ["x"] })), env(), 401, "unauthorized"],
      [request("/api/admin/whoami", await sign(key1)), env({ ADMIN_EMAILS: "else@x.org" }), 403, "forbidden"],
      [request("/api/admin/whoami", await sign(key1)), {}, 403, "admin_unconfigured"],
    ];
    for (const [req, e, status, code] of cases) {
      const res = await handleAdmin(req, e, opts(server));
      assert.equal(res.status, status, code);
      assert.equal((await res.json()).error.code, code);
      assertPrivate(res);
    }
    for (const call of logs.mock.calls) assert.equal(JSON.parse(call.arguments[0]).actor, "unauthenticated");
  });

  it("the /admin page is a plain 403 when not signed in, and never reaches the assets", async (t) => {
    t.mock.method(console, "log", () => {});
    const assets = fakeAssets();
    for (const e of [env({ ASSETS: assets }), { ASSETS: assets }]) {
      const res = await handleAdmin(request("/admin"), e, opts(certsServer(key1)));
      assert.equal(res.status, 403);
      assert.match(res.headers.get("Content-Type"), /^text\/plain/);
      assert.match(await res.text(), /403/);
      assertPrivate(res);
    }
    assert.deepEqual(assets.calls, []);
  });

  it("signed in, /admin is served from the assets with no-store, noindex and no validators", async (t) => {
    t.mock.method(console, "log", () => {});
    const assets = fakeAssets();
    const res = await handleAdmin(request("/admin", await sign(key1)), env({ ASSETS: assets }), opts(certsServer(key1)));
    assert.equal(res.status, 200);
    assert.deepEqual(assets.calls, ["/admin"]);
    assertPrivate(res);
    assert.equal(res.headers.get("ETag"), null);
  });
});

describe("admin routing", () => {
  it("routes /admin* and /api/admin/* to the admin handler", async () => {
    const seen = [];
    const handlers = { submissions: async () => new Response(), admin: async (req) => (seen.push(new URL(req.url).pathname), new Response("a")) };
    for (const p of ["/admin", "/admin/x.js", "/admin.html", "/api/admin/whoami", "/api/admin"]) {
      await routeRequest(new Request(`${HOST}${p}`), { ASSETS: fakeAssets() }, handlers);
    }
    assert.deepEqual(seen, ["/admin", "/admin/x.js", "/admin.html", "/api/admin/whoami", "/api/admin"]);
  });

  it("fails closed when no admin handler is wired", async () => {
    const assets = fakeAssets();
    for (const p of ["/admin", "/api/admin/whoami"]) {
      const res = await routeRequest(new Request(`${HOST}${p}`), { ASSETS: assets }, { submissions: async () => new Response() });
      assert.equal(res.status, 403);
    }
    assert.deepEqual(assets.calls, []);
  });

  it("the Worker answers /api/admin/whoami 403 with security headers when Access isn't configured", async (t) => {
    t.mock.method(console, "log", () => {});
    const res = await worker.fetch(new Request(`${HOST}/api/admin/whoami`), { ASSETS: fakeAssets() }, { waitUntil() {} });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, "admin_unconfigured");
    assertPrivate(res);
    assert.ok(res.headers.get("Content-Security-Policy"));
  });
});

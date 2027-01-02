// Phase 3 slice 1, PR 3: the sign-in routes (worker/auth/routes.js) and DEPLOY_ENV.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AUTH_LIMITS,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  SESSION_TOUCH_MS,
  TURNSTILE_TEST_PASS_SECRET,
  TURNSTILE_TEST_SITE_KEY,
  deployEnv,
  handleAuth,
  isAuthApiPath,
  turnstileConfig,
} from "../worker/auth/index.js";
import { handleAdmin } from "../worker/admin/index.js";
import { routeRequest } from "../worker/router.js";
import worker from "../worker/index.js";
import { TURNSTILE_VERIFY_URL } from "../worker/auth/turnstile.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { accessEnv, accessOptions, accessToken } from "./helpers/access.js";
import { parseJsonc } from "./helpers/jsonc.js";

const skip = !hasSqlite && "node:sqlite is not available";
const HOST = "https://board.example";
const NOW = new Date("2027-03-01T12:00:00.000Z");
const DUMMY = "XXXX.DUMMY.TOKEN.XXXX";
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
// siteverify's answer for the always-pass test secret: hostname example.com, no action.
const testPass = () => json(200, { success: true, hostname: "example.com", "error-codes": [] });

/** fetch stub: siteverify and the email provider, answered by `answers[url]`. Records calls. */
function network(answers = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const answer = answers[url] ?? (url === TURNSTILE_VERIFY_URL ? testPass : null);
    if (!answer) throw new Error(`unexpected fetch ${url}`);
    return answer();
  };
  return { fetch, calls };
}

function stagingEnv(extra = {}) {
  return { DB: createD1({ schemaOnly: true }), DEPLOY_ENV: "staging", EMAIL_MODE: "capture", ...extra };
}

function post(path, body, { headers = {}, raw } = {}) {
  return new Request(`${HOST}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "203.0.113.7", ...headers },
    body: raw ?? JSON.stringify(body),
  });
}
const get = (path, headers = {}) => new Request(`${HOST}${path}`, { headers: { "CF-Connecting-IP": "203.0.113.7", ...headers } });

async function call(env, request, { now = NOW, net = network() } = {}) {
  const res = await handleAuth(request, env, { now: () => now, fetch: net.fetch });
  const text = await res.clone().text();
  return { res, body: text ? JSON.parse(text) : null, cookie: res.headers.get("Set-Cookie") };
}

const outbox = (env) => env.DB.sqlite.prepare("SELECT * FROM email_outbox ORDER BY id").all().map((r) => ({ ...r }));
const linkToken = (row) => /#t=([A-Za-z0-9_-]{43})\b/.exec(row.text_body)?.[1];
const cookieToken = (setCookie) => new RegExp(`${SESSION_COOKIE}=([A-Za-z0-9_-]{43});`).exec(setCookie ?? "")?.[1];
const quiet = (t) => {
  for (const level of ["log", "error"]) t.mock.method(console, level, () => {});
};

async function signIn(env, email = "rider@example.com", { now = NOW, headers = {} } = {}) {
  await call(env, post("/api/auth/start", { email, turnstileToken: DUMMY }), { now });
  const token = linkToken(outbox(env).at(-1));
  const verified = await call(env, post("/api/auth/verify", { token }, { headers }), { now });
  return { ...verified, session: cookieToken(verified.cookie), linkToken: token };
}

describe("DEPLOY_ENV and the Turnstile keys", () => {
  it("deployEnv is exactly dev, staging or production; anything else is production", () => {
    for (const value of ["dev", "staging", "production"]) assert.equal(deployEnv({ DEPLOY_ENV: value }), value);
    for (const value of [undefined, null, "", " staging", "staging ", "Staging", "PRODUCTION", "prod", "test", 1, {}]) {
      assert.equal(deployEnv({ DEPLOY_ENV: value }), "production", JSON.stringify(value));
    }
    assert.equal(deployEnv(undefined), "production");
  });

  it("dev and staging default to Cloudflare's documented always-pass test keys", () => {
    assert.equal(TURNSTILE_TEST_SITE_KEY, "1x00000000000000000000AA");
    assert.equal(TURNSTILE_TEST_PASS_SECRET, "1x0000000000000000000000000000000AA");
    for (const value of ["dev", "staging"]) {
      assert.deepEqual(turnstileConfig({ DEPLOY_ENV: value }), { ok: true, siteKey: "1x00000000000000000000AA", secret: "1x0000000000000000000000000000000AA", test: true });
    }
    assert.deepEqual(turnstileConfig({ DEPLOY_ENV: "staging", TURNSTILE_SITE_KEY: "0x4real", TURNSTILE_SECRET: "0x4secret" }), { ok: true, siteKey: "0x4real", secret: "0x4secret", test: false });
  });

  it("production needs both real keys and refuses every documented test key", () => {
    const real = { DEPLOY_ENV: "production", TURNSTILE_SITE_KEY: "0x4AAAAreal", TURNSTILE_SECRET: "0x4AAAAsecret" };
    assert.deepEqual(turnstileConfig(real), { ok: true, siteKey: "0x4AAAAreal", secret: "0x4AAAAsecret", test: false });
    assert.equal(turnstileConfig({ ...real, TURNSTILE_SECRET: "" }).ok, false);
    assert.equal(turnstileConfig({ ...real, TURNSTILE_SITE_KEY: "" }).ok, false);
    for (const secret of ["1x0000000000000000000000000000000AA", "2x0000000000000000000000000000000AA", "3x0000000000000000000000000000000AA"]) {
      assert.match(turnstileConfig({ ...real, TURNSTILE_SECRET: secret }).reason, /test secret/);
    }
    for (const siteKey of ["1x00000000000000000000AA", "2x00000000000000000000AB", "1x00000000000000000000BB", "2x00000000000000000000BB", "3x00000000000000000000FF"]) {
      assert.match(turnstileConfig({ ...real, TURNSTILE_SITE_KEY: siteKey }).reason, /test site key/);
    }
    // No DEPLOY_ENV at all: the same production rules.
    assert.equal(turnstileConfig({ TURNSTILE_SECRET: "1x0000000000000000000000000000000AA", TURNSTILE_SITE_KEY: "1x00000000000000000000AA" }).ok, false);
  });

  it("wrangler.jsonc pins DEPLOY_ENV per scope; production sets no test key and no secret var", () => {
    const config = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
    assert.equal(config.vars.DEPLOY_ENV, "dev");
    assert.equal(config.env.staging.vars.DEPLOY_ENV, "staging");
    assert.equal(config.env.production.vars.DEPLOY_ENV, "production");
    const prod = config.env.production.vars;
    assert.ok(!["1x00000000000000000000AA", "2x00000000000000000000AB", "1x00000000000000000000BB", "2x00000000000000000000BB", "3x00000000000000000000FF"].includes(prod.TURNSTILE_SITE_KEY));
    for (const scope of [config, config.env.staging, config.env.production]) {
      assert.ok(!("TURNSTILE_SECRET" in scope.vars));
      assert.deepEqual(scope.ratelimits.find((r) => r.name === "AUTH_RATE_LIMITER").simple, { limit: 10, period: 60 });
    }
  });
});

describe("GET /api/auth/config", () => {
  it("gives the page its Turnstile site key, or 503 when production has none", async (t) => {
    quiet(t);
    const staging = await call({ DEPLOY_ENV: "staging" }, get("/api/auth/config"));
    assert.deepEqual([staging.res.status, staging.body], [200, { turnstileSiteKey: "1x00000000000000000000AA" }]);
    const prod = await call({ DEPLOY_ENV: "production", TURNSTILE_SITE_KEY: "0x4real", TURNSTILE_SECRET: "0x4secret" }, get("/api/auth/config"));
    assert.deepEqual(prod.body, { turnstileSiteKey: "0x4real" });
    const unset = await call({}, get("/api/auth/config"));
    assert.deepEqual([unset.res.status, unset.body.error.code], [503, "sign_in_unavailable"]);
    assert.equal((await call({ DEPLOY_ENV: "staging" }, post("/api/auth/config", {}))).res.status, 405);
  });
});

describe("POST /api/auth/start", { skip }, () => {
  it("on staging: 202, and the captured email holds a link to the confirm page with the token in the fragment", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const net = network();
    const { res, body } = await call(env, post("/api/auth/start", { email: "  Rider@Example.com ", turnstileToken: DUMMY }), { net });
    assert.equal(res.status, 202);
    assert.equal(body.status, "sent");
    const [mail] = outbox(env);
    assert.equal(mail.to_email, "rider@example.com");
    assert.equal(mail.tag, "sign_in");
    assert.match(mail.text_body, new RegExp(`${HOST}/auth/verify#t=[A-Za-z0-9_-]{43}`));
    assert.ok(!/\?t=/.test(mail.text_body), "never in a query string (it would reach logs)");
    const [siteverify] = net.calls;
    assert.equal(siteverify.url, TURNSTILE_VERIFY_URL);
    assert.deepEqual(Object.fromEntries(siteverify.init.body), { secret: "1x0000000000000000000000000000000AA", response: DUMMY, remoteip: "203.0.113.7" });
    const [link] = env.DB.sqlite.prepare("SELECT * FROM magic_link_tokens").all();
    assert.equal(link.email, "rider@example.com");
    assert.equal(link.ip_prefix, "203.0.113.7");
  });

  it("the same answer whether or not the address has an account", async (t) => {
    quiet(t);
    const env = stagingEnv();
    await signIn(env, "known@example.com");
    const known = await call(env, post("/api/auth/start", { email: "known@example.com", turnstileToken: DUMMY }));
    const unknown = await call(env, post("/api/auth/start", { email: "new@example.com", turnstileToken: DUMMY }));
    assert.deepEqual([known.res.status, known.body], [unknown.res.status, unknown.body]);
  });

  it("400 for a bad email or a missing Turnstile token; neither sends anything", async (t) => {
    quiet(t);
    const env = stagingEnv();
    for (const email of [undefined, "", "nope", "a@b", "<a@b.c>", 7]) {
      const { res, body } = await call(env, post("/api/auth/start", { email, turnstileToken: DUMMY }));
      assert.deepEqual([res.status, body.error.code], [400, "invalid_email"], JSON.stringify(email));
    }
    const { res, body } = await call(env, post("/api/auth/start", { email: "a@example.com" }));
    assert.deepEqual([res.status, body.error.code], [400, "turnstile_failed"]);
    const refused = network({ [TURNSTILE_VERIFY_URL]: () => json(200, { success: false, "error-codes": ["invalid-input-response"] }) });
    assert.equal((await call(env, post("/api/auth/start", { email: "a@example.com", turnstileToken: "bad" }), { net: refused })).body.error.code, "turnstile_failed");
    assert.deepEqual(outbox(env), []);
  });

  it("the request gate: POST only, same-origin, JSON, at most 4 KiB, a JSON object", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const body = { email: "a@example.com", turnstileToken: DUMMY };
    const cases = [
      [new Request(`${HOST}/api/auth/start`), 405, "method_not_allowed"],
      [post("/api/auth/start", body, { headers: { "Sec-Fetch-Site": "cross-site" } }), 403, "cross_origin"],
      [post("/api/auth/start", body, { headers: { "Sec-Fetch-Site": "same-site" } }), 403, "cross_origin"],
      [new Request(`${HOST}/api/auth/start`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify(body) }), 403, "cross_origin"],
      [new Request(`${HOST}/api/auth/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), 403, "cross_origin"],
      [post("/api/auth/start", body, { headers: { "Content-Type": "text/plain" } }), 415, "unsupported_media_type"],
      [post("/api/auth/start", body, { headers: { "Content-Type": "application/x-www-form-urlencoded" } }), 415, "unsupported_media_type"],
      [post("/api/auth/start", null, { raw: JSON.stringify({ ...body, pad: "x".repeat(5000) }) }), 413, "too_large"],
      [post("/api/auth/start", null, { raw: "{nope" }), 400, "invalid_body"],
      [post("/api/auth/start", null, { raw: "[]" }), 400, "invalid_body"],
    ];
    for (const [request, status, code] of cases) {
      const { res, body: answer } = await call(env, request);
      assert.deepEqual([res.status, answer.error.code], [status, code], `${status} ${code}`);
    }
    const sameOriginByOrigin = new Request(`${HOST}/api/auth/start`, { method: "POST", headers: { "Content-Type": "application/json", Origin: HOST }, body: JSON.stringify(body) });
    assert.equal((await call(env, sameOriginByOrigin)).res.status, 202);
  });

  it("past the hourly limit per email or per IP: still 202, but no email goes out", async (t) => {
    quiet(t);
    const env = stagingEnv();
    for (let i = 0; i < AUTH_LIMITS.link_email.limit + 2; i++) {
      assert.equal((await call(env, post("/api/auth/start", { email: "a@example.com", turnstileToken: DUMMY }))).res.status, 202);
    }
    assert.equal(outbox(env).length, AUTH_LIMITS.link_email.limit);
    const byIp = stagingEnv();
    for (let i = 0; i < AUTH_LIMITS.link_ip.limit + 1; i++) {
      assert.equal((await call(byIp, post("/api/auth/start", { email: `r${i}@example.com`, turnstileToken: DUMMY }))).res.status, 202);
    }
    assert.equal(outbox(byIp).length, AUTH_LIMITS.link_ip.limit);
    const otherIp = await call(byIp, post("/api/auth/start", { email: "z@example.com", turnstileToken: DUMMY }, { headers: { "CF-Connecting-IP": "198.51.100.9" } }));
    assert.equal(otherIp.res.status, 202);
    assert.equal(outbox(byIp).length, AUTH_LIMITS.link_ip.limit + 1);
  });

  it("the per-minute burst limiter answers 429 before Turnstile is called", async (t) => {
    quiet(t);
    const keys = [];
    const env = stagingEnv({ AUTH_RATE_LIMITER: { limit: async ({ key }) => (keys.push(key), { success: false }) } });
    const net = network();
    const { res, body } = await call(env, post("/api/auth/start", { email: "a@example.com", turnstileToken: DUMMY }), { net });
    assert.deepEqual([res.status, body.error.code, res.headers.get("Retry-After")], [429, "rate_limited", "60"]);
    assert.deepEqual(keys, ["203.0.113.7"]);
    assert.equal(net.calls.length, 0);
  });

  it("production without Turnstile keys, or with email not set up: 503, nothing sent or stored", async (t) => {
    quiet(t);
    const noTurnstile = { DB: createD1({ schemaOnly: true }), DEPLOY_ENV: "production", EMAIL_MODE: "send", EMAIL_API_KEY: "re_x" };
    const net = network();
    const a = await call(noTurnstile, post("/api/auth/start", { email: "a@example.com", turnstileToken: DUMMY }), { net });
    assert.deepEqual([a.res.status, a.body.error.code], [503, "sign_in_unavailable"]);
    assert.equal(net.calls.length, 0);
    const prodTurnstile = { DEPLOY_ENV: "production", TURNSTILE_SITE_KEY: "0x4real", TURNSTILE_SECRET: "0x4secret" };
    const realPass = network({ [TURNSTILE_VERIFY_URL]: () => json(200, { success: true, action: "sign_in", hostname: "board.example" }) });
    const noKey = { DB: createD1({ schemaOnly: true }), ...prodTurnstile, EMAIL_MODE: "send" };
    const b = await call(noKey, post("/api/auth/start", { email: "a@example.com", turnstileToken: "real" }), { net: realPass });
    assert.deepEqual([b.res.status, b.body.error.code], [503, "sign_in_unavailable"]);
    assert.deepEqual(realPass.calls.map((c) => c.url), [TURNSTILE_VERIFY_URL], "no provider request without a key");
    const noMode = { DB: createD1({ schemaOnly: true }), DEPLOY_ENV: "staging" };
    const c = await call(noMode, post("/api/auth/start", { email: "a@example.com", turnstileToken: DUMMY }));
    assert.deepEqual([c.res.status, c.body.error.code], [503, "sign_in_unavailable"]);
  });

  it("on production, a real send; the provider's daily cap (429) is 503 email_unavailable with Retry-After", async (t) => {
    quiet(t);
    const env = { DB: createD1({ schemaOnly: true }), DEPLOY_ENV: "production", TURNSTILE_SITE_KEY: "0x4real", TURNSTILE_SECRET: "0x4secret", EMAIL_MODE: "send", EMAIL_API_KEY: "re_x" };
    const siteverify = () => json(200, { success: true, action: "sign_in", hostname: "board.example" });
    const sent = network({ [TURNSTILE_VERIFY_URL]: siteverify, "https://api.resend.com/emails": () => json(200, { id: "re-1" }) });
    assert.equal((await call(env, post("/api/auth/start", { email: "a@example.com", turnstileToken: "real" }), { net: sent })).res.status, 202);
    const mail = JSON.parse(sent.calls[1].init.body);
    assert.deepEqual(mail.to, ["a@example.com"]);
    assert.match(mail.text, /https:\/\/board\.example\/auth\/verify#t=/);
    const capped = network({ [TURNSTILE_VERIFY_URL]: siteverify, "https://api.resend.com/emails": () => json(429, { name: "daily_quota_exceeded" }) });
    const { res, body } = await call(env, post("/api/auth/start", { email: "b@example.com", turnstileToken: "real" }), { net: capped });
    assert.deepEqual([res.status, body.error.code, res.headers.get("Retry-After")], [503, "email_unavailable", "300"]);
    assert.deepEqual(outbox(env), [], "production never captures");
  });
});

describe("POST /api/auth/verify", { skip }, () => {
  it("signs in: 200 with the user, and the __Host- session cookie that /api/me accepts", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { res, body, cookie, session } = await signIn(env);
    assert.equal(res.status, 200);
    assert.equal(body.user.email, "rider@example.com");
    assert.match(body.user.id, /^usr-[0-9a-f]{32}$/);
    assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax$`));
    const me = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${session}` }));
    assert.deepEqual([me.res.status, me.body.user.email], [200, "rider@example.com"]);
  });

  it("a link works once: a second use is 400 invalid_link with one fixed message", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { linkToken: token } = await signIn(env);
    const again = await call(env, post("/api/auth/verify", { token }));
    assert.deepEqual([again.res.status, again.body.error.code, again.cookie], [400, "invalid_link", null]);
    for (const bad of [undefined, "", "x".repeat(43), 42]) {
      assert.equal((await call(env, post("/api/auth/verify", { token: bad }))).body.error.message, again.body.error.message);
    }
  });

  it("after 10 failed links an hour from one IP, even a good link waits (429)", async (t) => {
    quiet(t);
    const env = stagingEnv();
    await call(env, post("/api/auth/start", { email: "rider@example.com", turnstileToken: DUMMY }));
    const good = linkToken(outbox(env)[0]);
    for (let i = 0; i < AUTH_LIMITS.verify_fail_ip.limit; i++) {
      assert.equal((await call(env, post("/api/auth/verify", { token: "y".repeat(43) }))).res.status, 400);
    }
    const blocked = await call(env, post("/api/auth/verify", { token: good }));
    assert.deepEqual([blocked.res.status, blocked.body.error.code], [429, "rate_limited"]);
    assert.ok(Number(blocked.res.headers.get("Retry-After")) > 0);
    const elsewhere = await call(env, post("/api/auth/verify", { token: good }, { headers: { "CF-Connecting-IP": "198.51.100.9" } }));
    assert.equal(elsewhere.res.status, 200, "the link itself wasn't used up by the refusal");
  });

  it("a disabled user: 403, no cookie", async (t) => {
    quiet(t);
    const env = stagingEnv();
    await signIn(env);
    env.DB.sqlite.exec(`UPDATE users SET disabled_at = '${NOW.toISOString()}'`);
    await call(env, post("/api/auth/start", { email: "rider@example.com", turnstileToken: DUMMY }));
    const { res, body, cookie } = await call(env, post("/api/auth/verify", { token: linkToken(outbox(env).at(-1)) }));
    assert.deepEqual([res.status, body.error.code, cookie], [403, "account_disabled", null]);
  });

  it("signing in again in the same browser ends the previous session", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const first = await signIn(env, "a@example.com");
    const second = await signIn(env, "b@example.com", { headers: { Cookie: `${SESSION_COOKIE}=${first.session}` } });
    assert.deepEqual((await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${first.session}` }))).body, { user: null });
    assert.equal((await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${second.session}` }))).body.user.email, "b@example.com");
  });

  it("the same gate as start: cross-origin 403, non-JSON 415", async (t) => {
    quiet(t);
    const env = stagingEnv();
    assert.equal((await call(env, post("/api/auth/verify", { token: "x" }, { headers: { "Sec-Fetch-Site": "cross-site" } }))).res.status, 403);
    assert.equal((await call(env, post("/api/auth/verify", { token: "x" }, { headers: { "Content-Type": "text/plain" } }))).res.status, 415);
  });
});

describe("POST /api/auth/logout and GET /api/me", { skip }, () => {
  it("sign out ends the session and clears the cookie; /api/me then answers user null", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { session } = await signIn(env);
    const out = await call(env, post("/api/auth/logout", {}, { headers: { Cookie: `${SESSION_COOKIE}=${session}` } }));
    assert.equal(out.res.status, 204);
    assert.equal(out.cookie, `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`);
    const after = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${session}` }));
    assert.deepEqual([after.res.status, after.body], [200, { user: null }]);
    assert.equal((await call(env, post("/api/auth/logout", {}))).res.status, 204, "signed out already: still 204");
    assert.equal((await call(env, post("/api/auth/logout", {}, { headers: { "Sec-Fetch-Site": "cross-site", Cookie: `${SESSION_COOKIE}=${session}` } }))).res.status, 403);
  });

  it("/api/me signed out: 200 { user: null }, no Set-Cookie without a cookie; a dead cookie is cleared", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const none = await call(env, get("/api/me"));
    assert.deepEqual([none.res.status, none.body, none.cookie], [200, { user: null }, null]);
    assert.match(none.res.headers.get("Content-Type"), /^application\/json/);
    for (const [label, value] of [["unknown", "z".repeat(43)], ["malformed", "nope"]]) {
      const dead = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${value}` }));
      assert.deepEqual([dead.res.status, dead.body], [200, { user: null }], label);
      assert.equal(dead.cookie, `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`, label);
    }
    const expired = await signIn(env);
    const late = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${expired.session}` }), { now: new Date(NOW.getTime() + SESSION_IDLE_MS + 1000) });
    assert.deepEqual([late.res.status, late.body], [200, { user: null }], "expired");
    assert.match(late.cookie, /^__Host-bp_session=; Max-Age=0;/, "expired");
    const other = await call(env, get("/api/me", { Cookie: "theme=dark" }));
    assert.deepEqual([other.body, other.cookie], [{ user: null }, null], "another cookie only: nothing to clear");
  });

  it("/api/me signed in: { user, session, org }; never 401; POST is 405", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { session } = await signIn(env);
    const me = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${session}` }));
    assert.equal(me.res.status, 200);
    assert.deepEqual(Object.keys(me.body).sort(), ["org", "session", "user"]);
    assert.equal(me.body.org, null, "no org before applying");
    assert.equal(me.body.user.email, "rider@example.com");
    const wrong = await call(env, post("/api/me", {}));
    assert.deepEqual([wrong.res.status, wrong.res.headers.get("Allow")], [405, "GET, HEAD"]);
  });

  it("/api/me without D1: 503 sign_in_unavailable, and the cookie is left alone", async (t) => {
    quiet(t);
    for (const headers of [{}, { Cookie: `${SESSION_COOKIE}=${"z".repeat(43)}` }]) {
      const { res, body, cookie } = await call({ DEPLOY_ENV: "staging", EMAIL_MODE: "capture" }, get("/api/me", headers));
      assert.deepEqual([res.status, body.error.code, cookie], [503, "sign_in_unavailable", null]);
    }
  });

  it("/api/me after a day re-sends the cookie with the pushed expiry", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { session } = await signIn(env);
    const soon = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${session}` }), { now: new Date(NOW.getTime() + 60000) });
    assert.equal(soon.cookie, null);
    const later = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${session}` }), { now: new Date(NOW.getTime() + SESSION_TOUCH_MS) });
    assert.equal(cookieToken(later.cookie), session);
    assert.match(later.cookie, /Max-Age=2592000/);
  });
});

describe("POST /api/auth/logout-all", { skip }, () => {
  const live = (env, userEmail) =>
    env.DB.sqlite
      .prepare("SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ? AND s.revoked_at IS NULL")
      .get(userEmail).n;
  const signedIn = async (env, session, now = NOW) => {
    const { res, body } = await call(env, get("/api/me", { Cookie: `${SESSION_COOKIE}=${session}` }), { now });
    assert.equal(res.status, 200);
    return body.user !== null;
  };
  const logoutAll = (session, headers = {}) =>
    post("/api/auth/logout-all", {}, { headers: session ? { Cookie: `${SESSION_COOKIE}=${session}`, ...headers } : headers });

  it("ends every session of the signed-in user, clears the cookie, and leaves other users alone", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const phone = (await signIn(env)).session;
    const laptop = (await signIn(env)).session;
    const other = (await signIn(env, "other@example.com")).session;
    assert.notEqual(phone, laptop);
    assert.equal(live(env, "rider@example.com"), 2);

    const out = await call(env, logoutAll(phone));
    assert.deepEqual([out.res.status, out.body], [204, null]);
    assert.equal(out.cookie, `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`);
    assert.equal(live(env, "rider@example.com"), 0);
    assert.equal(await signedIn(env, phone), false);
    assert.equal(await signedIn(env, laptop), false, "the other device is signed out too");
    assert.equal(await signedIn(env, other), true, "another user's session stays");
    assert.equal(live(env, "other@example.com"), 1);
  });

  it("signed out, or with a dead cookie: still 204 and a cleared cookie, and nothing is ended", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const first = (await signIn(env)).session;
    const later = new Date(NOW.getTime() + SESSION_IDLE_MS - 60000);
    const second = (await signIn(env, "rider@example.com", { now: later })).session;
    const expired = new Date(NOW.getTime() + SESSION_IDLE_MS + 60000); // first is idle-expired, second is live

    for (const [label, request] of [
      ["no cookie", logoutAll(null)],
      ["unknown cookie", logoutAll("z".repeat(43))],
      ["malformed cookie", logoutAll("nope")],
      ["expired cookie", logoutAll(first)],
    ]) {
      const out = await call(env, request, { now: expired });
      assert.equal(out.res.status, 204, label);
      assert.match(out.cookie, /^__Host-bp_session=; Max-Age=0;/, label);
      assert.equal(await signedIn(env, second, expired), true, `${label}: the live session stays`);
    }

    assert.equal((await call(env, post("/api/auth/logout", {}, { headers: { Cookie: `${SESSION_COOKIE}=${second}` } }), { now: expired })).res.status, 204);
    const third = (await signIn(env, "rider@example.com", { now: expired })).session;
    assert.equal((await call(env, logoutAll(second), { now: expired })).res.status, 204, "a signed-out cookie");
    assert.equal(await signedIn(env, third, expired), true, "a revoked cookie ends nothing");
  });

  it("is a same-origin JSON POST: cross-site is 403, a form is 415, GET is 405, and nothing is ended", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { session } = await signIn(env);
    const cross = await call(env, logoutAll(session, { "Sec-Fetch-Site": "cross-site" }));
    assert.deepEqual([cross.res.status, cross.body.error.code, cross.cookie], [403, "cross_origin", null]);
    const form = await call(env, logoutAll(session, { "Content-Type": "application/x-www-form-urlencoded" }));
    assert.deepEqual([form.res.status, form.cookie], [415, null]);
    const read = await call(env, get("/api/auth/logout-all", { Cookie: `${SESSION_COOKIE}=${session}` }));
    assert.deepEqual([read.res.status, read.res.headers.get("Allow")], [405, "POST"]);
    assert.equal(await signedIn(env, session), true);
    assert.equal(live(env, "rider@example.com"), 1);
  });

  it("without the D1 binding: 503 sign_in_unavailable", async (t) => {
    quiet(t);
    const { res, body } = await call({ DEPLOY_ENV: "staging", EMAIL_MODE: "capture" }, logoutAll("z".repeat(43)));
    assert.deepEqual([res.status, body.error.code], [503, "sign_in_unavailable"]);
  });
});

describe("sign-in routes: privacy and separation", { skip }, () => {
  it("every answer, errors included, is no-store, noindex and has no CORS headers", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const requests = [
      get("/api/auth/config"),
      get("/api/me"),
      get("/api/auth/nope"),
      post("/api/auth/start", { email: "a@example.com", turnstileToken: DUMMY }, { headers: { Origin: "https://evil.example" } }),
      post("/api/auth/start", { email: "a@example.com", turnstileToken: DUMMY }),
      post("/api/auth/verify", { token: "x" }),
      post("/api/auth/logout", {}),
      post("/api/auth/logout-all", {}),
    ];
    for (const request of requests) {
      const { res } = await call(env, request);
      assert.equal(res.headers.get("Cache-Control"), "no-store", request.url);
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex", request.url);
      for (const name of res.headers.keys()) assert.ok(!name.startsWith("access-control-"), `${request.url} ${name}`);
    }
  });

  it("a database failure is a private 500 that logs no details", async (t) => {
    const lines = [];
    t.mock.method(console, "error", (line) => lines.push(line));
    const env = stagingEnv();
    env.DB.prepare = () => {
      throw new Error("D1_ERROR: secret detail rider@example.com");
    };
    const { res, body } = await call(env, post("/api/auth/start", { email: "rider@example.com", turnstileToken: DUMMY }));
    assert.deepEqual([res.status, body.error.code, res.headers.get("Cache-Control")], [500, "internal_error", "no-store"]);
    assert.ok(lines.every((line) => !String(line).includes("rider@example.com")));
  });

  it("a session cookie opens nothing in /api/admin, and an Access token opens nothing at /api/me", async (t) => {
    quiet(t);
    const env = stagingEnv({ ...accessEnv });
    const { session } = await signIn(env);
    const admin = await handleAdmin(new Request(`${HOST}/api/admin/whoami`, { headers: { Cookie: `${SESSION_COOKIE}=${session}` } }), env, await accessOptions());
    assert.equal(admin.status, 401);
    const me = await call(env, get("/api/me", { "Cf-Access-Jwt-Assertion": await accessToken() }));
    assert.deepEqual([me.res.status, me.body], [200, { user: null }]);
  });

  it("the deployed Worker answers them, with the site's security headers", async () => {
    const res = await worker.fetch(get("/api/auth/config"), { DEPLOY_ENV: "staging", ASSETS: { fetch: async () => new Response("asset") } }, { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { turnstileSiteKey: "1x00000000000000000000AA" });
    assert.ok(res.headers.get("Content-Security-Policy"));
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  });

  it("the router sends /api/auth/* and /api/me to the sign-in handler, and nothing else", async () => {
    const seen = [];
    const handlers = {
      submissions: async () => new Response("s"),
      auth: async (req) => (seen.push(new URL(req.url).pathname), new Response("a")),
      admin: async () => new Response("admin"),
    };
    for (const p of ["/api/auth/start", "/api/auth/verify", "/api/auth/logout", "/api/auth/logout-all", "/api/auth/config", "/api/me", "/api/auth/x"]) {
      await routeRequest(new Request(`${HOST}${p}`), { ASSETS: { fetch: async () => new Response("asset") } }, handlers);
    }
    assert.deepEqual(seen, ["/api/auth/start", "/api/auth/verify", "/api/auth/logout", "/api/auth/logout-all", "/api/auth/config", "/api/me", "/api/auth/x"]);
    for (const p of ["/api/me/x", "/api/authx", "/api/auth", "/auth/verify"]) assert.equal(isAuthApiPath(p), false, p);
  });
});

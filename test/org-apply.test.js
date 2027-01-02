// Organizer applications (Phase 3, slice 2, PR A): the form rules, POST /api/org/apply,
// GET /api/org, and org on GET /api/me.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SESSION_COOKIE, SESSION_TOUCH_MS, handleAuth, isAuthApiPath } from "../worker/auth/index.js";
import { TURNSTILE_VERIFY_URL } from "../worker/auth/turnstile.js";
import { APPLICATION_LIMITS, ORG_LOG_ACTIONS, applyForOrg, logStatement, readApplication } from "../worker/orgs/index.js";
import { routeRequest } from "../worker/router.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const skip = !hasSqlite && "node:sqlite is not available";
const HOST = "https://board.example";
const NOW = new Date("2027-03-01T12:00:00.000Z");
const DUMMY = "XXXX.DUMMY.TOKEN.XXXX";
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const testPass = () => json(200, { success: true, hostname: "example.com", "error-codes": [] });

function network(answers = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const answer = answers[url] ?? (url === TURNSTILE_VERIFY_URL ? testPass : null);
    if (!answer) throw new Error(`unexpected fetch ${url}`);
    return answer(init);
  };
  return { fetch, calls };
}

const stagingEnv = (extra = {}) => ({ DB: createD1({ schemaOnly: true }), DEPLOY_ENV: "staging", EMAIL_MODE: "capture", ...extra });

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

const sqlite = (env) => env.DB.sqlite;
const rows = (env, sql, ...args) => sqlite(env).prepare(sql).all(...args).map((r) => ({ ...r }));
const quiet = (t) => {
  for (const level of ["log", "error"]) t.mock.method(console, level, () => {});
};

async function signIn(env, email = "rider@example.com", { now = NOW } = {}) {
  await call(env, post("/api/auth/start", { email, turnstileToken: DUMMY }), { now });
  const [row] = rows(env, "SELECT text_body FROM email_outbox ORDER BY id DESC LIMIT 1");
  const token = /#t=([A-Za-z0-9_-]{43})\b/.exec(row.text_body)[1];
  const verified = await call(env, post("/api/auth/verify", { token }), { now });
  const session = new RegExp(`${SESSION_COOKIE}=([A-Za-z0-9_-]{43});`).exec(verified.cookie)[1];
  return { session, userId: verified.body.user.id, cookie: `${SESSION_COOKIE}=${session}` };
}

const ORG_FORM = Object.freeze({
  kind: "org",
  name: "Midwest Crit Series",
  website: "https://midwestcrit.example.org",
  contactEmail: "Races@MidwestCrit.example.org",
  sanctioningBody: "USA Cycling",
  sanctioningId: "2027-123",
  note: "We run six crits a summer.\nSee our site.",
  turnstileToken: DUMMY,
});
const SOLO_FORM = Object.freeze({ kind: "solo", contactEmail: "rider@example.com", turnstileToken: DUMMY });

const apply = (cookie, form = ORG_FORM, headers = {}) => post("/api/org/apply", form, { headers: { Cookie: cookie, ...headers } });

describe("readApplication: the apply form's rules", () => {
  it("a named org: trimmed, the email normalized, blanks null, a bare host gets https://", () => {
    const { value } = readApplication({ ...ORG_FORM, name: "  Midwest Crit Series ", website: "midwestcrit.example.org/races", sanctioningId: "  " });
    assert.deepEqual(value, {
      solo: false,
      name: "Midwest Crit Series",
      website: "https://midwestcrit.example.org/races",
      contactEmail: "races@midwestcrit.example.org",
      sanctioningBody: "USA Cycling",
      sanctioningId: null,
      note: "We run six crits a summer.\nSee our site.",
    });
    assert.equal(readApplication({ ...ORG_FORM, website: "HTTP://Example.ORG" }).value.website, "http://example.org/");
  });

  it("solo: no name (one sent is ignored), website optional but still checked", () => {
    assert.deepEqual(readApplication({ ...SOLO_FORM, name: "Ignored" }).value, {
      solo: true,
      name: null,
      website: null,
      contactEmail: "rider@example.com",
      sanctioningBody: null,
      sanctioningId: null,
      note: null,
    });
    assert.equal(readApplication({ ...SOLO_FORM, website: "rider.example.net" }).value.website, "https://rider.example.net/");
    assert.deepEqual(readApplication({ ...SOLO_FORM, website: "nope" }).fields, { website: "Enter a web address, like https://example.org." });
  });

  it("an org needs its name, website and a contact email; kind must be org or solo", () => {
    assert.deepEqual(Object.keys(readApplication({ kind: "org" }).fields).sort(), ["contactEmail", "name", "website"]);
    assert.deepEqual(Object.keys(readApplication({ kind: "org", name: " ", website: "", contactEmail: "" }).fields).sort(), ["contactEmail", "name", "website"]);
    for (const kind of [undefined, "", "Org", "team", 1]) assert.ok(readApplication({ ...ORG_FORM, kind }).fields.kind, String(kind));
    assert.equal(readApplication({ ...ORG_FORM, contactEmail: "not an email" }).fields.contactEmail, "Enter a valid email address.");
  });

  it("the website must be a public http(s) address", () => {
    for (const website of [
      "ftp://example.org",
      "javascript:alert(1)",
      "data:text/html,hi",
      "http://localhost",
      "https://user:pw@example.org",
      "https://.example.org",
      "https://example.org.",
      "not a url",
      "https://exa mple.org",
      "mailto:a@example.org",
    ]) {
      assert.ok(readApplication({ ...ORG_FORM, website }).fields?.website, website);
    }
    const long = `https://example.org/${"a".repeat(APPLICATION_LIMITS.website)}`;
    assert.equal(readApplication({ ...ORG_FORM, website: long }).fields.website, "Use at most 500 characters.");
  });

  it("lengths count characters, as SQLite does: 120 emoji fit a name, 121 don't; the note takes 600", () => {
    assert.equal(readApplication({ ...ORG_FORM, name: "🚲".repeat(120) }).value.name.length, 240);
    assert.equal(readApplication({ ...ORG_FORM, name: "🚲".repeat(121) }).fields.name, "Use at most 120 characters.");
    assert.ok(readApplication({ ...ORG_FORM, note: "n".repeat(600) }).value);
    assert.equal(readApplication({ ...ORG_FORM, note: "n".repeat(601) }).fields.note, "Use at most 600 characters.");
    assert.equal(readApplication({ ...ORG_FORM, sanctioningBody: "b".repeat(121) }).fields.sanctioningBody, "Use at most 120 characters.");
    assert.equal(readApplication({ ...ORG_FORM, sanctioningId: "i".repeat(81) }).fields.sanctioningId, "Use at most 80 characters.");
  });

  it("one-line fields refuse control characters; the note keeps newlines and tabs (CRLF becomes LF)", () => {
    assert.ok(readApplication({ ...ORG_FORM, name: "Two\nLines" }).fields.name);
    assert.ok(readApplication({ ...ORG_FORM, sanctioningId: "a\u0000b" }).fields.sanctioningId);
    assert.equal(readApplication({ ...ORG_FORM, note: "a\r\nb\tc\rd" }).value.note, "a\nb\tc\nd");
    assert.ok(readApplication({ ...ORG_FORM, note: "bell\u0007" }).fields.note);
  });

  it("non-string values are field errors, not crashes", () => {
    const { fields } = readApplication({ kind: "org", name: 5, website: ["x"], contactEmail: {}, note: true, sanctioningBody: 1 });
    assert.deepEqual(Object.keys(fields).sort(), ["contactEmail", "name", "note", "sanctioningBody", "website"]);
    assert.ok(readApplication(null).fields.kind);
  });
});

describe("POST /api/org/apply and GET /api/org", { skip }, () => {
  it("signed out: both are 401 and nothing is written", async (t) => {
    quiet(t);
    const env = stagingEnv();
    for (const request of [get("/api/org"), post("/api/org/apply", ORG_FORM), apply(`${SESSION_COOKIE}=${"z".repeat(43)}`)]) {
      const { res, body } = await call(env, request);
      assert.deepEqual([res.status, body.error.code], [401, "unauthorized"], request.url);
    }
    assert.equal(rows(env, "SELECT * FROM organizations").length, 0);
  });

  it("applies: 201 with the org, one owner membership, an org_log entry, and /api/me shows the org", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie, userId } = await signIn(env);
    assert.deepEqual((await call(env, get("/api/org", { Cookie: cookie }))).body, { org: null });

    const net = network();
    const { res, body } = await call(env, apply(cookie), { net });
    assert.equal(res.status, 201);
    assert.match(body.org.id, /^org-[0-9a-f]{32}$/);
    assert.deepEqual({ ...body.org, id: "ID" }, {
      id: "ID",
      kind: "org",
      name: "Midwest Crit Series",
      solo: false,
      website: "https://midwestcrit.example.org/",
      contactEmail: "races@midwestcrit.example.org",
      sanctioningBody: "USA Cycling",
      sanctioningId: "2027-123",
      note: "We run six crits a summer.\nSee our site.",
      status: "applied",
      statusReason: null,
      role: "owner",
      appliedAt: NOW.toISOString(),
      reviewedAt: null,
    });
    assert.equal(net.calls.filter((c) => c.url === TURNSTILE_VERIFY_URL).length, 1);
    assert.equal(net.calls[0].init.body.get("response"), DUMMY);

    assert.deepEqual((await call(env, get("/api/org", { Cookie: cookie }))).body, body);
    const me = await call(env, get("/api/me", { Cookie: cookie }));
    assert.deepEqual(me.body.org, { id: body.org.id, name: "Midwest Crit Series", solo: false, role: "owner", status: "applied" });

    const [member] = rows(env, "SELECT org_id, user_id, role, invited_by, removed_at FROM organization_members");
    assert.deepEqual(member, { org_id: body.org.id, user_id: userId, role: "owner", invited_by: null, removed_at: null });
    const [org] = rows(env, "SELECT revision, created_at, applied_at, updated_at FROM organizations");
    assert.deepEqual(org, { revision: 1, created_at: NOW.toISOString(), applied_at: NOW.toISOString(), updated_at: NOW.toISOString() });
    const [log] = rows(env, "SELECT org_id, actor, action, detail_json, created_at FROM org_log");
    assert.deepEqual({ ...log, detail_json: JSON.parse(log.detail_json) }, {
      org_id: body.org.id,
      actor: `user:${userId}`,
      action: "applied",
      detail_json: {
        kind: "org",
        name: "Midwest Crit Series",
        website: "https://midwestcrit.example.org/",
        contactEmail: "races@midwestcrit.example.org",
        sanctioningBody: "USA Cycling",
        sanctioningId: "2027-123",
        note: "We run six crits a summer.\nSee our site.",
      },
      created_at: NOW.toISOString(),
    });
  });

  it("solo: the org has no name and solo true, in /api/org and /api/me", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const { res, body } = await call(env, apply(cookie, { ...SOLO_FORM, name: "Hidden" }));
    assert.equal(res.status, 201);
    assert.deepEqual([body.org.kind, body.org.name, body.org.solo, body.org.website], ["solo", null, true, null]);
    const me = await call(env, get("/api/me", { Cookie: cookie }));
    assert.deepEqual({ ...me.body.org, id: "ID" }, { id: "ID", name: null, solo: true, role: "owner", status: "applied" });
  });

  it("while applied, approved or suspended: 409 already_member with the org, and nothing changes", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const first = await call(env, apply(cookie));
    for (const status of ["applied", "approved", "suspended"]) {
      sqlite(env).prepare("UPDATE organizations SET status = ?, status_reason = ?").run(status, status === "suspended" ? "Duplicate listings" : null);
      const { res, body } = await call(env, apply(cookie, SOLO_FORM));
      assert.deepEqual([res.status, body.error.code, body.error.detail.org.id, body.error.detail.org.status], [409, "already_member", first.body.org.id, status], status);
    }
    assert.equal(rows(env, "SELECT * FROM organizations").length, 1);
    assert.equal(rows(env, "SELECT * FROM organizations")[0].solo, 0);
    assert.equal(rows(env, "SELECT * FROM org_log").length, 1);
  });

  it("the admin's reason shows for rejected and suspended orgs only", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    await call(env, apply(cookie));
    for (const [status, shown] of [["rejected", "Website doesn't match"], ["suspended", "Website doesn't match"], ["approved", null], ["applied", null]]) {
      sqlite(env).prepare("UPDATE organizations SET status = ?, status_reason = 'Website doesn''t match', reviewed_at = ?").run(status, NOW.toISOString());
      const { body } = await call(env, get("/api/org", { Cookie: cookie }));
      assert.deepEqual([body.org.status, body.org.statusReason, body.org.reviewedAt], [status, shown, NOW.toISOString()], status);
    }
  });

  it("re-applies after a rejection: the same row goes back to applied, and org_log keeps both applications", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie, userId } = await signIn(env);
    const first = await call(env, apply(cookie));
    sqlite(env)
      .prepare("UPDATE organizations SET status = 'rejected', status_reason = 'Website doesn''t match', reviewed_by = 'admin:someone', reviewed_at = ?, revision = revision + 1")
      .run(NOW.toISOString());

    const later = new Date(NOW.getTime() + 2 * 86400000);
    const { res, body } = await call(env, apply(cookie, { ...SOLO_FORM, website: "rider.example.net", note: "Just my own races now." }), { now: later });
    assert.equal(res.status, 200);
    assert.equal(body.org.id, first.body.org.id);
    assert.deepEqual(
      [body.org.status, body.org.kind, body.org.name, body.org.website, body.org.statusReason, body.org.reviewedAt, body.org.appliedAt],
      ["applied", "solo", null, "https://rider.example.net/", null, null, later.toISOString()]
    );
    const [org] = rows(env, "SELECT status_reason, reviewed_by, reviewed_at, revision, created_at, sanctioning_body FROM organizations");
    assert.deepEqual(org, { status_reason: null, reviewed_by: null, reviewed_at: null, revision: 3, created_at: NOW.toISOString(), sanctioning_body: null });
    const log = rows(env, "SELECT actor, action, detail_json FROM org_log ORDER BY id");
    assert.deepEqual(log.map((r) => [r.actor, r.action]), [[`user:${userId}`, "applied"], [`user:${userId}`, "reapplied"]]);
    assert.equal(JSON.parse(log[0].detail_json).name, "Midwest Crit Series", "the first application is kept");
    assert.equal(JSON.parse(log[1].detail_json).note, "Just my own races now.");
    assert.equal(rows(env, "SELECT * FROM organization_members").length, 1);
  });

  it("only the owner re-applies: staff of a rejected org get 403 not_owner", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const owner = await signIn(env);
    const staff = await signIn(env, "staff@example.com");
    const { body } = await call(env, apply(owner.cookie));
    sqlite(env)
      .prepare("INSERT INTO organization_members (org_id, user_id, role, invited_by, invited_at, accepted_at) VALUES (?, ?, 'staff', ?, ?, ?)")
      .run(body.org.id, staff.userId, owner.userId, NOW.toISOString(), NOW.toISOString());
    sqlite(env).prepare("UPDATE organizations SET status = 'rejected'").run();
    const res = await call(env, apply(staff.cookie));
    assert.deepEqual([res.res.status, res.body.error.code], [403, "not_owner"]);
    assert.equal(rows(env, "SELECT status FROM organizations")[0].status, "rejected");
  });

  it("a removed membership doesn't count: the user can apply for a new org", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const first = await call(env, apply(cookie));
    sqlite(env).prepare("UPDATE organization_members SET removed_at = ?").run(NOW.toISOString());
    assert.deepEqual((await call(env, get("/api/org", { Cookie: cookie }))).body, { org: null });
    const second = await call(env, apply(cookie, SOLO_FORM));
    assert.equal(second.res.status, 201);
    assert.notEqual(second.body.org.id, first.body.org.id);
  });

  it("a form with mistakes: 400 invalid_application with every field, before Turnstile or the daily count", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const net = network();
    const { res, body } = await call(env, apply(cookie, { kind: "org", name: "", website: "localhost", contactEmail: "x", turnstileToken: DUMMY }), { net });
    assert.equal(res.status, 400);
    assert.equal(body.error.code, "invalid_application");
    assert.deepEqual(body.error.detail.fields, {
      name: "Enter the organization's name.",
      website: "Enter a web address, like https://example.org.",
      contactEmail: "Enter a valid email address.",
    });
    assert.equal(body.error.message, "Enter the organization's name.");
    assert.equal(net.calls.length, 0, "the Turnstile token isn't spent");
    assert.equal(rows(env, "SELECT * FROM auth_attempts WHERE key LIKE 'apply_user:%'").length, 0);
  });

  it("Turnstile: missing or refused is 400 turnstile_failed; a real secret needs action apply; unconfigured is 503", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const missing = await call(env, apply(cookie, { ...ORG_FORM, turnstileToken: undefined }));
    assert.deepEqual([missing.res.status, missing.body.error.code], [400, "turnstile_failed"]);
    const no = network({ [TURNSTILE_VERIFY_URL]: () => json(200, { success: false, "error-codes": ["invalid-input-response"] }) });
    const refused = await call(env, apply(cookie), { net: no });
    assert.deepEqual([refused.res.status, refused.body.error.code], [400, "turnstile_failed"]);

    const real = { TURNSTILE_SITE_KEY: "0x4real", TURNSTILE_SECRET: "0x4secret" };
    Object.assign(env, real);
    const signInAction = network({ [TURNSTILE_VERIFY_URL]: () => json(200, { success: true, action: "sign_in", hostname: "board.example" }) });
    assert.equal((await call(env, apply(cookie), { net: signInAction })).body.error.code, "turnstile_failed", "a sign-in token can't apply");
    const applyAction = network({ [TURNSTILE_VERIFY_URL]: () => json(200, { success: true, action: "apply", hostname: "board.example" }) });
    assert.equal((await call(env, apply(cookie), { net: applyAction })).res.status, 201);

    // Production without the real Turnstile keys: applying is off, whatever the form.
    const bare = stagingEnv({ DEPLOY_ENV: "production" });
    const staged = await signInDirect(bare);
    const unconfigured = await call(bare, apply(staged));
    assert.deepEqual([unconfigured.res.status, unconfigured.body.error.code], [503, "apply_unavailable"]);
  });

  it("5 applications a day per user, counted after Turnstile (409s count too); the 6th is 429 until the UTC day ends", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await call(env, apply(cookie))).res.status);
    assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
    const sixth = await call(env, apply(cookie));
    assert.deepEqual([sixth.res.status, sixth.body.error.code, sixth.res.headers.get("Retry-After")], [429, "rate_limited", String(12 * 3600)]);
    const tomorrow = new Date("2027-03-02T00:00:01.000Z");
    const next = await call(env, apply(cookie), { now: tomorrow });
    assert.equal(next.res.status, 409, "a new day, a new count (and still already a member)");
    const other = await signIn(env, "other@example.com");
    assert.equal((await call(env, apply(other.cookie, SOLO_FORM))).res.status, 201, "each user has their own count");
  });

  it("two applies at once make one org; two re-applies at once change it once", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { userId } = await signIn(env);
    const a = readApplication(ORG_FORM).value;
    const results = await Promise.all([applyForOrg(env.DB, userId, a, { now: NOW }), applyForOrg(env.DB, userId, a, { now: NOW })]);
    assert.deepEqual(results.map((r) => r.outcome ?? r.error).sort(), ["already_member", "applied"]);
    assert.equal(rows(env, "SELECT * FROM organizations").length, 1);
    assert.equal(rows(env, "SELECT * FROM organization_members").length, 1);
    assert.equal(rows(env, "SELECT * FROM org_log").length, 1);

    sqlite(env).prepare("UPDATE organizations SET status = 'rejected'").run();
    const again = await Promise.all([applyForOrg(env.DB, userId, a, { now: NOW }), applyForOrg(env.DB, userId, a, { now: NOW })]);
    assert.deepEqual(again.map((r) => r.outcome ?? r.error).sort(), ["conflict", "reapplied"]);
    assert.equal(rows(env, "SELECT revision FROM organizations")[0].revision, 2);
    assert.deepEqual(rows(env, "SELECT action FROM org_log ORDER BY id").map((r) => r.action), ["applied", "reapplied"]);
  });

  it("a conflict answers 409 conflict", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    await call(env, apply(cookie));
    sqlite(env).prepare("UPDATE organizations SET status = 'rejected'").run();
    // Another request re-applies between this one's read and its write.
    const batch = env.DB.batch;
    env.DB.batch = async (list) => {
      sqlite(env).prepare("UPDATE organizations SET revision = revision + 1").run();
      return batch(list);
    };
    const { res, body } = await call(env, apply(cookie));
    assert.deepEqual([res.status, body.error.code], [409, "conflict"]);
    assert.equal(rows(env, "SELECT status FROM organizations")[0].status, "rejected");
 
    // An admin approves between the read and the write: the write needs the row still rejected,
    // even if its revision didn't move.
    env.DB.batch = async (list) => {
      sqlite(env).prepare("UPDATE organizations SET status = 'approved'").run();
      return batch(list);
    };
    const approved = await call(env, apply(cookie));
    assert.deepEqual([approved.res.status, approved.body.error.code], [409, "conflict"]);
    assert.equal(rows(env, "SELECT status FROM organizations")[0].status, "approved");
    assert.deepEqual(rows(env, "SELECT action FROM org_log").map((r) => r.action), ["applied"]);
  });

  it("the gate: cross-site 403, form 415, wrong method 405, unknown path 404, too large 413, no D1 503", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const expect = async (request, status, code, e = env) => {
      const { res, body } = await call(e, request);
      assert.deepEqual([res.status, body?.error?.code], [status, code], `${request.method} ${request.url}`);
    };
    await expect(apply(cookie, ORG_FORM, { "Sec-Fetch-Site": "cross-site" }), 403, "cross_origin");
    await expect(apply(cookie, ORG_FORM, { "Content-Type": "application/x-www-form-urlencoded" }), 415, "unsupported_media_type");
    await expect(get("/api/org/apply", { Cookie: cookie }), 405, "method_not_allowed");
    await expect(post("/api/org", {}, { headers: { Cookie: cookie } }), 405, "method_not_allowed");
    await expect(get("/api/org/members", { Cookie: cookie }), 404, "not_found");
    await expect(post("/api/org/apply", null, { headers: { Cookie: cookie }, raw: JSON.stringify({ ...ORG_FORM, note: "n".repeat(9000) }) }), 413, "too_large");
    await expect(post("/api/org/apply", null, { headers: { Cookie: cookie }, raw: "[1]" }), 400, "invalid_body");
    const noDb = { DEPLOY_ENV: "staging", EMAIL_MODE: "capture" };
    await expect(get("/api/org", { Cookie: cookie }), 503, "apply_unavailable", noDb);
    await expect(apply(cookie), 503, "apply_unavailable", noDb);
    assert.equal(rows(env, "SELECT * FROM organizations").length, 0);
  });

  it("600 four-byte characters in the note fit under the body limit", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    const { res, body } = await call(env, apply(cookie, { ...ORG_FORM, note: "🚲".repeat(600), turnstileToken: "t".repeat(2048) }));
    assert.equal(res.status, 201);
    assert.equal([...body.org.note].length, 600);
  });

  it("GET /api/org after a day re-sends the cookie with the pushed expiry", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie, session } = await signIn(env);
    const later = await call(env, get("/api/org", { Cookie: cookie }), { now: new Date(NOW.getTime() + SESSION_TOUCH_MS) });
    assert.match(later.cookie, new RegExp(`^${SESSION_COOKIE}=${session};.*Max-Age=2592000`));
    assert.equal((await call(env, get("/api/org", { Cookie: cookie }), { now: new Date(NOW.getTime() + SESSION_TOUCH_MS + 60000) })).cookie, null);
  });

  it("answers are private and go through the sign-in handler", async (t) => {
    quiet(t);
    const env = stagingEnv();
    const { cookie } = await signIn(env);
    for (const request of [get("/api/org", { Cookie: cookie }), get("/api/org"), apply(cookie), apply(cookie), post("/api/org/apply", {})]) {
      const { res } = await call(env, request);
      assert.equal(res.headers.get("Cache-Control"), "no-store", request.url);
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex", request.url);
      for (const name of res.headers.keys()) assert.ok(!name.startsWith("access-control-"), name);
    }
    const seen = [];
    const handlers = { submissions: async () => new Response("s"), auth: async (req) => (seen.push(new URL(req.url).pathname), new Response("a")) };
    for (const p of ["/api/org", "/api/org/apply", "/api/org/x"]) await routeRequest(new Request(`${HOST}${p}`), { ASSETS: { fetch: async () => new Response("asset") } }, handlers);
    assert.deepEqual(seen, ["/api/org", "/api/org/apply", "/api/org/x"]);
    for (const p of ["/api/orgx", "/api/organizations", "/org", "/api/or"]) assert.equal(isAuthApiPath(p), false, p);
  });
});

describe("migration 0008 and org_log", { skip }, () => {
  it("application_note is at most 600 characters, detail_json must be JSON, and org_log takes only known actions", async () => {
    const db = createD1({ schemaOnly: true });
    const stamp = NOW.toISOString();
    const insert = (note) =>
      db.sqlite
        .prepare("INSERT INTO organizations (id, solo, status, created_at, updated_at, application_note) VALUES (?, 1, 'applied', ?, ?, ?)")
        .run(`org-${"0".repeat(31)}${note.length % 10}`, stamp, stamp, note);
    insert("n".repeat(600));
    assert.throws(() => insert("n".repeat(601)), /CHECK/);
    const orgId = `org-${"0".repeat(32)}`;
    assert.throws(() => db.sqlite.prepare("INSERT INTO org_log (org_id, actor, action, detail_json, created_at) VALUES (?, 'x', 'applied', '{oops', ?)").run(orgId, stamp), /CHECK/);
    assert.deepEqual([...ORG_LOG_ACTIONS], ["applied", "reapplied"]);
    assert.throws(() => logStatement(db, orgId, "user:x", "deleted", null, stamp), /Unknown org_log action/);
  });
});

// A session straight in D1, for envs where the sign-in routes themselves are off (no Turnstile).
async function signInDirect(env) {
  const { signInUser, createSession } = await import("../worker/auth/index.js");
  const user = await signInUser(env.DB, "solo@example.com", { now: NOW });
  const { token } = await createSession(env.DB, { userId: user.id, now: NOW });
  return `${SESSION_COOKIE}=${token}`;
}

// Admin queue PR 2b: the moderation calls for a signed-in admin (/api/admin/pending and
// /api/admin/events/:id/{publish,reject,unpublish}), and the Bearer API left as it was.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleAdmin } from "../worker/admin/index.js";
import { ADMIN_WEB_VERSION, handleAdminModeration, handleModeration } from "../worker/moderation/index.js";
import { handleHistory } from "../worker/admin/history.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { insertEvent } from "./fakes/events.js";
import { ADMIN_EMAIL, accessEnv, accessOptions, accessToken } from "./helpers/access.js";

const skip = !hasSqlite && "node:sqlite is not available";
const HOST = "https://board.example";
const ACTOR = `admin:${ADMIN_EMAIL}`;
let keySeq = 0;

async function setup() {
  const db = createD1({ schemaOnly: true });
  await insertEvent(db, { id: "evt-p1", name: "Pending One", status: "pending", source: "submission", event_date: "2027-05-01", end_date: "2027-05-02", registration_deadline: "2027-04-01", created_at: "2027-01-01T00:00:00.000Z" });
  await insertEvent(db, { id: "evt-p2", name: "Pending Two", status: "pending", source: "submission", event_date: "2027-05-03", registration_deadline: "2027-04-01", created_at: "2027-01-02T00:00:00.000Z" });
  await insertEvent(db, { id: "evt-live", name: "Live One", status: "published", event_date: "2027-06-01", registration_deadline: "2027-05-01" });
  const env = { DB: db, ...accessEnv, MODERATION_ADMIN_TOKEN: "admin-secret", MODERATION_TOKEN: "bot-secret", BOT_PUBLISH_ENABLED: "false" };
  return { db, env };
}

const row = (db, id) => ({ ...db.sqlite.prepare("SELECT * FROM events WHERE id = ?").get(id) });
const logs = (db) => db.sqlite.prepare("SELECT * FROM moderation_log ORDER BY id").all().map((r) => ({ ...r }));

async function admin(env, path, { method = "GET", body, key = `k${++keySeq}`, headers = {} } = {}) {
  const h = { "Cf-Access-Jwt-Assertion": await accessToken(), ...headers };
  if (method !== "GET") {
    h.Origin ??= HOST;
    h["Content-Type"] ??= "application/json";
    if (key !== null) h["Idempotency-Key"] = key;
  }
  const request = new Request(`${HOST}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handleAdmin(request, env, await accessOptions());
  return { res, body: await res.clone().json().catch(() => null) };
}

describe("admin moderation wrappers", { skip }, () => {
  it("GET /api/admin/pending lists the queue oldest first, endDate included, logged as admin:<email>", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const { res, body } = await admin(env, "/api/admin/pending");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.deepEqual(body.items.map((e) => [e.id, e.endDate, e.revision]), [["evt-p1", "2027-05-02", 1], ["evt-p2", null, 1]]);
    assert.equal(body.nextCursor, null);
    const [log] = logs(db);
    assert.deepEqual([log.actor, log.action, log.result_status], [ACTOR, "list_pending", 200]);
  });

  it("publish needs only expectedRevision: decision approve and actor.version are filled in", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const { res, body } = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1, actor: { version: "spoofed" } } });
    assert.equal(res.status, 200);
    assert.equal(body.event.status, "published");
    assert.equal(body.event.publishedBy, ACTOR);
    const stored = row(db, "evt-p1");
    assert.deepEqual([stored.status, stored.published_by], ["published", ACTOR]);
    const log = logs(db).at(-1);
    assert.deepEqual([log.actor, log.action, log.decision, log.actor_version, log.result_status], [ACTOR, "publish", "approve", ADMIN_WEB_VERSION, 200]);
  });

  it("an admin can't publish as the bot (decision auto_post is refused)", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const { res, body } = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1, decision: "auto_post" } });
    assert.equal(res.status, 403);
    assert.equal(body.error.code, "forbidden");
  });

  it("reject needs reasonCodes and a publicSummary, and records them", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const bad = await admin(env, "/api/admin/events/evt-p2/reject", { method: "POST", body: { expectedRevision: 1, reasonCodes: ["spam"] } });
    assert.equal(bad.res.status, 400);
    const { res } = await admin(env, "/api/admin/events/evt-p2/reject", { method: "POST", body: { expectedRevision: 1, reasonCodes: ["spam"], publicSummary: "Spam." } });
    assert.equal(res.status, 200);
    assert.equal(row(db, "evt-p2").status, "rejected");
    const log = logs(db).at(-1);
    assert.deepEqual([log.actor, log.action, log.reason_codes_json, log.public_summary], [ACTOR, "reject", '["spam"]', "Spam."]);
  });

  it("reject takes the duplicate and other codes, and stores them as sent", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const { res } = await admin(env, "/api/admin/events/evt-p2/reject", {
      method: "POST",
      body: { expectedRevision: 1, reasonCodes: ["duplicate", "other"], publicSummary: "Already listed." },
    });
    assert.equal(res.status, 200);
    assert.equal(logs(db).at(-1).reason_codes_json, '["duplicate","other"]');
    const unknown = await admin(env, "/api/admin/events/evt-p1/reject", {
      method: "POST",
      body: { expectedRevision: 1, reasonCodes: ["nope"], publicSummary: "x" },
    });
    assert.equal(unknown.res.status, 400);
    assert.equal(unknown.body.error.code, "invalid_body");
  });

  it("unpublish needs a publicSummary and works on published events only", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    assert.equal((await admin(env, "/api/admin/events/evt-live/unpublish", { method: "POST", body: { expectedRevision: 1 } })).res.status, 400);
    const pending = await admin(env, "/api/admin/events/evt-p1/unpublish", { method: "POST", body: { expectedRevision: 1, publicSummary: "Wrong." } });
    assert.equal(pending.res.status, 409);
    assert.equal(pending.body.error.code, "not_pending");
    const { res } = await admin(env, "/api/admin/events/evt-live/unpublish", { method: "POST", body: { expectedRevision: 1, publicSummary: "Cancelled by the organizer." } });
    assert.equal(res.status, 200);
    assert.equal(row(db, "evt-live").status, "cancelled");
  });

  it("the core's checks apply: 412 revision_mismatch, 422 invalid_submission on publish, 404", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const stale = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 5 } });
    assert.equal(stale.res.status, 412);
    db.sqlite.exec("UPDATE events SET category = 'Underwater Hockey' WHERE id = 'evt-p2'");
    const invalid = await admin(env, "/api/admin/events/evt-p2/publish", { method: "POST", body: { expectedRevision: 1 } });
    assert.equal(invalid.res.status, 422);
    assert.equal(invalid.body.error.code, "invalid_submission");
    assert.equal((await admin(env, "/api/admin/events/evt-none/publish", { method: "POST", body: { expectedRevision: 1 } })).res.status, 404);
  });

  it("Idempotency-Key replays are per admin, separate from the Bearer admin token's keys", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const first = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 }, key: "shared" });
    const again = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 }, key: "shared" });
    assert.equal(again.res.status, 200);
    assert.equal(again.res.headers.get("Idempotent-Replayed"), "true");
    assert.deepEqual(again.body, first.body);
    // The same key under the Bearer admin token is a different actor: not a replay of the above.
    const bearer = await handleModeration(
      new Request(`${HOST}/api/moderation/evt-p2/publish`, {
        method: "POST",
        headers: { Authorization: "Bearer admin-secret", "Idempotency-Key": "shared", "Content-Type": "application/json" },
        body: JSON.stringify({ actor: { version: "curl" }, decision: "approve", expectedRevision: 1 }),
      }),
      env
    );
    assert.equal(bearer.status, 200);
    assert.equal(bearer.headers.get("Idempotent-Replayed"), null);
    assert.equal(row(db, "evt-p2").published_by, "admin:owner");
  });

  it("the rate limiter buckets by admin:<email>", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const seen = [];
    env.MODERATION_RATE_LIMITER = { limit: async ({ key }) => (seen.push(key), { success: false }) };
    const { res } = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 } });
    assert.equal(res.status, 429);
    assert.deepEqual(seen, [ACTOR]);
  });

  it("gate: 415 without JSON, 403 cross-origin, 405 wrong method, 404 for flag, 401 signed out", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    const form = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 }, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    assert.equal(form.res.status, 415);
    const cross = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 }, headers: { Origin: "https://evil.example" } });
    assert.equal(cross.res.status, 403);
    assert.equal((await admin(env, "/api/admin/events/evt-p1/publish")).res.status, 405);
    assert.equal((await admin(env, "/api/admin/pending", { method: "POST", body: {} })).res.status, 405);
    assert.equal((await admin(env, "/api/admin/events/evt-p1/flag", { method: "POST", body: { expectedRevision: 1 } })).res.status, 404);
    const anon = await handleAdmin(new Request(`${HOST}/api/admin/pending`), env, await accessOptions());
    assert.equal(anon.status, 401);
    assert.equal(row(db, "evt-p1").status, "pending");
    // None of the refused gate calls reached the moderation log.
    assert.deepEqual(logs(db).map((l) => l.result_status), []);
  });

  it("whoami lists the reject reason codes for the page", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const { body } = await admin(env, "/api/admin/whoami");
    assert.deepEqual(body, { email: ADMIN_EMAIL, rejectReasonCodes: ["spam", "off_topic", "profanity", "inappropriate", "duplicate", "other"] });
  });

  it("duplicates[] carry the other event's name and eventDate, in the list and in the publish 409", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    // A stored key from an older normalization lets two live rows share a name (see duplicatesFor).
    await insertEvent(db, { id: "evt-twin", name: "pending one", name_key: "legacy-key", status: "published", event_date: "2027-05-01", registration_deadline: "2027-04-01" });
    const expected = [{ id: "evt-twin", status: "published", match: "name", name: "pending one", eventDate: "2027-05-01" }];
    const list = await admin(env, "/api/admin/pending");
    assert.deepEqual(list.body.items.find((e) => e.id === "evt-p1").duplicates, expected);
    const publish = await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 } });
    assert.equal(publish.res.status, 409);
    assert.deepEqual(publish.body.error.detail.duplicates, expected);
  });

  it("history shows the admin's actions by email next to Bearer-token actions", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    await admin(env, "/api/admin/events/evt-p1/publish", { method: "POST", body: { expectedRevision: 1 } });
    await handleModeration(
      new Request(`${HOST}/api/moderation/evt-p2/reject`, {
        method: "POST",
        headers: { Authorization: "Bearer admin-secret", "Idempotency-Key": "r", "Content-Type": "application/json" },
        body: JSON.stringify({ actor: { version: "curl" }, expectedRevision: 1, reasonCodes: ["spam"], publicSummary: "Spam." }),
      }),
      env
    );
    const res = await handleHistory(new Request(`${HOST}/api/admin/history`), { DB: db });
    const actors = (await res.json()).items.map((i) => [i.action, i.actor]).sort();
    assert.deepEqual(actors, [["publish", ACTOR], ["reject", "admin:owner"]]);
  });
});

describe("the Bearer API is unchanged", { skip }, () => {
  const bearer = (env, path, body, key = `b${++keySeq}`) =>
    handleModeration(
      new Request(`${HOST}${path}`, {
        method: "POST",
        headers: { Authorization: "Bearer admin-secret", "Idempotency-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      env
    );

  it("no defaults: publish without a decision or actor is still 400, and actor.version is stored as sent", async () => {
    const { db, env } = await setup();
    assert.equal((await bearer(env, "/api/moderation/evt-p1/publish", { actor: { version: "curl" }, expectedRevision: 1 })).status, 400);
    assert.equal((await bearer(env, "/api/moderation/evt-p1/publish", { decision: "approve", expectedRevision: 1 })).status, 400);
    const ok = await bearer(env, "/api/moderation/evt-p1/publish", { actor: { version: "curl@2" }, decision: "approve", expectedRevision: 1 });
    assert.equal(ok.status, 200);
    const log = logs(db).at(-1);
    assert.deepEqual([log.actor, log.actor_version], ["admin:owner", "curl@2"]);
  });

  it("duplicates[] keep the short {id, status, match} shape", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db, env } = await setup();
    await insertEvent(db, { id: "evt-twin", name: "pending one", name_key: "legacy-key", status: "published", event_date: "2027-05-01", registration_deadline: "2027-04-01" });
    const short = [{ id: "evt-twin", status: "published", match: "name" }];
    const list = await handleModeration(new Request(`${HOST}/api/moderation/pending`, { headers: { Authorization: "Bearer admin-secret" } }), env);
    assert.deepEqual((await list.json()).items.find((e) => e.id === "evt-p1").duplicates, short);
    const publish = await bearer(env, "/api/moderation/evt-p1/publish", { actor: { version: "curl" }, decision: "approve", expectedRevision: 1 });
    assert.equal(publish.status, 409);
    assert.deepEqual((await publish.json()).error.detail.duplicates, short);
  });

  it("an Access token opens nothing on /api/moderation, and a Bearer token opens nothing on /api/admin", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const jwtOnModeration = await handleModeration(
      new Request(`${HOST}/api/moderation/pending`, { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } }),
      env
    );
    assert.equal(jwtOnModeration.status, 401);
    const bearerOnAdmin = await handleAdmin(new Request(`${HOST}/api/admin/pending`, { headers: { Authorization: "Bearer admin-secret" } }), env, await accessOptions());
    assert.equal(bearerOnAdmin.status, 401);
  });

  it("handleAdminModeration only takes a signed-in admin:<email> actor", async () => {
    const { env } = await setup();
    for (const actor of ["admin:owner", "bot:boardpost-review", "admin:restore", "unauthenticated", "", undefined]) {
      await assert.rejects(
        handleAdminModeration(new Request(`${HOST}/api/admin/pending`), env, { actor, route: { action: "list_pending", id: null }, path: "/api/admin/pending" }),
        /admin:<email>/,
        String(actor)
      );
    }
  });
});

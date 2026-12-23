import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";
import { handleModeration, canonicalJson, DAILY_BOT_PUBLISH_CAP, BOT_ACTOR, ADMIN_ACTOR } from "../worker/moderation/index.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { parseJsonc } from "./helpers/jsonc.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const host = "https://board.example";
const BOT = "bot-secret-for-tests";
const ADMIN = "admin-secret-for-tests";
const REGISTRY = { "apc-test": ["AP-01", "AP-02"] };

function setup({ env = {}, registry, now } = {}) {
  const db = createD1({ through: "0001" });
  // 0003 only adds log columns; apply it on top of the bare schema.
  db.sqlite.exec(readFileSync(new URL("../migrations/0003_moderation_log_details.sql", import.meta.url), "utf8"));
  const fullEnv = { DB: db, MODERATION_TOKEN: BOT, MODERATION_ADMIN_TOKEN: ADMIN, BOT_PUBLISH_ENABLED: "false", ...env };
  const options = {};
  if (registry) options.registry = registry;
  if (now) options.now = () => now;
  const call = (path, { method = "POST", token, body, key, raw, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (token) h.set("Authorization", `Bearer ${token}`);
    if (key) h.set("Idempotency-Key", key);
    if (body !== undefined || raw !== undefined) h.set("Content-Type", "application/json");
    return handleModeration(
      new Request(`${host}${path}`, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }),
      fullEnv,
      options
    );
  };
  return { db, env: fullEnv, call };
}

let seq = 0;
function insert(db, overrides = {}) {
  seq += 1;
  const row = {
    id: `evt-t${String(seq).padStart(6, "0")}`,
    board: "events",
    sport: "cycling",
    name: `Test Ride ${seq}`,
    event_date: "2027-06-01",
    registration_deadline: "2027-05-20",
    cost_text: "$20",
    category: "Road",
    registration_url: null,
    source: "submission",
    status: "pending",
    created_at: `2027-01-01T00:00:${String(seq % 60).padStart(2, "0")}.000Z`,
    ...overrides,
  };
  if (row.status === "published" && !row.published_at) {
    row.published_at = "2027-01-02T00:00:00.000Z";
    row.published_by = row.published_by ?? "import";
  }
  if (!row.updated_at) row.updated_at = row.created_at;
  // `name_key` / `url_key` overrides stand in for keys stored before a normalization change.
  row.name_key = row.name_key ?? normalizeName(row.name);
  row.url_key = row.url_key !== undefined ? row.url_key : row.registration_url ? normalizeUrl(row.registration_url) : null;
  const keys = Object.keys(row);
  db.sqlite.prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k]));
  return row;
}

const getRow = (db, id) => db.sqlite.prepare("SELECT * FROM events WHERE id = ?").get(id);
const logs = (db) => db.sqlite.prepare("SELECT * FROM moderation_log ORDER BY id").all();
const keysStored = (db) => db.sqlite.prepare("SELECT * FROM idempotency_keys").all();
const actor = { version: "test@1.0.0" };
const approve = (extra = {}) => ({ actor, decision: "approve", expectedRevision: 1, ...extra });
const autoPost = (extra = {}) => ({
  actor,
  decision: "auto_post",
  expectedRevision: 1,
  criteriaVersion: "apc-test",
  reasons: [
    { code: "AP-01", result: "pass" },
    { code: "AP-02", result: "pass" },
  ],
  ...extra,
});
const reject = (extra = {}) => ({ actor, expectedRevision: 1, reasonCodes: ["spam"], publicSummary: "Spam.", ...extra });
const flag = (extra = {}) => ({ actor, expectedRevision: 1, decision: "human_review", criteriaVersion: "apc-test", payload: { failing: ["AP-02"] }, ...extra });

async function errorOf(response) {
  return (await response.json()).error;
}

describe("moderation: authentication and routing", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  it("401 for a missing, wrong, or non-bearer token, logged as unauthenticated with no body fields", async () => {
    const { db, call } = setup();
    const row = insert(db);
    for (const token of [undefined, "nope", `${BOT}x`]) {
      const res = await call(`/api/moderation/${row.id}/publish`, { token, key: "k1", body: approve({ libSha: "abcdef1" }) });
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("WWW-Authenticate"), "Bearer");
      assert.equal((await errorOf(res)).code, "unauthorized");
    }
    const basic = await call(`/api/moderation/${row.id}/publish`, { headers: { Authorization: `Basic ${BOT}` }, key: "k1", body: approve() });
    assert.equal(basic.status, 401);
    for (const entry of logs(db)) {
      assert.equal(entry.actor, "unauthenticated");
      assert.equal(entry.result_status, 401);
      assert.equal(entry.action, "publish");
      for (const field of ["event_id", "actor_version", "decision", "idempotency_key", "revision", "lib_sha", "reasons_json"]) {
        assert.equal(entry[field], null, field);
      }
    }
    assert.equal(keysStored(db).length, 0);
  });

  it("an unset secret never matches, not even an empty bearer", async () => {
    const { call } = setup({ env: { MODERATION_TOKEN: "", MODERATION_ADMIN_TOKEN: undefined } });
    assert.equal((await call("/api/moderation/pending", { method: "GET", token: "" })).status, 401);
    assert.equal((await call("/api/moderation/pending", { method: "GET", headers: { Authorization: "Bearer " } })).status, 401);
  });

  it("unknown moderation paths are 404 not_found through the Worker router", async () => {
    const { env } = setup();
    for (const path of ["/api/moderation/", "/api/moderation/evt-1", "/api/moderation/evt-1/approve", "/api/moderation/pending/x"]) {
      const res = await worker.fetch(new Request(`${host}${path}`, { method: "POST" }), { ...env, ASSETS: { fetch: () => assert.fail("asset") } });
      assert.equal(res.status, 404, path);
      assert.deepEqual(await res.json(), { error: { code: "not_found", message: "Not found." } });
    }
  });

  it("405 for the wrong method, logged with the actor", async () => {
    const { db, call } = setup();
    const res = await call("/api/moderation/pending", { method: "POST", token: BOT });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("Allow"), "GET");
    assert.equal(logs(db).at(-1).actor, BOT_ACTOR);
  });

  it("ships an empty criteria registry, so every bot publish is criteria_unknown", async () => {
    assert.deepEqual(JSON.parse(readFileSync(new URL("../worker/moderation/criteria-registry.json", import.meta.url), "utf8")), {});
    const { db, call } = setup({ env: { BOT_PUBLISH_ENABLED: "true" } });
    const row = insert(db);
    const res = await call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "k", body: autoPost() });
    assert.equal(res.status, 422);
    assert.equal((await errorOf(res)).code, "criteria_unknown");
    assert.equal(getRow(db, row.id).status, "pending");
  });
});

describe("moderation: GET /api/moderation/pending", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  it("lists pending rows oldest first with the PendingEvent shape and duplicates[] that never include the row itself", async () => {
    const { db, call } = setup();
    const a = insert(db, { name: "Cascade Gravel Grinder", created_at: "2027-01-01T00:00:02.000Z", registration_url: "https://bikereg.com/cgg", github_issue_number: 7 });
    const b = insert(db, { name: "The Cascade Gravel-Grinder 2027", created_at: "2027-01-01T00:00:01.000Z" });
    // The unique indexes stop two live rows sharing a stored key; a stale stored key still
    // matches once public/lib recomputes it.
    const pub = insert(db, { name: "Other Name", status: "published", registration_url: "https://bikereg.com/cgg?utm_source=x", url_key: "stale" });
    insert(db, { name: "Rejected", status: "rejected" });
    insert(db, { name: "Cascade Gravel Grinder", status: "rejected" });

    const res = await call("/api/moderation/pending", { method: "GET", token: ADMIN });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    const { items, nextCursor } = await res.json();
    assert.equal(nextCursor, null);
    assert.deepEqual(items.map((item) => item.id), [b.id, a.id]);
    const itemA = items[1];
    assert.equal(itemA.board, "events");
    assert.equal(itemA.sport, "cycling");
    assert.equal(itemA.status, "pending");
    assert.equal(itemA.revision, 1);
    assert.equal(itemA.submittedAt, a.created_at);
    assert.equal(itemA.updatedAt, a.created_at);
    assert.equal(itemA.publishedAt, null);
    assert.equal(itemA.flag, null);
    assert.equal(itemA.githubIssueNumber, 7);
    assert.equal(itemA.cost, "$20");
    assert.deepEqual(itemA.duplicates, [
      { id: pub.id, status: "published", match: "url" },
      { id: b.id, status: "pending", match: "near" },
    ]);
    assert.ok(items.every((item) => item.duplicates.every((d) => d.id !== item.id)));
    assert.equal(logs(db).at(-1).action, "list_pending");
    assert.equal(logs(db).at(-1).actor, ADMIN_ACTOR);
    assert.equal(logs(db).at(-1).result_status, 200);
  });

  it("pages through the full pending set with nextCursor, including ties on created_at", async () => {
    const { db, call } = setup();
    const ids = [];
    for (let i = 0; i < 7; i += 1) ids.push(insert(db, { created_at: `2027-01-01T00:00:0${i % 3}.000Z` }).id);
    const seen = [];
    let cursor = null;
    do {
      const qs = new URLSearchParams({ limit: "3" });
      if (cursor) qs.set("cursor", cursor);
      const page = await (await call(`/api/moderation/pending?${qs}`, { method: "GET", token: BOT })).json();
      assert.ok(page.items.length <= 3);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(seen.length, 7);
    assert.deepEqual(new Set(seen), new Set(ids));
  });

  it("flagged=0 is the bot queue; flagged=1 and editedSinceFlag=1 find the human queue", async () => {
    const { db, call } = setup();
    const fresh = insert(db);
    const flagged = insert(db, { flagged_at: "2027-01-03T00:00:00.000Z", flag_actor: BOT_ACTOR, flag_decision: "human_review", flag_criteria_version: "apc-test", flag_payload_json: '{"x":1}' });
    const edited = insert(db, { flagged_at: "2027-01-03T00:00:00.000Z", flag_actor: BOT_ACTOR, flag_decision: "human_review", updated_at: "2027-01-04T00:00:00.000Z", revision: 2 });
    const list = async (qs) => (await (await call(`/api/moderation/pending?${qs}`, { method: "GET", token: BOT })).json()).items.map((i) => i.id);
    assert.deepEqual(await list("flagged=0"), [fresh.id]);
    assert.deepEqual(await list("flagged=1"), [flagged.id, edited.id]);
    assert.deepEqual(await list("flagged=1&editedSinceFlag=1"), [edited.id]);
    assert.deepEqual((await list("")).length, 3);
    const item = (await (await call("/api/moderation/pending?flagged=1", { method: "GET", token: BOT })).json()).items[0];
    assert.deepEqual(item.flag, { flaggedAt: "2027-01-03T00:00:00.000Z", actor: BOT_ACTOR, decision: "human_review", criteriaVersion: "apc-test", payload: { x: 1 } });
  });

  it("400 for a bad board, flagged, editedSinceFlag, limit, or cursor", async () => {
    const { call } = setup();
    const cases = {
      "board=local": "invalid_board",
      "flagged=2": "invalid_query",
      editedSinceFlag: "invalid_query",
      "editedSinceFlag=1": "invalid_query",
      "flagged=0&editedSinceFlag=1": "invalid_query",
      "limit=0": "invalid_query",
      "limit=201": "invalid_query",
      "limit=abc": "invalid_query",
      "limit=1.5": "invalid_query",
      "cursor=%%%": "invalid_cursor",
      "cursor=eyJhIjoxfQ": "invalid_cursor",
    };
    for (const [qs, code] of Object.entries(cases)) {
      const res = await call(`/api/moderation/pending?${qs}`, { method: "GET", token: BOT });
      assert.equal(res.status, 400, qs);
      assert.equal((await errorOf(res)).code, code, qs);
    }
  });

  it("429 rate_limited with Retry-After when the token's limiter refuses", async () => {
    const { db, call } = setup({ env: { MODERATION_RATE_LIMITER: { limit: async ({ key }) => ({ success: key !== BOT_ACTOR }) } } });
    const res = await call("/api/moderation/pending", { method: "GET", token: BOT });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("Retry-After"), "60");
    assert.equal((await errorOf(res)).code, "rate_limited");
    assert.equal((await call("/api/moderation/pending", { method: "GET", token: ADMIN })).status, 200);
    assert.equal(logs(db)[0].result_status, 429);
  });
});

describe("moderation: admin publish (the product owner's path)", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  it("publishes a pending row: 200 with the row, publishedBy admin:owner, shown by GET /api/events, logged and stored", async () => {
    const now = new Date("2027-02-01T10:00:00.000Z");
    const { db, env, call } = setup({ now });
    const row = insert(db, { name: "Spring Classic" });
    const res = await call(`/api/moderation/${row.id}/publish`, { token: ADMIN, key: "pub-1", body: approve({ libSha: "abc1234" }) });
    assert.equal(res.status, 200);
    const { event } = await res.json();
    assert.equal(event.id, row.id);
    assert.equal(event.status, "published");
    assert.equal(event.publishedBy, ADMIN_ACTOR);
    assert.equal(event.publishedAt, "2027-02-01T10:00:00.000Z");
    assert.equal(event.revision, 1);
    assert.equal(event.updatedAt, row.updated_at, "a status change is not an edit");

    const stored = getRow(db, row.id);
    assert.equal(stored.status, "published");
    assert.equal(stored.published_by, ADMIN_ACTOR);

    const listed = await worker.fetch(new Request(`${host}/api/events?from=2027-06-01&to=2027-06-01`), { ...env, ASSETS: {} });
    assert.deepEqual((await listed.json()).events.map((e) => e.id), [row.id]);

    const [entry] = logs(db);
    assert.equal(entry.event_id, row.id);
    assert.equal(entry.actor, ADMIN_ACTOR);
    assert.equal(entry.actor_version, "test@1.0.0");
    assert.equal(entry.action, "publish");
    assert.equal(entry.decision, "approve");
    assert.equal(entry.idempotency_key, "pub-1");
    assert.equal(entry.revision, 1);
    assert.equal(entry.lib_sha, "abc1234");
    assert.equal(entry.result_status, 200);
    assert.equal(entry.error_code, null);
    assert.ok(entry.request_id);
    assert.equal(keysStored(db).length, 1);
  });

  it("replays the stored response for the same key and body even after the row changed; key order does not matter", async () => {
    const { db, call } = setup();
    const row = insert(db);
    const body = approve();
    const first = await call(`/api/moderation/${row.id}/publish`, { token: ADMIN, key: "pub-r", body });
    const firstText = await first.text();
    db.sqlite.prepare("UPDATE events SET status = 'cancelled' WHERE id = ?").run(row.id);
    const reordered = { expectedRevision: 1, decision: "approve", actor: { version: "test@1.0.0" } };
    const again = await call(`/api/moderation/${row.id}/publish`, { token: ADMIN, key: "pub-r", body: reordered });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get("Idempotent-Replayed"), "true");
    assert.equal(await again.text(), firstText);
    assert.equal(logs(db).length, 2);
    assert.equal(canonicalJson(body), canonicalJson(reordered));
  });

  it("422 idempotency_key_reused for a different body, even when the row is no longer pending; not stored", async () => {
    const { db, call } = setup();
    const row = insert(db);
    await call(`/api/moderation/${row.id}/publish`, { token: ADMIN, key: "k", body: approve() });
    const res = await call(`/api/moderation/${row.id}/reject`, { token: ADMIN, key: "k", body: reject() });
    assert.equal(res.status, 422);
    assert.equal((await errorOf(res)).code, "idempotency_key_reused");
    assert.equal(keysStored(db).length, 1);
    assert.equal(keysStored(db)[0].response_status, 200, "the key keeps its first response");
    // Keys are per actor: the bot may use the same key.
    const bot = await call(`/api/moderation/${row.id}/reject`, { token: BOT, key: "k", body: reject() });
    assert.equal((await errorOf(bot)).code, "not_pending");
  });

  it("re-runs validation (422 invalid_submission) and exact duplicates (409 duplicate); the row stays pending", async () => {
    const { db, call } = setup();
    const bad = insert(db, { category: "Underwater Hockey" });
    const res = await call(`/api/moderation/${bad.id}/publish`, { token: ADMIN, key: "a", body: approve() });
    assert.equal(res.status, 422);
    const error = await errorOf(res);
    assert.equal(error.code, "invalid_submission");
    assert.match(error.detail.issues[0], /^category must be one of/);

    const twin = insert(db, { name: "Twin Ride", event_date: "2027-07-01", registration_url: "https://example.com/twin" });
    const other = insert(db, { name: "Another Name", event_date: "2027-07-01", status: "published", registration_url: "https://example.com/twin/", url_key: "stale" });
    const dup = await call(`/api/moderation/${twin.id}/publish`, { token: ADMIN, key: "b", body: approve() });
    assert.equal(dup.status, 409);
    assert.deepEqual((await errorOf(dup)).detail.duplicates, [{ id: other.id, status: "published", match: "url" }]);
    assert.equal(getRow(db, twin.id).status, "pending");
    assert.equal(getRow(db, bad.id).status, "pending");
    assert.deepEqual(keysStored(db).map((k) => k.response_status).sort(), [409, 422]);
  });
});

describe("moderation: the fixed order of checks", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  it("step 2: 413 before the key check, then idempotency_key_missing, invalid_body, revision_required", async () => {
    const { db, call } = setup();
    const row = insert(db);
    const path = `/api/moderation/${row.id}/publish`;
    const big = await call(path, { token: ADMIN, raw: JSON.stringify({ pad: "x".repeat(256 * 1024) }) });
    assert.equal(big.status, 413);
    assert.equal((await errorOf(big)).code, "too_large");
    for (const key of [undefined, "", " ", "k".repeat(201)]) {
      const res = await call(path, { token: ADMIN, key, body: approve() });
      assert.equal((await errorOf(res)).code, "idempotency_key_missing", JSON.stringify(key));
    }
    for (const raw of ["{nope", "[]", "null", JSON.stringify({ decision: "approve", expectedRevision: 1 }), JSON.stringify({ actor: {}, expectedRevision: 1 })]) {
      const res = await call(path, { token: ADMIN, key: "k", raw });
      assert.equal(res.status, 400, raw);
      assert.equal((await errorOf(res)).code, "invalid_body", raw);
    }
    const noRevision = await call(path, { token: ADMIN, key: "k", body: { actor, decision: "approve" } });
    assert.equal(noRevision.status, 428);
    assert.equal((await errorOf(noRevision)).code, "revision_required");
    for (const body of [approve({ expectedRevision: 0 }), approve({ decision: "yes" }), approve({ libSha: "XYZ" }), approve({ reasons: [{ code: "AP-01", result: "maybe" }] })]) {
      assert.equal((await errorOf(await call(path, { token: ADMIN, key: "k", body }))).code, "invalid_body", JSON.stringify(body));
    }
    assert.equal(keysStored(db).length, 0, "step 2 results are never stored");
    assert.equal(getRow(db, row.id).status, "pending");
  });

  it("step 4: 404 for an unknown or malformed id, not stored, logged with no event id", async () => {
    const { db, call } = setup();
    for (const id of ["evt-missing1", "not-an-id", "evt-UPPER"]) {
      const res = await call(`/api/moderation/${id}/publish`, { token: ADMIN, key: `k-${id}`, body: approve() });
      assert.equal(res.status, 404, id);
      assert.equal((await errorOf(res)).code, "not_found");
    }
    assert.equal(keysStored(db).length, 0);
    assert.ok(logs(db).every((entry) => entry.event_id === null));
  });

  it("step 5: forbidden pairings and scopes", async () => {
    const { db, call } = setup({ env: { BOT_PUBLISH_ENABLED: "true" }, registry: REGISTRY });
    const row = insert(db);
    const pub = insert(db, { status: "published" });
    const cases = [
      [ADMIN, `/api/moderation/${row.id}/publish`, autoPost()],
      [BOT, `/api/moderation/${row.id}/publish`, approve()],
      [ADMIN, `/api/moderation/${row.id}/flag`, flag()],
      [BOT, `/api/moderation/${pub.id}/unpublish`, { actor, expectedRevision: 1, publicSummary: "x" }],
    ];
    for (const [token, path, body] of cases) {
      const res = await call(path, { token, key: `k-${path}-${token}`, body });
      assert.equal(res.status, 403, path);
      assert.equal((await errorOf(res)).code, "forbidden", path);
    }
    assert.equal(keysStored(db).length, 0);
  });

  it("step 5: the kill switch refuses bot publish with 403 and does not store it, so the same key works once the switch is on", async () => {
    const off = setup({ registry: REGISTRY });
    const row = insert(off.db);
    const refused = await off.call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "auto-1", body: autoPost() });
    assert.equal(refused.status, 403);
    assert.equal((await errorOf(refused)).code, "bot_publish_disabled");
    assert.equal(keysStored(off.db).length, 0);
    assert.equal(logs(off.db).at(-1).error_code, "bot_publish_disabled");

    off.env.BOT_PUBLISH_ENABLED = "true";
    const ok = await off.call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "auto-1", body: autoPost() });
    assert.equal(ok.status, 200);
    assert.equal(getRow(off.db, row.id).published_by, BOT_ACTOR);
    // Any value other than the string "true" keeps it off.
    for (const value of ["TRUE", "1", "yes", undefined]) {
      const s = setup({ env: { BOT_PUBLISH_ENABLED: value }, registry: REGISTRY });
      const r = insert(s.db);
      assert.equal((await errorOf(await s.call(`/api/moderation/${r.id}/publish`, { token: BOT, key: "x", body: autoPost() }))).code, "bot_publish_disabled");
    }
  });

  it("step 6: 429 daily_publish_cap after 5 bot publishes in the UTC day, Retry-After to midnight; the admin is not capped", async () => {
    const now = new Date();
    const { db, call } = setup({ env: { BOT_PUBLISH_ENABLED: "true" }, registry: REGISTRY, now });
    const rows = [];
    for (let i = 0; i < DAILY_BOT_PUBLISH_CAP + 1; i += 1) rows.push(insert(db, { name: `Cap Ride ${i}` }));
    for (let i = 0; i < DAILY_BOT_PUBLISH_CAP; i += 1) {
      assert.equal((await call(`/api/moderation/${rows[i].id}/publish`, { token: BOT, key: `cap-${i}`, body: autoPost() })).status, 200);
    }
    // A replay is logged as 200 again but does not count twice.
    await call(`/api/moderation/${rows[0].id}/publish`, { token: BOT, key: "cap-0", body: autoPost() });
    const capped = await call(`/api/moderation/${rows[5].id}/publish`, { token: BOT, key: "cap-5", body: autoPost() });
    assert.equal(capped.status, 429);
    assert.equal((await errorOf(capped)).code, "daily_publish_cap");
    const retryAfter = Number(capped.headers.get("Retry-After"));
    assert.ok(retryAfter >= 1 && retryAfter <= 86400, String(retryAfter));
    assert.equal(keysStored(db).filter((k) => k.key === "cap-5").length, 0);
    assert.equal((await call(`/api/moderation/${rows[5].id}/publish`, { token: ADMIN, key: "adm", body: approve() })).status, 200);
  });

  it("steps 7 and 8: 409 not_pending (with state) wins over 412 revision_mismatch; both are stored", async () => {
    const { db, call } = setup();
    const done = insert(db, { status: "rejected" });
    const res = await call(`/api/moderation/${done.id}/publish`, { token: ADMIN, key: "a", body: approve({ expectedRevision: 9 }) });
    assert.equal(res.status, 409);
    assert.deepEqual(await errorOf(res), { code: "not_pending", message: "The event is rejected.", state: { status: "rejected", revision: 1 } });

    const edited = insert(db, { revision: 3 });
    const stale = await call(`/api/moderation/${edited.id}/reject`, { token: BOT, key: "b", body: reject({ expectedRevision: 2 }) });
    assert.equal(stale.status, 412);
    assert.deepEqual((await errorOf(stale)).state, { status: "pending", revision: 3 });
    assert.deepEqual(keysStored(db).map((k) => k.response_status).sort(), [409, 412]);
  });

  it("step 9: evidence_too_large for more than 5 pages or a page over 64,000 characters", async () => {
    const { db, call } = setup();
    const row = insert(db);
    const page = (text = "ok") => ({ url: "https://example.com", fetchedAt: "2027-01-01T00:00:00Z", text });
    for (const evidence of [{ pages: Array.from({ length: 6 }, () => page()) }, { pages: [page("x".repeat(64001))] }]) {
      const res = await call(`/api/moderation/${row.id}/reject`, { token: BOT, key: `e-${evidence.pages.length}`, body: reject({ evidence }) });
      assert.equal(res.status, 422);
      assert.equal((await errorOf(res)).code, "evidence_too_large");
    }
    const flagged = await call(`/api/moderation/${row.id}/flag`, { token: BOT, key: "f", body: flag({ payload: { evidence: { pages: [page("x".repeat(64001))] } } }) });
    assert.equal((await errorOf(flagged)).code, "evidence_too_large");
    const fine = await call(`/api/moderation/${row.id}/reject`, { token: BOT, key: "ok", body: reject({ evidence: { pages: [page("x".repeat(64000))] } }) });
    assert.equal(fine.status, 200);
    assert.ok(logs(db).at(-1).evidence_json.length > 64000);
  });

  it("step 9: the exact-set rule, each with its own code (D-3 item 13)", async () => {
    const { db, call } = setup({ env: { BOT_PUBLISH_ENABLED: "true" }, registry: REGISTRY });
    const cases = [
      [{ reasons: [] }, "checks_empty"],
      [{ reasons: undefined }, "checks_empty"],
      [{ criteriaVersion: "apc-nope" }, "criteria_unknown"],
      [{ criteriaVersion: "constructor" }, "criteria_unknown"],
      [{ criteriaVersion: undefined }, "criteria_unknown"],
      [{ reasons: [{ code: "AP-01", result: "pass" }] }, "checks_missing"],
      [{ reasons: [{ code: "AP-01", result: "pass" }, { code: "AP-01", result: "pass" }, { code: "AP-02", result: "pass" }] }, "checks_duplicate"],
      [{ reasons: [{ code: "AP-01", result: "pass" }, { code: "AP-02", result: "pass" }, { code: "AP-99", result: "pass" }] }, "checks_unknown_code"],
      [{ reasons: [{ code: "AP-01", result: "pass" }, { code: "AP-02", result: "unknown" }] }, "checks_failed"],
      [{ reasons: [{ code: "AP-01", result: "fail" }, { code: "AP-02", result: "pass" }] }, "checks_failed"],
    ];
    for (const [extra, code] of cases) {
      const row = insert(db);
      const res = await call(`/api/moderation/${row.id}/publish`, { token: BOT, key: `x-${row.id}`, body: autoPost(extra) });
      assert.equal(res.status, 422, code);
      assert.equal((await errorOf(res)).code, code, JSON.stringify(extra));
      assert.equal(getRow(db, row.id).status, "pending");
      assert.equal(logs(db).at(-1).error_code, code);
    }
  });

  it("a concurrent change between the read and the write answers from the new state instead of overwriting it", async () => {
    const { db, env } = setup();
    const row = insert(db);
    const racing = {
      batch: (s) => db.batch(s),
      prepare(sql) {
        if (sql.startsWith("UPDATE events SET status = 'rejected'")) {
          db.sqlite.prepare("UPDATE events SET status = 'published', published_at = 'x', published_by = 'admin:owner' WHERE id = ?").run(row.id);
        }
        return db.prepare(sql);
      },
    };
    const res = await handleModeration(
      new Request(`${host}/api/moderation/${row.id}/reject`, {
        method: "POST",
        headers: { Authorization: `Bearer ${BOT}`, "Idempotency-Key": "race" },
        body: JSON.stringify(reject()),
      }),
      { ...env, DB: racing }
    );
    assert.equal(res.status, 409);
    assert.equal((await errorOf(res)).state.status, "published");
    assert.equal(getRow(db, row.id).status, "published");
  });

  it("fails closed: if the log row cannot be written, the change is rolled back and the call answers 503", async () => {
    const { db, env, call } = setup({ env: { BOT_PUBLISH_ENABLED: "true" }, registry: REGISTRY });
    const row = insert(db);
    db.failNext({ match: "INSERT INTO moderation_log" });
    const res = await call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "fc", body: autoPost() });
    assert.equal(res.status, 503);
    assert.equal(getRow(db, row.id).status, "pending", "no unaudited publish");
    assert.equal(keysStored(db).length, 0);
    assert.equal(logs(db).filter((entry) => entry.result_status === 200).length, 0);
    // The same key works once the log is writable again.
    assert.equal((await call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "fc", body: autoPost() })).status, 200);
    assert.equal(logs(db).filter((entry) => entry.result_status === 200 && entry.event_id === row.id).length, 1);
  });

  it("the daily cap also guards the write, so a publish that lands between the check and the write cannot overshoot", async () => {
    const now = new Date();
    const { db, env } = setup({ env: { BOT_PUBLISH_ENABLED: "true" }, registry: REGISTRY, now });
    const today = now.toISOString();
    for (let i = 0; i < DAILY_BOT_PUBLISH_CAP - 1; i += 1) {
      insert(db, { name: `Earlier ${i}`, status: "published", published_by: BOT_ACTOR, published_at: today });
    }
    const target = insert(db, { name: "Target" });
    const racing = {
      batch: (statements) => {
        // A concurrent bot publish commits just before this one.
        insert(db, { name: "Concurrent", status: "published", published_by: BOT_ACTOR, published_at: today });
        return db.batch(statements);
      },
      prepare: (sql) => db.prepare(sql),
    };
    const res = await handleModeration(
      new Request(`${host}/api/moderation/${target.id}/publish`, {
        method: "POST",
        headers: { Authorization: `Bearer ${BOT}`, "Idempotency-Key": "race-cap" },
        body: JSON.stringify(autoPost()),
      }),
      { ...env, DB: racing },
      { registry: REGISTRY, now: () => now }
    );
    assert.equal(res.status, 429);
    assert.equal((await errorOf(res)).code, "daily_publish_cap");
    assert.equal(getRow(db, target.id).status, "pending");
    assert.equal(keysStored(db).length, 0);
  });

  it("the cap counts today's bot-published rows: yesterday's publishes and replays never count", async () => {
    const now = new Date("2027-05-05T08:00:00.000Z");
    const { db, call } = setup({ env: { BOT_PUBLISH_ENABLED: "true" }, registry: REGISTRY, now });
    for (let i = 0; i < DAILY_BOT_PUBLISH_CAP; i += 1) {
      insert(db, { name: `Yesterday ${i}`, status: "published", published_by: BOT_ACTOR, published_at: "2027-05-04T23:59:59.999Z" });
    }
    const row = insert(db, { name: "Today" });
    assert.equal((await call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "t", body: autoPost() })).status, 200);
    for (let i = 0; i < DAILY_BOT_PUBLISH_CAP; i += 1) {
      assert.equal((await call(`/api/moderation/${row.id}/publish`, { token: BOT, key: "t", body: autoPost() })).status, 200, "replay");
    }
    const next = insert(db, { name: "Next" });
    assert.equal((await call(`/api/moderation/${next.id}/publish`, { token: BOT, key: "n", body: autoPost() })).status, 200);
  });

  it("unauthenticated log rows are bounded by their own limiter bucket; the call is still refused", async () => {
    const { db, call } = setup({ env: { MODERATION_RATE_LIMITER: { limit: async ({ key }) => ({ success: key !== "unauthenticated" }) } } });
    const res = await call("/api/moderation/pending", { method: "GET", token: "wrong" });
    assert.equal(res.status, 401);
    assert.equal(logs(db).length, 0);
  });

  it("fields an action does not take are ignored, not refused (contract section 4)", async () => {
    const { db, call } = setup();
    const row = insert(db);
    const flagged = await call(`/api/moderation/${row.id}/flag`, {
      token: BOT,
      key: "x1",
      body: flag({ reasons: "not a list", evidence: 5 }),
    });
    assert.equal(flagged.status, 200);
    assert.equal(logs(db).at(-1).reasons_json, null);
    const pub = insert(db, { status: "published" });
    const unpublished = await call(`/api/moderation/${pub.id}/unpublish`, {
      token: ADMIN,
      key: "x2",
      body: { actor, expectedRevision: 1, publicSummary: "x", criteriaVersion: 7, reasons: {}, evidence: { pages: "no" }, decision: "nope" },
    });
    assert.equal(unpublished.status, 200);
    const rejected = await call(`/api/moderation/${insert(db).id}/reject`, { token: BOT, key: "x3", body: reject({ decision: 42 }) });
    assert.equal(rejected.status, 200);
  });

  it("503 unavailable when D1 fails, and nothing is stored for replay", async () => {
    const { db, call } = setup();
    const row = insert(db);
    db.failNext({ match: "FROM idempotency_keys" });
    const res = await call(`/api/moderation/${row.id}/publish`, { token: ADMIN, key: "k", body: approve() });
    assert.equal(res.status, 503);
    assert.equal((await errorOf(res)).code, "unavailable");
    assert.equal(keysStored(db).length, 0);
    assert.equal((await call(`/api/moderation/${row.id}/publish`, { token: ADMIN, key: "k", body: approve() })).status, 200);
  });
});

describe("moderation: reject, flag, unpublish", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  it("reject: pending → rejected; not_cycling is stored as off_topic; the summary is logged; the key is freed for a resubmission", async () => {
    const { db, call } = setup();
    const row = insert(db, { name: "Not A Bike Thing" });
    const res = await call(`/api/moderation/${row.id}/reject`, {
      token: BOT,
      key: "r1",
      body: reject({ reasonCodes: ["not_cycling", "off_topic", "spam"], publicSummary: "  Not an event.  ", criteriaVersion: "apc-test", reasons: [{ code: "AP-03", result: "fail" }] }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).event.status, "rejected");
    const entry = logs(db).at(-1);
    assert.deepEqual(JSON.parse(entry.reason_codes_json), ["off_topic", "spam"]);
    assert.equal(entry.public_summary, "Not an event.");
    assert.equal(entry.criteria_version, "apc-test");
    assert.deepEqual(JSON.parse(entry.reasons_json), [{ code: "AP-03", result: "fail" }]);
    assert.doesNotThrow(() => insert(db, { name: "Not A Bike Thing" }), "a rejected row does not block the same event");
  });

  it("reject: 400 invalid_body for unknown, empty, or repeated reason codes, or a missing summary", async () => {
    const { db, call } = setup();
    const row = insert(db);
    for (const body of [reject({ reasonCodes: [] }), reject({ reasonCodes: ["boring"] }), reject({ reasonCodes: ["spam", "spam"] }), reject({ publicSummary: " " }), reject({ publicSummary: "x".repeat(281) })]) {
      assert.equal((await errorOf(await call(`/api/moderation/${row.id}/reject`, { token: ADMIN, key: "k", body }))).code, "invalid_body", JSON.stringify(body));
    }
  });

  it("flag: no status change, the flag fields are set, and the row leaves the flagged=0 queue", async () => {
    const now = new Date("2027-03-03T03:03:03.000Z");
    const { db, call } = setup({ now });
    const row = insert(db);
    const res = await call(`/api/moderation/${row.id}/flag`, { token: BOT, key: "f1", body: flag({ decision: "would_auto_post", payload: { eligible: true } }) });
    assert.equal(res.status, 200);
    const { event } = await res.json();
    assert.equal(event.status, "pending");
    assert.deepEqual(event.flag, { flaggedAt: "2027-03-03T03:03:03.000Z", actor: BOT_ACTOR, decision: "would_auto_post", criteriaVersion: "apc-test", payload: { eligible: true } });
    assert.equal(logs(db).at(-1).decision, "would_auto_post");
    const queue = await (await call("/api/moderation/pending?flagged=0", { method: "GET", token: BOT })).json();
    assert.equal(queue.items.length, 0);
    // A fallback flag after a refused publish uses "<publish key>:flag", a new key.
    const fallback = await call(`/api/moderation/${row.id}/flag`, { token: BOT, key: "f1:flag", body: flag() });
    assert.equal(fallback.status, 200);
  });

  it("flag: 400 invalid_body without a decision, criteriaVersion, or payload object", async () => {
    const { db, call } = setup();
    const row = insert(db);
    for (const body of [flag({ decision: "auto_post" }), flag({ criteriaVersion: undefined }), flag({ payload: [] }), flag({ payload: undefined })]) {
      assert.equal((await errorOf(await call(`/api/moderation/${row.id}/flag`, { token: BOT, key: "k", body }))).code, "invalid_body");
    }
  });

  it("unpublish: published → cancelled with the admin token; it leaves GET /api/events and keeps publishedAt", async () => {
    const { db, env, call } = setup();
    const row = insert(db, { status: "published", published_by: BOT_ACTOR });
    const res = await call(`/api/moderation/${row.id}/unpublish`, { token: ADMIN, key: "u1", body: { actor, expectedRevision: 1, publicSummary: "Posted by mistake." } });
    assert.equal(res.status, 200);
    const { event } = await res.json();
    assert.equal(event.status, "cancelled");
    assert.equal(event.publishedAt, row.published_at);
    const listed = await worker.fetch(new Request(`${host}/api/events?from=2027-06-01&to=2027-06-01`), { ...env, ASSETS: {} });
    assert.deepEqual((await listed.json()).events, []);
    assert.equal(logs(db).at(-1).public_summary, "Posted by mistake.");

    const pending = insert(db);
    const notPublished = await call(`/api/moderation/${pending.id}/unpublish`, { token: ADMIN, key: "u2", body: { actor, expectedRevision: 1, publicSummary: "x" } });
    assert.equal(notPublished.status, 409);
    assert.equal((await errorOf(notPublished)).code, "not_pending");
  });
});

describe("moderation: deploy config", () => {
  const config = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  for (const name of ["dev", "staging", "production"]) {
    it(`${name}: BOT_PUBLISH_ENABLED is "false" and the moderation rate limiter is 120 a minute`, () => {
      const env = config.env[name];
      assert.equal(env.vars.BOT_PUBLISH_ENABLED, "false");
      const [limiter] = env.ratelimits;
      assert.equal(limiter.name, "MODERATION_RATE_LIMITER");
      assert.deepEqual(limiter.simple, { limit: 120, period: 60 });
    });
  }

  it("each env has its own rate-limit namespace", () => {
    const ids = ["dev", "staging", "production"].map((name) => config.env[name].ratelimits[0].namespace_id);
    assert.equal(new Set(ids).size, 3);
  });

  it("the legacy top level gets no moderation config", () => {
    assert.equal(config.vars.BOT_PUBLISH_ENABLED, undefined);
    assert.equal(config.ratelimits, undefined);
  });
});

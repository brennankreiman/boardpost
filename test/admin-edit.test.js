// Admin queue PR 2: POST /api/admin/events/:id/edit and GET /api/admin/history.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleAdmin } from "../worker/admin/index.js";
import { EDIT_FIELDS, bodyProblem, handleEdit } from "../worker/admin/edit.js";
import { handleHistory } from "../worker/admin/history.js";
import { isJsonRequest } from "../worker/admin/same-origin.js";
import { handleEvents } from "../worker/events.js";
import { handleModeration } from "../worker/moderation/index.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { insertEvent } from "./fakes/events.js";
import { ADMIN_EMAIL, accessEnv, accessOptions, accessToken } from "./helpers/access.js";

const skip = !hasSqlite && "node:sqlite is not available";
const HOST = "https://board.example";
const ACTOR = `admin:${ADMIN_EMAIL}`;
const NOW = new Date("2027-03-01T12:00:00.000Z");
let keySeq = 0;

function editRequest(id, body, { key = `k${++keySeq}`, headers = {}, raw } = {}) {
  const h = { "Content-Type": "application/json", ...headers };
  if (key !== null) h["Idempotency-Key"] = key;
  return new Request(`${HOST}/api/admin/events/${id}/edit`, { method: "POST", headers: h, body: raw ?? JSON.stringify(body) });
}

const edit = (db, id, body, opts = {}, env = {}) =>
  handleEdit(editRequest(id, body, opts), { DB: db, ...env }, { actor: ACTOR, id, path: `/api/admin/events/${id}/edit`, now: () => NOW });

const row = (db, id) => ({ ...db.sqlite.prepare("SELECT * FROM events WHERE id = ?").get(id) });
const edits = (db) => db.sqlite.prepare("SELECT * FROM moderation_edits ORDER BY id").all().map((r) => ({ ...r }));

async function setup(overrides = {}) {
  const db = createD1({ schemaOnly: true });
  const event = await insertEvent(db, {
    id: "evt-edit1",
    name: "Spring Gravel",
    status: "pending",
    source: "submission",
    event_date: "2027-05-01",
    registration_deadline: "2027-04-20",
    location: "Ukiah, CA",
    registration_url: "https://example.com/reg",
    revision: 1,
    ...overrides,
  });
  return { db, event };
}

describe("migration 0005: moderation_edits", { skip }, () => {
  it("exists with its indexes, and caps reason at 280 characters", () => {
    const db = createD1({ schemaOnly: true });
    const indexes = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
    for (const name of ["moderation_edits_event", "moderation_edits_recent", "moderation_log_recent"]) assert.ok(indexes.includes(name), name);
    const insert = db.sqlite.prepare("INSERT INTO moderation_edits (actor, reason, result_status, request_id) VALUES ('admin:x', ?, 200, 'r')");
    insert.run("x".repeat(280));
    assert.throws(() => insert.run("x".repeat(281)), /CHECK constraint failed/);
  });
});

describe("edit: the body", () => {
  it("requires expectedRevision (428), known fields and string or null values (400)", () => {
    assert.equal(bodyProblem({ fields: {} }).status, 428);
    assert.equal(bodyProblem({ expectedRevision: 0, fields: {} }).code, "invalid_body");
    assert.equal(bodyProblem({ expectedRevision: 1 }).code, "invalid_body");
    assert.match(bodyProblem({ expectedRevision: 1, fields: { sport: "running" } }).message, /Unknown fields: sport/);
    assert.match(bodyProblem({ expectedRevision: 1, fields: { name: 5 } }).message, /name must be a string or null/);
    assert.match(bodyProblem({ expectedRevision: 1, fields: {}, reason: "x".repeat(281) }).message, /280/);
    assert.match(bodyProblem({ expectedRevision: 1, fields: {}, status: "published" }).message, /Unknown key: status/);
    assert.equal(bodyProblem({ expectedRevision: 1, fields: { name: "A", location: null }, reason: "typo" }), null);
  });

  it("edits every field the public form has, and only those", () => {
    assert.deepEqual(Object.keys(EDIT_FIELDS), [
      "name", "eventDate", "endDate", "registrationDeadline", "cost", "category", "location", "registrationUrl", "moreInfoUrl", "description",
    ]);
  });
});

describe("edit: POST /api/admin/events/:id/edit", { skip }, () => {
  it("changes the fields, bumps the revision, recomputes keys, and logs what changed", async () => {
    const { db } = await setup();
    const res = await edit(db, "evt-edit1", {
      expectedRevision: 1,
      fields: { name: "  Spring Gravel Classic ", endDate: "2027-05-02", registrationUrl: "https://example.com/new" },
      reason: " fixed the name ",
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    const body = await res.json();
    assert.deepEqual(body.changed, ["name", "endDate", "registrationUrl"]);
    assert.equal(body.event.name, "Spring Gravel Classic");
    assert.equal(body.event.endDate, "2027-05-02");
    assert.equal(body.event.revision, 2);
    assert.equal(body.event.updatedAt, NOW.toISOString());

    const stored = row(db, "evt-edit1");
    assert.equal(stored.name, "Spring Gravel Classic");
    assert.equal(stored.end_date, "2027-05-02");
    assert.equal(stored.revision, 2);
    assert.equal(stored.name_key, normalizeName("Spring Gravel Classic"));
    assert.equal(stored.url_key, normalizeUrl("https://example.com/new"));
    assert.equal(stored.status, "pending");

    const [log] = edits(db);
    assert.equal(log.actor, ACTOR);
    assert.equal(log.event_id, "evt-edit1");
    assert.equal(log.result_status, 200);
    assert.equal(log.revision, 1);
    assert.equal(log.reason, "fixed the name");
    assert.deepEqual(JSON.parse(log.changes_json), {
      name: { from: "Spring Gravel", to: "Spring Gravel Classic" },
      endDate: { from: null, to: "2027-05-02" },
      registrationUrl: { from: "https://example.com/reg", to: "https://example.com/new" },
    });
  });

  it("null or blank clears an optional field", async () => {
    const { db } = await setup();
    const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { location: null, registrationUrl: "  " } });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).changed, ["location", "registrationUrl"]);
    assert.equal(row(db, "evt-edit1").location, null);
    assert.equal(row(db, "evt-edit1").url_key, null);
  });

  it("a published event can be edited and the board shows the change", async () => {
    const { db } = await setup({ status: "published", published_by: "admin:owner", published_at: "2027-01-01T00:00:00.000Z" });
    assert.equal((await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$60" } })).status, 200);
    const list = await handleEvents(new Request(`${HOST}/api/events?from=2027-01-01`), { DB: db }, { now: NOW });
    assert.equal((await list.json()).events[0].cost, "$60");
    assert.equal(row(db, "evt-edit1").published_at, "2027-01-01T00:00:00.000Z");
  });

  it("409 not_editable for rejected and cancelled events", async () => {
    for (const status of ["rejected", "cancelled"]) {
      const { db } = await setup({ status, ...(status === "cancelled" ? { published_at: "2027-01-01T00:00:00.000Z" } : {}) });
      const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$60" } });
      assert.equal(res.status, 409);
      const { error } = await res.json();
      assert.equal(error.code, "not_editable");
      assert.deepEqual(error.state, { status, revision: 1 });
    }
  });

  it("412 revision_mismatch, 404 for unknown or malformed ids", async () => {
    const { db } = await setup();
    const stale = await edit(db, "evt-edit1", { expectedRevision: 2, fields: { cost: "$60" } });
    assert.equal(stale.status, 412);
    const staleError = (await stale.json()).error;
    assert.deepEqual(staleError.state, { status: "pending", revision: 1 });
    assert.equal(staleError.message, "The event changed since it was read.", "refused before any write is attempted");
    assert.equal((await edit(db, "evt-nope", { expectedRevision: 1, fields: {} })).status, 404);
    assert.equal((await edit(db, "not an id", { expectedRevision: 1, fields: {} })).status, 404);
    assert.equal(row(db, "evt-edit1").revision, 1);
  });

  it("422 invalid_submission on the edited event, endDate rules included", async () => {
    const { db } = await setup();
    const cases = [
      [{ endDate: "2027-05-20" }, "An event can run for at most 14 days."],
      [{ endDate: "2027-04-30" }, "The end date must be on or after the event date."],
      [{ name: null }, "name is required"],
      [{ category: "Underwater Hockey" }, /^category must be one of/],
      [{ eventDate: "2027-04-10" }, "Register by must be on or before the event date."],
      [{ registrationDeadline: "2027-05-02" }, "Register by must be on or before the event date."],
      [{ registrationUrl: "ftp://x" }, "registrationUrl must start with http:// or https://"],
    ];
    for (const [fields, message] of cases) {
      const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields });
      assert.equal(res.status, 422, JSON.stringify(fields));
      const { error } = await res.json();
      assert.equal(error.code, "invalid_submission");
      if (message instanceof RegExp) assert.match(error.message, message);
      else assert.equal(error.message, message);
    }
    assert.equal(row(db, "evt-edit1").revision, 1);
  });

  it("the past-date rule is for new submissions only: an admin can fix an old event", async () => {
    const { db } = await setup({ event_date: "2026-01-10", registration_deadline: "2026-01-01" });
    const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { eventDate: "2026-01-11" } });
    assert.equal(res.status, 200);
  });

  it("the register-by rule applies only when a date is edited (a legacy row stays editable)", async () => {
    const { db } = await setup({ event_date: "2027-05-01", registration_deadline: "2027-05-03" });
    assert.equal((await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$1" } })).status, 200);
  });

  it("a patch that changes nothing answers 200 with changed: [] and keeps the revision", async () => {
    const { db } = await setup();
    const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { name: " Spring Gravel ", location: "Ukiah, CA" } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.changed, []);
    assert.equal(body.event.revision, 1);
    assert.equal(row(db, "evt-edit1").revision, 1);
    assert.equal(edits(db)[0].changes_json, null);
  });

  it("409 duplicate when the edit collides with another live event on the (new) date", async () => {
    const { db } = await setup();
    await insertEvent(db, { id: "evt-other", name: "Harvest Crit", status: "published", event_date: "2027-05-08", registration_deadline: "2027-05-01" });
    const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { name: "Harvest Crit", eventDate: "2027-05-08" } });
    assert.equal(res.status, 409);
    const { error } = await res.json();
    assert.equal(error.code, "duplicate");
    assert.deepEqual(error.detail.duplicates, [{ id: "evt-other", status: "published", match: "name", name: "Harvest Crit", eventDate: "2027-05-08" }]);
    // Same name on another date is fine.
    assert.equal((await edit(db, "evt-edit1", { expectedRevision: 1, fields: { name: "Harvest Crit" } })).status, 200);
  });

  it("a unique-index race maps to the same 409", async () => {
    const { db } = await setup();
    db.failNext({ match: "UPDATE events SET", error: new Error("D1_ERROR: UNIQUE constraint failed: events.board, events.event_date, events.name_key: SQLITE_CONSTRAINT") });
    const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { name: "Other" } });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, "duplicate");
    assert.equal(row(db, "evt-edit1").revision, 1);
  });

  it("if the row changes between read and write, nothing is written and the answer is 412", async () => {
    const { db } = await setup();
    // A DB whose batch first lets another writer bump the revision.
    const racing = Object.create(db);
    racing.batch = async (statements) => {
      db.sqlite.exec("UPDATE events SET revision = revision + 1 WHERE id = 'evt-edit1'");
      return db.batch(statements);
    };
    const res = await handleEdit(editRequest("evt-edit1", { expectedRevision: 1, fields: { cost: "$9" } }), { DB: racing }, {
      actor: ACTOR, id: "evt-edit1", path: "/api/admin/events/evt-edit1/edit", now: () => NOW,
    });
    assert.equal(res.status, 412);
    assert.equal(row(db, "evt-edit1").cost_text, "$50");
    assert.ok(edits(db).every((log) => log.result_status !== 200), "no success row for a write that didn't happen");
  });

  it("Idempotency-Key: a replay returns the stored answer without a second write; a new body is 422", async () => {
    const { db } = await setup();
    const body = { expectedRevision: 1, fields: { cost: "$75" } };
    const first = await edit(db, "evt-edit1", body, { key: "same" });
    const again = await edit(db, "evt-edit1", body, { key: "same" });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get("Idempotent-Replayed"), "true");
    assert.deepEqual(await again.json(), await first.json());
    assert.equal(row(db, "evt-edit1").revision, 2);
    const reused = await edit(db, "evt-edit1", { expectedRevision: 2, fields: { cost: "$80" } }, { key: "same" });
    assert.equal(reused.status, 422);
    assert.equal((await reused.json()).error.code, "idempotency_key_reused");
  });

  it("400 without an Idempotency-Key or with a non-JSON body, 413 over 16 KiB", async () => {
    const { db } = await setup();
    assert.equal((await edit(db, "evt-edit1", { expectedRevision: 1, fields: {} }, { key: null })).status, 400);
    assert.equal((await edit(db, "evt-edit1", null, { raw: "{nope" })).status, 400);
    const big = await edit(db, "evt-edit1", null, { raw: JSON.stringify({ expectedRevision: 1, fields: { description: "x".repeat(17000) } }) });
    assert.equal(big.status, 413);
  });

  it("429 when the rate limiter refuses", async () => {
    const { db } = await setup();
    const res = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$1" } }, {}, {
      MODERATION_RATE_LIMITER: { limit: async ({ key }) => ({ success: key !== ACTOR }) },
    });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("Retry-After"), "60");
  });

  it("logs every call, refused ones included, with the status and error code", async () => {
    const { db } = await setup();
    await edit(db, "evt-edit1", { expectedRevision: 9, fields: { cost: "$1" } });
    await edit(db, "evt-edit1", { expectedRevision: 1, fields: { endDate: "2030-01-01" } });
    await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$1" } });
    assert.deepEqual(edits(db).map((log) => [log.result_status, log.error_code]), [[412, "revision_mismatch"], [422, "invalid_submission"], [200, null]]);
  });
});

describe("edit through the admin gate", { skip }, () => {
  async function gate(request, db) {
    return handleAdmin(request, { DB: db, ...accessEnv }, await accessOptions());
  }
  const signed = async (id, body, headers = {}) => {
    const token = await accessToken();
    return editRequest(id, body, { headers: { "Cf-Access-Jwt-Assertion": token, Origin: HOST, ...headers } });
  };

  it("a signed-in, same-origin JSON POST edits, and the actor is admin:<email>", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db } = await setup();
    const res = await gate(await signed("evt-edit1", { expectedRevision: 1, fields: { cost: "$61" } }), db);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.equal(edits(db)[0].actor, ACTOR);
  });

  it("415 without a JSON Content-Type (a cross-site form can't post here)", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db } = await setup();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""]) {
      const res = await gate(await signed("evt-edit1", { expectedRevision: 1, fields: { cost: "$1" } }, { "Content-Type": type }), db);
      assert.equal(res.status, 415, type);
      assert.equal((await res.json()).error.code, "unsupported_media_type");
    }
    assert.equal(row(db, "evt-edit1").revision, 1);
    assert.ok(isJsonRequest(new Request(HOST, { method: "POST", headers: { "Content-Type": "Application/JSON; charset=utf-8" } })));
  });

  it("cross-origin is 403 before anything else, unauthenticated is 401, and neither reaches the log", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db } = await setup();
    const cross = await gate(await signed("evt-edit1", { expectedRevision: 1, fields: { cost: "$1" } }, { Origin: "https://evil.example" }), db);
    assert.equal(cross.status, 403);
    assert.equal((await cross.json()).error.code, "cross_origin");
    const anon = await gate(editRequest("evt-edit1", { expectedRevision: 1, fields: { cost: "$1" } }, { headers: { Origin: HOST } }), db);
    assert.equal(anon.status, 401);
    assert.deepEqual(edits(db), []);
  });

  it("405 for GET on edit and POST on history; history answers through the gate", async (t) => {
    t.mock.method(console, "log", () => {});
    const { db } = await setup();
    const token = await accessToken();
    const getEdit = await gate(new Request(`${HOST}/api/admin/events/evt-edit1/edit`, { headers: { "Cf-Access-Jwt-Assertion": token } }), db);
    assert.equal(getEdit.status, 405);
    assert.equal(getEdit.headers.get("Allow"), "POST");
    const postHistory = await gate(
      new Request(`${HOST}/api/admin/history`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": token, Origin: HOST, "Content-Type": "application/json" }, body: "{}" }),
      db
    );
    assert.equal(postHistory.status, 405);
    const history = await gate(new Request(`${HOST}/api/admin/history`, { headers: { "Cf-Access-Jwt-Assertion": token } }), db);
    assert.equal(history.status, 200);
    assert.equal(history.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await history.json(), { items: [], nextCursor: null });
  });
});

describe("GET /api/admin/history", { skip }, () => {
  const history = async (db, query = "") => {
    const res = await handleHistory(new Request(`${HOST}/api/admin/history${query}`), { DB: db });
    return { status: res.status, body: await res.json() };
  };
  const moderate = (db, path, body, key) =>
    handleModeration(
      new Request(`${HOST}${path}`, {
        method: path.endsWith("pending") ? "GET" : "POST",
        headers: { Authorization: "Bearer admin", "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
      { DB: db, MODERATION_ADMIN_TOKEN: "admin", MODERATION_TOKEN: "bot", BOT_PUBLISH_ENABLED: "false" }
    );
  const at = (db, table, id, stamp) => db.sqlite.prepare(`UPDATE ${table} SET created_at = ? WHERE id = ?`).run(stamp, id);

  async function seeded() {
    const { db } = await setup();
    await insertEvent(db, { id: "evt-other", name: "Night Ride", status: "pending", source: "submission", event_date: "2027-06-01", registration_deadline: "2027-05-01" });
    const actor = { version: "test@1" };
    await moderate(db, "/api/moderation/pending"); // list: not in the default view
    await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$70" }, reason: "price" }); // log 1 (edit)
    await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$71" } }); // 412: refused
    await edit(db, "evt-edit1", { expectedRevision: 2, fields: { cost: "$70" } }); // 200, changed nothing
    await moderate(db, "/api/moderation/evt-edit1/publish", { actor, decision: "approve", expectedRevision: 2 }, "p1"); // publish
    await moderate(db, "/api/moderation/evt-edit1/publish", { actor, decision: "approve", expectedRevision: 2 }, "p1"); // replay
    await moderate(db, "/api/moderation/evt-other/reject", { actor, expectedRevision: 1, reasonCodes: ["spam"], publicSummary: "Spam." }, "r1");
    // Distinct, increasing times (the log rows were all written within the same millisecond range).
    const logs = db.sqlite.prepare("SELECT id FROM moderation_log ORDER BY id").all().map((r) => r.id);
    const editLogs = db.sqlite.prepare("SELECT id FROM moderation_edits ORDER BY id").all().map((r) => r.id);
    at(db, "moderation_log", logs[0], "2027-03-01T10:00:00.000Z"); // list
    at(db, "moderation_edits", editLogs[0], "2027-03-01T10:01:00.000Z"); // edit
    at(db, "moderation_edits", editLogs[1], "2027-03-01T10:02:00.000Z"); // refused edit
    at(db, "moderation_edits", editLogs[2], "2027-03-01T10:02:30.000Z"); // no-op edit
    at(db, "moderation_log", logs[1], "2027-03-01T10:03:00.000Z"); // publish
    at(db, "moderation_log", logs[2], "2027-03-01T10:04:00.000Z"); // replay
    at(db, "moderation_log", logs[3], "2027-03-01T10:05:00.000Z"); // reject
    return db;
  }

  it("lists changes that happened, newest first, across both logs, with names and details", async () => {
    const db = await seeded();
    const { status, body } = await history(db);
    assert.equal(status, 200);
    assert.deepEqual(body.items.map((i) => [i.action, i.eventId]), [["reject", "evt-other"], ["publish", "evt-edit1"], ["edit", "evt-edit1"]]);
    const [reject, publish, editItem] = body.items;
    assert.equal(reject.actor, "admin:owner");
    assert.deepEqual(reject.reasonCodes, ["spam"]);
    assert.equal(reject.summary, "Spam.");
    assert.equal(reject.eventName, "Night Ride");
    assert.equal(publish.decision, "approve");
    assert.equal(editItem.actor, ACTOR);
    assert.equal(editItem.summary, "price");
    assert.deepEqual(editItem.changes, { cost: { from: "$50", to: "$70" } });
    assert.equal(editItem.eventName, "Spring Gravel");
    assert.match(editItem.id, /^edit:\d+$/);
    assert.equal(body.nextCursor, null);
  });

  it("include=all adds list calls, refusals and replays", async () => {
    const db = await seeded();
    const { body } = await history(db, "?include=all");
    assert.deepEqual(body.items.map((i) => [i.action, i.status]), [
      ["reject", 200], ["publish", 200], ["publish", 200], ["edit", 200], ["edit", 412], ["edit", 200], ["list_pending", 200],
    ]);
  });

  it("eventId filters both logs", async () => {
    const db = await seeded();
    const { body } = await history(db, "?eventId=evt-edit1");
    assert.deepEqual(body.items.map((i) => i.action), ["publish", "edit"]);
  });

  it("pages with a cursor across both logs, including rows at the same instant", async () => {
    const db = await seeded();
    db.sqlite.exec("UPDATE moderation_log SET created_at = '2027-03-01T11:00:00.000Z'");
    db.sqlite.exec("UPDATE moderation_edits SET created_at = '2027-03-01T11:00:00.000Z'");
    const all = (await history(db, "?include=all")).body.items.map((i) => i.id);
    const seen = [];
    let cursor = null;
    do {
      const { body } = await history(db, `?include=all&limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...body.items.map((i) => i.id));
      cursor = body.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, all);
    assert.equal(new Set(seen).size, seen.length);
  });

  it("400 for a bad limit, include, eventId or cursor", async () => {
    const db = createD1({ schemaOnly: true });
    for (const query of ["?limit=0", "?limit=201", "?limit=x", "?include=some", "?eventId=nope", "?cursor=bad"]) {
      assert.equal((await history(db, query)).status, 400, query);
    }
  });
});

describe("edit: races and Idempotency-Key scope", { skip }, () => {
  const keys = (db) => db.sqlite.prepare("SELECT * FROM idempotency_keys ORDER BY rowid").all().map((r) => ({ ...r }));
  const editAs = (db, actor, id, body, opts = {}) =>
    handleEdit(editRequest(id, body, opts), { DB: db }, { actor, id, path: `/api/admin/events/${id}/edit`, now: () => NOW });

  it("a reject between read and write: 409 not_editable, the row unchanged, no 200 stored or logged", async () => {
    const { db } = await setup();
    // Reject doesn't bump the revision, so only the UPDATE's status guard sees it; the retry then
    // reads the rejected row and answers 409.
    const racing = Object.create(db);
    let raced = false;
    racing.batch = async (statements) => {
      if (!raced) {
        raced = true;
        db.sqlite.exec("UPDATE events SET status = 'rejected' WHERE id = 'evt-edit1'");
      }
      return db.batch(statements);
    };
    const res = await handleEdit(editRequest("evt-edit1", { expectedRevision: 1, fields: { cost: "$9" } }, { key: "race" }), { DB: racing }, {
      actor: ACTOR, id: "evt-edit1", path: "/api/admin/events/evt-edit1/edit", now: () => NOW,
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, "not_editable");
    const stored = row(db, "evt-edit1");
    assert.deepEqual([stored.status, stored.cost_text, stored.revision], ["rejected", "$50", 1]);
    assert.deepEqual(keys(db).map((k) => [k.key, k.response_status]), [["race", 409]], "the lost write's 200 is never stored");
    assert.deepEqual(edits(db).map((e) => e.result_status), [409]);
  });

  it("the same key and body on another event is 422 idempotency_key_reused (the path is in the hash)", async () => {
    const { db } = await setup();
    await insertEvent(db, { id: "evt-edit2", name: "Fall Gravel", status: "pending", source: "submission", event_date: "2027-05-02", registration_deadline: "2027-04-20" });
    const body = { expectedRevision: 1, fields: { cost: "$9" } };
    assert.equal((await edit(db, "evt-edit1", body, { key: "shared" })).status, 200);
    const other = await edit(db, "evt-edit2", body, { key: "shared" });
    assert.equal(other.status, 422);
    assert.equal((await other.json()).error.code, "idempotency_key_reused");
    assert.equal(row(db, "evt-edit2").cost_text, "$50");
  });

  it("keys are per actor: another admin's same key is a new call, not a replay", async () => {
    const { db } = await setup();
    assert.equal((await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$9" } }, { key: "mine" })).status, 200);
    const theirs = await editAs(db, "admin:second@example.com", "evt-edit1", { expectedRevision: 2, fields: { cost: "$10" } }, { key: "mine" });
    assert.equal(theirs.status, 200);
    assert.equal(theirs.headers.get("Idempotent-Replayed"), null);
    assert.deepEqual([row(db, "evt-edit1").cost_text, row(db, "evt-edit1").revision], ["$10", 3]);
  });

  it("an Idempotency-Key over 200 characters is 400; 200 is fine", async () => {
    const { db } = await setup();
    const long = await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$9" } }, { key: "k".repeat(201) });
    assert.equal(long.status, 400);
    assert.equal(row(db, "evt-edit1").cost_text, "$50");
    assert.equal((await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$9" } }, { key: "k".repeat(200) })).status, 200);
  });

  it("isJsonRequest takes application/json only, not other json-ish types", () => {
    for (const type of ["text/json", "application/json-patch+json", "application/x-json", "text/plain; a=application/json"]) {
      assert.equal(isJsonRequest(new Request(HOST, { method: "POST", headers: { "Content-Type": type } })), false, type);
    }
  });
});

describe("history: what the default view leaves out", { skip }, () => {
  const history = async (db, query = "") => (await handleHistory(new Request(`${HOST}/api/admin/history${query}`), { DB: db })).json();
  const moderate = (db, path, body, key, env = {}) =>
    handleModeration(
      new Request(`${HOST}${path}`, {
        method: "POST",
        headers: { Authorization: "Bearer admin", "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify(body),
      }),
      { DB: db, MODERATION_ADMIN_TOKEN: "admin", MODERATION_TOKEN: "bot", BOT_PUBLISH_ENABLED: "false", ...env }
    );
  const actor = { version: "test@1" };

  it("a refused moderation call is hidden by default and shown with include=all", async () => {
    const { db } = await setup();
    const refused = await moderate(db, "/api/moderation/evt-edit1/reject", { actor, expectedRevision: 1, reasonCodes: ["spam"] }, "bad");
    assert.equal(refused.status, 400);
    assert.deepEqual((await history(db)).items, []);
    assert.deepEqual((await history(db, "?include=all")).items.map((i) => [i.action, i.status]), [["reject", 400]]);
  });

  it("eventId filters edits too", async () => {
    const { db } = await setup();
    await insertEvent(db, { id: "evt-edit2", name: "Fall Gravel", status: "pending", source: "submission", event_date: "2027-05-02", registration_deadline: "2027-04-20" });
    await edit(db, "evt-edit1", { expectedRevision: 1, fields: { cost: "$9" } });
    await edit(db, "evt-edit2", { expectedRevision: 1, fields: { cost: "$8" } });
    assert.deepEqual((await history(db, "?eventId=evt-edit2")).items.map((i) => [i.action, i.eventId]), [["edit", "evt-edit2"]]);
    assert.deepEqual((await history(db, "?eventId=evt-edit1")).items.map((i) => [i.action, i.eventId]), [["edit", "evt-edit1"]]);
  });

  it("a success after a 429 with the same key is listed (only earlier 2xx rows hide a replay)", async () => {
    const { db } = await setup();
    const body = { actor, expectedRevision: 1, reasonCodes: ["spam"], publicSummary: "Spam." };
    const limited = await moderate(db, "/api/moderation/evt-edit1/reject", body, "retry", { MODERATION_RATE_LIMITER: { limit: async () => ({ success: false }) } });
    assert.equal(limited.status, 429);
    assert.equal((await moderate(db, "/api/moderation/evt-edit1/reject", body, "retry")).status, 200);
    assert.deepEqual((await history(db)).items.map((i) => [i.action, i.status]), [["reject", 200]]);
  });
});

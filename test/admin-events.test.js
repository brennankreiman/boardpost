// Admin queue PR 2b: GET /api/admin/events (the Published tab) and GET /api/admin/events/:id.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleAdmin } from "../worker/admin/index.js";
import { EVENTS_MAX_LIMIT, MAX_QUERY_CHARS, handleEventList } from "../worker/admin/events.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { insertEvent } from "./fakes/events.js";
import { accessEnv, accessOptions, accessToken } from "./helpers/access.js";

const skip = !hasSqlite && "node:sqlite is not available";
const HOST = "https://board.example";

async function setup() {
  const db = createD1({ schemaOnly: true });
  await insertEvent(db, { id: "evt-b", name: "Bravo Road Race", event_date: "2027-05-10", location: "Hilltown", registration_deadline: "2027-05-01" });
  await insertEvent(db, { id: "evt-a", name: "Alpha Crit", event_date: "2027-05-10", registration_deadline: "2027-05-01" });
  await insertEvent(db, { id: "evt-stage", name: "Stage Race", event_date: "2027-05-01", end_date: "2027-05-04", registration_deadline: "2027-04-20" });
  await insertEvent(db, { id: "evt-late", name: "Éclair Gravel", event_date: "2027-06-20", registration_deadline: "2027-06-01" });
  await insertEvent(db, { id: "evt-pend", name: "alpha crit", name_key: "legacy-key", status: "pending", source: "submission", event_date: "2027-05-10", registration_deadline: "2027-05-01" });
  await insertEvent(db, { id: "evt-gone", name: "Cancelled Cup", status: "cancelled", event_date: "2027-05-10", registration_deadline: "2027-05-01" });
  return { db, env: { DB: db, ...accessEnv } };
}

async function get(env, path, { method = "GET" } = {}) {
  const request = new Request(`${HOST}${path}`, { method, headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: HOST } });
  const res = await handleAdmin(request, env, await accessOptions());
  return { res, body: await res.clone().json().catch(() => null) };
}

const ids = (body) => body.items.map((item) => item.id);

describe("GET /api/admin/events", { skip }, () => {
  it("lists published events by date, then name, with revision, status and the editable fields", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const { res, body } = await get(env, "/api/admin/events");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
    assert.deepEqual(ids(body), ["evt-stage", "evt-a", "evt-b", "evt-late"]);
    assert.equal(body.nextCursor, null);
    const bravo = body.items.find((item) => item.id === "evt-b");
    assert.deepEqual(
      [bravo.status, bravo.revision, bravo.name, bravo.eventDate, bravo.endDate, bravo.registrationDeadline, bravo.cost, bravo.category, bravo.location],
      ["published", 1, "Bravo Road Race", "2027-05-10", null, "2027-05-01", "$50", "Gravel", "Hilltown"]
    );
    assert.equal(body.items.find((item) => item.id === "evt-stage").endDate, "2027-05-04");
  });

  it("status picks pending, rejected or cancelled instead", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    assert.deepEqual(ids((await get(env, "/api/admin/events?status=pending")).body), ["evt-pend"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?status=cancelled")).body), ["evt-gone"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?status=rejected")).body), []);
  });

  // A stored key from an older normalization lets two live rows share a name (see duplicatesFor).
  it("duplicates[] name the other live event on the same date", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const { body } = await get(env, "/api/admin/events?q=alpha");
    assert.deepEqual(ids(body), ["evt-a"]);
    assert.deepEqual(body.items[0].duplicates, [{ id: "evt-pend", status: "pending", match: "name", name: "alpha crit", eventDate: "2027-05-10" }]);
  });

  it("q matches the name or location case-insensitively, or the exact id", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    assert.deepEqual(ids((await get(env, "/api/admin/events?q=ROAD")).body), ["evt-b"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?q=hilltown")).body), ["evt-b"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?q=evt-late")).body), ["evt-late"]);
    // Case folding is ASCII only (SQLite's lower()); other letters match as typed.
    assert.deepEqual(ids((await get(env, `/api/admin/events?q=${encodeURIComponent("ÉCLAIR")}`)).body), ["evt-late"]);
    assert.deepEqual(ids((await get(env, `/api/admin/events?q=${encodeURIComponent("éclair")}`)).body), []);
    assert.deepEqual(ids((await get(env, "/api/admin/events?q=%25")).body), [], "% is not a wildcard");
    assert.deepEqual(ids((await get(env, "/api/admin/events?q=%20%20")).body).length, 4, "a blank q doesn't filter");
  });

  it("from keeps multi-day events that are still running; to bounds the start", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    assert.deepEqual(ids((await get(env, "/api/admin/events?from=2027-05-04")).body), ["evt-stage", "evt-a", "evt-b", "evt-late"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?from=2027-05-05")).body), ["evt-a", "evt-b", "evt-late"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?from=2027-05-05&to=2027-05-10")).body), ["evt-a", "evt-b"]);
    assert.deepEqual(ids((await get(env, "/api/admin/events?to=2027-05-09")).body), ["evt-stage"]);
  });

  it("pages with a cursor through rows that share a date", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const seen = [];
    let cursor = null;
    do {
      const { body } = await get(env, `/api/admin/events?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      assert.equal(body.items.length, 1);
      seen.push(...ids(body));
      cursor = body.nextCursor;
    } while (cursor && seen.length < 10);
    assert.deepEqual(seen, ["evt-stage", "evt-a", "evt-b", "evt-late"]);
  });

  it("from reaches back the full 14 days: an event starting 13 days before from, ending on from, is listed", async () => {
    const db = createD1({ schemaOnly: true });
    await insertEvent(db, { id: "evt-long", name: "Fortnight Tour", event_date: "2027-04-21", end_date: "2027-05-04", registration_deadline: "2027-04-01" });
    await insertEvent(db, { id: "evt-done", name: "Ended Tour", event_date: "2027-04-20", end_date: "2027-05-03", registration_deadline: "2027-04-01" });
    const list = async (query) => ids(await (await handleEventList(new Request(`${HOST}/api/admin/events?${query}`), { DB: db })).json());
    assert.deepEqual(await list("from=2027-05-04"), ["evt-long"]);
    assert.deepEqual(await list("from=2027-05-05"), []);
  });

  it("a cursor ending on a non-ASCII name resumes after it (the cursor is UTF-8)", async () => {
    const db = createD1({ schemaOnly: true });
    await insertEvent(db, { id: "evt-u1", name: "Éclair A", event_date: "2027-06-20", registration_deadline: "2027-06-01" });
    await insertEvent(db, { id: "evt-u2", name: "Éclair B", event_date: "2027-06-20", registration_deadline: "2027-06-01" });
    await insertEvent(db, { id: "evt-u3", name: "Ñandú Ride", event_date: "2027-06-20", registration_deadline: "2027-06-01" });
    const seen = [];
    let cursor = null;
    do {
      const page = await (await handleEventList(new Request(`${HOST}/api/admin/events?limit=1${cursor ? `&cursor=${cursor}` : ""}`), { DB: db })).json();
      seen.push(...ids(page));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 10);
    assert.deepEqual(seen, ["evt-u1", "evt-u2", "evt-u3"]);
  });

  it("a cursor survives a non-ASCII name (names sort by code point)", async () => {
    const db = createD1({ schemaOnly: true });
    await insertEvent(db, { id: "evt-x1", name: "Éclair Gravel", event_date: "2027-06-20", registration_deadline: "2027-06-01" });
    await insertEvent(db, { id: "evt-x2", name: "Zed Gravel", event_date: "2027-06-20", registration_deadline: "2027-06-01" });
    const first = await (await handleEventList(new Request(`${HOST}/api/admin/events?limit=1`), { DB: db })).json();
    const second = await (await handleEventList(new Request(`${HOST}/api/admin/events?limit=1&cursor=${first.nextCursor}`), { DB: db })).json();
    assert.deepEqual([ids(first), ids(second)], [["evt-x2"], ["evt-x1"]]);
  });

  it("400 for a bad status, board, q, date, range, limit or cursor", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const cases = [
      ["status=live", "invalid_query"],
      ["board=local", "invalid_board"],
      [`q=${"x".repeat(MAX_QUERY_CHARS + 1)}`, "invalid_query"],
      ["from=2027-5-1", "invalid_date"],
      ["to=tomorrow", "invalid_date"],
      ["from=2027-06-01&to=2027-05-01", "invalid_range"],
      ["limit=0", "invalid_query"],
      [`limit=${EVENTS_MAX_LIMIT + 1}`, "invalid_query"],
      ["limit=1.5", "invalid_query"],
      ["cursor=nope", "invalid_cursor"],
      [`cursor=${btoa(JSON.stringify(["2027-05-10", "x"]))}`, "invalid_cursor"],
      [`cursor=${btoa(JSON.stringify(["someday", "x", "evt-a"]))}`, "invalid_cursor"],
      [`cursor=${btoa(JSON.stringify(["2027-05-10", 7, "evt-a"]))}`, "invalid_cursor"],
    ];
    for (const [query, code] of cases) {
      const { res, body } = await get(env, `/api/admin/events?${query}`);
      assert.equal(res.status, 400, query);
      assert.equal(body.error.code, code, query);
    }
    assert.equal((await get(env, `/api/admin/events?q=${"x".repeat(MAX_QUERY_CHARS)}`)).res.status, 200);
  });

  it("503 without a DB binding", async (t) => {
    t.mock.method(console, "error", () => {});
    const res = await handleEventList(new Request(`${HOST}/api/admin/events`), {});
    assert.equal(res.status, 503);
  });
});

describe("GET /api/admin/events/:id", { skip }, () => {
  it("returns one event in any status, with its revision; 404 for an unknown id", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const { res, body } = await get(env, "/api/admin/events/evt-gone");
    assert.equal(res.status, 200);
    assert.deepEqual([body.event.id, body.event.status, body.event.revision, body.event.name], ["evt-gone", "cancelled", 1, "Cancelled Cup"]);
    const pend = await get(env, "/api/admin/events/evt-pend");
    assert.deepEqual(pend.body.event.duplicates.map((d) => [d.id, d.name, d.match]), [["evt-a", "Alpha Crit", "name"]]);
    const missing = await get(env, "/api/admin/events/evt-none");
    assert.equal(missing.res.status, 404);
    assert.equal(missing.body.error.code, "not_found");
    assert.equal(missing.res.headers.get("Cache-Control"), "no-store");
  });

  it("405 for POST on the list and on one event; edit still routes", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    for (const path of ["/api/admin/events", "/api/admin/events/evt-a"]) {
      const { res } = await get(env, path, { method: "POST" });
      assert.equal(res.status, 405, path);
      assert.equal(res.headers.get("Allow"), "GET, HEAD");
    }
    assert.equal((await get(env, "/api/admin/events/evt-a/edit")).res.status, 405);
  });

  it("signed out is 401", async (t) => {
    t.mock.method(console, "log", () => {});
    const { env } = await setup();
    const res = await handleAdmin(new Request(`${HOST}/api/admin/events`), env, await accessOptions());
    assert.equal(res.status, 401);
  });
});

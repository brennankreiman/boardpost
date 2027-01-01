import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleEvents, MAX_EVENTS, EVENTS_CACHE_CONTROL } from "../worker/events.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./helpers/d1-sqlite.js";

const host = "https://board.example";
const now = new Date("2027-03-01T12:00:00Z");

function insert(db, overrides = {}) {
  const row = {
    id: `evt-${Math.random().toString(16).slice(2, 10)}`,
    board: "events",
    sport: "cycling",
    name: "Spring Gravel",
    event_date: "2027-04-01",
    registration_deadline: "2027-03-20",
    cost_text: "$50",
    category: "Gravel",
    location: null,
    registration_url: null,
    more_info_url: null,
    description: null,
    source: "seed",
    status: "published",
    published_by: "import",
    published_at: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
  if (row.status !== "published" && !("published_at" in overrides)) row.published_at = null;
  row.name_key = normalizeName(row.name);
  row.url_key = row.registration_url ? normalizeUrl(row.registration_url) : null;
  const keys = Object.keys(row);
  db.sqlite
    .prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .run(...keys.map((key) => row[key]));
  return row;
}

async function get(env, query = "") {
  const res = await handleEvents(new Request(`${host}/api/events${query}`), env, { now });
  return { res, body: await res.json() };
}

describe("GET /api/events", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  let env;
  beforeEach(() => {
    env = { DB: createD1({ schemaOnly: true }) }; // schema only; 0002 data is tested in import-year-files
  });

  it("returns published rows in today's event shape plus sport, with the cache header", async () => {
    insert(env.DB, {
      id: "evt-full",
      name: "Full Event",
      location: "Ukiah, CA",
      registration_url: "https://example.com/reg",
      more_info_url: "https://example.com/info",
      description: "Bring lights.",
      source: "submission",
    });
    insert(env.DB, { id: "evt-bare", name: "Bare Event", event_date: "2027-04-02" });

    const { res, body } = await get(env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), EVENTS_CACHE_CONTROL);
    assert.equal(body.truncated, false);
    assert.deepEqual(body.events, [
      {
        id: "evt-full",
        sport: "cycling",
        name: "Full Event",
        eventDate: "2027-04-01",
        endDate: null,
        registrationDeadline: "2027-03-20",
        cost: "$50",
        category: "Gravel",
        location: "Ukiah, CA",
        registrationUrl: "https://example.com/reg",
        moreInfoUrl: "https://example.com/info",
        description: "Bring lights.",
        source: "submission",
      },
      {
        id: "evt-bare",
        sport: "cycling",
        name: "Bare Event",
        eventDate: "2027-04-02",
        endDate: null,
        registrationDeadline: "2027-03-20",
        cost: "$50",
        category: "Gravel",
        source: "seed",
      },
    ]);
  });

  it("serves only published rows on the events board", async () => {
    insert(env.DB, { id: "evt-pub", name: "Published" });
    insert(env.DB, { id: "evt-pend", name: "Pending", status: "pending", published_by: null });
    insert(env.DB, { id: "evt-rej", name: "Rejected", status: "rejected", published_by: null });
    insert(env.DB, { id: "evt-can", name: "Cancelled", status: "cancelled" });
    insert(env.DB, { id: "evt-local", name: "Local", board: "local" });
    const { body } = await get(env);
    assert.deepEqual(body.events.map((e) => e.id), ["evt-pub"]);
  });

  it("sorts by date, then name, then id", async () => {
    insert(env.DB, { id: "evt-c", name: "B", event_date: "2027-04-02" });
    insert(env.DB, { id: "evt-b", name: "B", event_date: "2027-04-01", registration_url: "https://b.example/1" });
    insert(env.DB, { id: "evt-a", name: "B", event_date: "2027-04-01", status: "cancelled" });
    insert(env.DB, { id: "evt-z", name: "A", event_date: "2027-04-01" });
    insert(env.DB, { id: "evt-y", name: "C", event_date: "2027-04-01" });
    const { body } = await get(env);
    assert.deepEqual(body.events.map((e) => e.id), ["evt-z", "evt-b", "evt-y", "evt-c"]);
  });

  it("defaults to today (UTC) onward when neither bound is given", async () => {
    insert(env.DB, { id: "evt-past", name: "Past", event_date: "2027-02-28" });
    insert(env.DB, { id: "evt-today", name: "Today", event_date: "2027-03-01" });
    const { body } = await get(env);
    assert.deepEqual(body.events.map((e) => e.id), ["evt-today"]);
  });

  it("treats from and to as inclusive; only `to` has no lower bound; only `from` has no upper bound", async () => {
    insert(env.DB, { id: "evt-1", name: "One", event_date: "2026-05-01" });
    insert(env.DB, { id: "evt-2", name: "Two", event_date: "2027-05-01" });
    insert(env.DB, { id: "evt-3", name: "Three", event_date: "2028-05-01" });
    assert.deepEqual((await get(env, "?from=2027-05-01&to=2027-05-01")).body.events.map((e) => e.id), ["evt-2"]);
    assert.deepEqual((await get(env, "?to=2027-05-01")).body.events.map((e) => e.id), ["evt-1", "evt-2"]);
    assert.deepEqual((await get(env, "?from=2027-05-01")).body.events.map((e) => e.id), ["evt-2", "evt-3"]);
  });

  it("filters by sport and accepts board=events", async () => {
    insert(env.DB, { id: "evt-1" });
    const { res, body } = await get(env, "?board=events&sport=cycling");
    assert.equal(res.status, 200);
    assert.deepEqual(body.events.map((e) => e.id), ["evt-1"]);
  });

  it(`caps the list at ${MAX_EVENTS} rows and sets truncated`, async () => {
    const stmt = env.DB.sqlite.prepare(
      `INSERT INTO events (id, name, event_date, registration_deadline, cost_text, category, source,
         status, published_by, published_at, name_key)
       VALUES (?, ?, '2027-06-01', '2027-05-01', '$1', 'Road', 'seed', 'published', 'import',
         '2027-01-01T00:00:00.000Z', ?)`
    );
    for (let i = 0; i <= MAX_EVENTS; i += 1) {
      const name = `Event ${String(i).padStart(4, "0")}`;
      stmt.run(`evt-${i}`, name, normalizeName(name));
    }
    const { body } = await get(env);
    assert.equal(body.events.length, MAX_EVENTS);
    assert.equal(body.truncated, true);
    assert.equal(body.events.at(-1).name, `Event ${String(MAX_EVENTS - 1).padStart(4, "0")}`);
  });

  for (const [query, code] of [
    ["?board=local", "invalid_board"],
    ["?board=", "invalid_board"],
    ["?sport=running", "invalid_sport"],
    ["?sport=Cycling", "invalid_sport"],
    ["?from=2027-02-30", "invalid_date"],
    ["?to=27-01-01", "invalid_date"],
    ["?from=", "invalid_date"],
    ["?from=2027-05-02&to=2027-05-01", "invalid_range"],
  ]) {
    it(`returns 400 ${code} for ${query}`, async () => {
      const { res, body } = await get(env, query);
      assert.equal(res.status, 400);
      assert.equal(body.error.code, code);
      assert.equal(typeof body.error.message, "string");
    });
  }

  it("returns 405 for other methods", async () => {
    const res = await handleEvents(new Request(`${host}/api/events`, { method: "POST", body: "{}" }), env, { now });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("Allow"), "GET, HEAD");
    assert.equal((await res.json()).error.code, "method_not_allowed");
  });

  it("returns 503 unavailable without a DB binding or when D1 fails", async () => {
    assert.equal((await get({}, "")).res.status, 503);
    const broken = { DB: { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("boom"); } }) }) } };
    const { res, body } = await get(broken, "");
    assert.equal(res.status, 503);
    assert.equal(body.error.code, "unavailable");
  });

  it("is routed by the Worker on the asset-serving envs", async () => {
    insert(env.DB, { id: "evt-routed", event_date: "2099-01-01" });
    const assets = { fetch: async () => new Response("asset") };
    const res = await worker.fetch(new Request(`${host}/api/events`), { ...env, ASSETS: assets });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).events.map((e) => e.id), ["evt-routed"]);
  });

  it("reads the list query's order from the index, with no temporary sort", () => {
    for (const where of [
      "board = 'events' AND status = 'published' AND event_date >= '2027-01-01'",
      "board = 'events' AND status = 'published' AND sport = 'cycling' AND event_date >= '2027-01-01' AND event_date <= '2027-12-31'",
      "board = 'events' AND status = 'published' AND event_date <= '2027-12-31'",
    ]) {
      const plan = env.DB.sqlite
        .prepare(`EXPLAIN QUERY PLAN SELECT * FROM events WHERE ${where} ORDER BY event_date, name, id LIMIT 1001`)
        .all()
        .map((step) => step.detail)
        .join("\n");
      assert.match(plan, /events_board_status_date/, plan);
      assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
    }
  });
});

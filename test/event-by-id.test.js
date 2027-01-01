import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { handleEvents, EVENTS_CACHE_CONTROL } from "../worker/events.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const host = "https://board.example";

function insert(db, overrides = {}) {
  const row = {
    id: "evt-a1b2c3d4",
    board: "events",
    sport: "cycling",
    name: "Spring Gravel",
    event_date: "2026-04-01",
    registration_deadline: "2026-03-20",
    cost_text: "$50",
    category: "Gravel",
    location: null,
    registration_url: null,
    more_info_url: null,
    description: null,
    source: "submission",
    status: "published",
    published_by: "admin:owner",
    published_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
  if (row.status !== "published" && !("published_at" in overrides)) row.published_at = null;
  row.name_key = normalizeName(row.name);
  row.url_key = row.registration_url ? normalizeUrl(row.registration_url) : null;
  const keys = Object.keys(row);
  db.sqlite.prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((key) => row[key]));
  return row;
}

async function get(env, path, init) {
  const res = await handleEvents(new Request(`${host}${path}`, init), env, { now: new Date("2027-03-01T12:00:00Z") });
  return { res, body: res.status === 204 ? null : await res.json() };
}

describe("GET /api/events/:id", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  let env;
  beforeEach(() => {
    env = { DB: createD1({ schemaOnly: true }) };
  });

  it("returns a published event in the list's item shape, past events included, with the list's cache header", async () => {
    insert(env.DB, { location: "Ukiah, CA", registration_url: "https://example.com/reg", description: "Bring lights." });
    const { res, body } = await get(env, "/api/events/evt-a1b2c3d4");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), EVENTS_CACHE_CONTROL);
    assert.equal(res.headers.get("Content-Type"), "application/json");

    // Same object as the list returns for this row (the list needs a range that includes it).
    const list = await get(env, "/api/events?to=2026-12-31");
    assert.deepEqual(body, { event: list.body.events[0] });
    assert.deepEqual(body.event, {
      id: "evt-a1b2c3d4",
      sport: "cycling",
      name: "Spring Gravel",
      eventDate: "2026-04-01",
      endDate: null,
      registrationDeadline: "2026-03-20",
      cost: "$50",
      category: "Gravel",
      location: "Ukiah, CA",
      registrationUrl: "https://example.com/reg",
      description: "Bring lights.",
      source: "submission",
    });
  });

  for (const [label, overrides] of [
    ["pending", { status: "pending" }],
    ["rejected", { status: "rejected" }],
    ["cancelled (unpublished)", { status: "cancelled", published_at: "2026-01-01T00:00:00.000Z" }],
    ["on the local board", { board: "local" }],
  ]) {
    it(`is the same 404 for an event that is ${label}`, async () => {
      insert(env.DB, overrides);
      const { res, body } = await get(env, "/api/events/evt-a1b2c3d4");
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("Cache-Control"), "no-store");
      assert.deepEqual(body, { error: { code: "not_found", message: "No published event has this id." } });
    });
  }

  it("is the same 404 for an unknown or malformed id, without reading D1", async () => {
    const queries = [];
    const spy = { DB: { prepare: (sql) => (queries.push(sql), env.DB.prepare(sql)) } };
    for (const path of ["/api/events/evt-ffffffff", "/api/events/", "/api/events/EVT-1", "/api/events/evt-1/extra", "/api/events/evt-%27x", "/api/events/x".padEnd(60, "y")]) {
      const { res, body } = await get(spy, path);
      assert.equal(res.status, 404, path);
      assert.equal(body.error.code, "not_found", path);
    }
    assert.equal(queries.length, 1, "only the well-formed id reaches D1");
  });

  it("returns 405 for other methods and 503 without a DB or when D1 fails", async () => {
    const post = await get(env, "/api/events/evt-a1b2c3d4", { method: "POST" });
    assert.equal(post.res.status, 405);
    assert.equal(post.res.headers.get("Allow"), "GET, HEAD");

    assert.equal((await get({}, "/api/events/evt-a1b2c3d4")).res.status, 503);
    env.DB.failNext({ match: /WHERE id = \?/ });
    const failed = await get(env, "/api/events/evt-a1b2c3d4");
    assert.equal(failed.res.status, 503);
    assert.equal(failed.body.error.code, "unavailable");
  });

  it("is routed by the Worker, and never falls through to the assets", async () => {
    insert(env.DB);
    const assets = { fetch: () => assert.fail("must not reach ASSETS") };
    const res = await worker.fetch(new Request(`${host}/api/events/evt-a1b2c3d4`), { ...env, ASSETS: assets });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).event.id, "evt-a1b2c3d4");
    const missing = await worker.fetch(new Request(`${host}/api/events/evt-00000000`), { ...env, ASSETS: assets });
    assert.equal(missing.status, 404);
  });
});

describe("unhandled errors never reach Cloudflare's 1101 page", () => {
  const boom = () => {
    throw new Error("boom");
  };
  const quiet = (t) => t.mock.method(console, "error", () => {});

  it("an /api path answers JSON 500 internal with no-store", async (t) => {
    quiet(t);
    // handleEvents turns D1 errors into 503 itself, so throw from outside it: reading env.DB.
    const thrown = await worker.fetch(new Request(`${host}/api/events`), {
      get DB() {
        return boom();
      },
      ASSETS: {},
    });
    assert.equal(thrown.status, 500);
    assert.equal(thrown.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await thrown.json(), { error: { code: "internal", message: "Something went wrong. Try again in a moment." } });
  });

  it("any other path answers the site's 500 page, not the 404 page", async (t) => {
    const logged = quiet(t);
    const res = await worker.fetch(new Request(`${host}/some/missing/page`), { ASSETS: { fetch: boom } });
    assert.equal(res.status, 500);
    assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    const html = await res.text();
    assert.match(html, /<title>Something went wrong — boardpost<\/title>/);
    assert.match(html, /<meta name="robots" content="noindex" \/>/);
    assert.match(html, /href="\/"/);
    // Served at any path, so nothing relative may load.
    assert.doesNotMatch(html, /(href|src)="(?!\/|#|https:)/);
    assert.equal(logged.mock.callCount(), 1);
    assert.match(logged.mock.calls[0].arguments[0], /"message":"unhandled error".*"path":"\/some\/missing\/page".*"error":"boom"/);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker, { runNightly } from "../worker/index.js";
import { buildExport, exportToR2, indexFileText, pruneIdempotencyKeys, toYearFileEvent, IDEMPOTENCY_RETENTION_DAYS } from "../worker/nightly.js";
import { normalizeName } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const skip = !hasSqlite && "node:sqlite is not available";
const now = new Date("2027-03-10T03:17:00.000Z");

/** In-memory R2 bucket with paged list(), to exercise the cursor loop. */
function memoryBucket({ pageSize = 1000 } = {}) {
  const objects = new Map();
  const puts = [];
  return {
    puts,
    async put(key, value, options) {
      puts.push({ key, options });
      objects.set(key, String(value));
    },
    async list({ prefix = "", cursor } = {}) {
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = keys.slice(start, start + pageSize);
      const truncated = start + pageSize < keys.length;
      return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? String(start + pageSize) : undefined };
    },
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
    text: (key) => objects.get(key),
    keys: () => [...objects.keys()].sort(),
  };
}

function insert(db, overrides) {
  const row = {
    board: "events",
    sport: "cycling",
    registration_deadline: "2027-01-01",
    cost_text: "$1",
    category: "Road",
    source: "submission",
    status: "published",
    published_by: "admin:owner",
    published_at: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
  if (row.status === "pending" || row.status === "rejected") {
    row.published_by = null;
    row.published_at = null;
  }
  row.name_key = normalizeName(row.name);
  const keys = Object.keys(row);
  db.sqlite.prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k]));
}

describe("nightly R2 export", { skip }, () => {
  it("exports only published events on the events board, grouped by year, in board order, in the year-file key order", async () => {
    const db = createD1({ schemaOnly: true });
    insert(db, { id: "evt-b", name: "Beta", event_date: "2028-02-01", description: "Bring lights", more_info_url: "https://example.com/i", registration_url: "https://example.com/r", location: "Here" });
    insert(db, { id: "evt-a", name: "Alpha", event_date: "2028-02-01" });
    insert(db, { id: "evt-c", name: "Gamma", event_date: "2026-05-01", source: "seed" });
    insert(db, { id: "evt-p", name: "Pending", event_date: "2026-05-01", status: "pending" });
    insert(db, { id: "evt-r", name: "Rejected", event_date: "2026-05-01", status: "rejected" });
    insert(db, { id: "evt-x", name: "Cancelled", event_date: "2029-05-01", status: "cancelled" });
    insert(db, { id: "evt-l", name: "Local", event_date: "2030-05-01", board: "local" });

    const files = await buildExport(db);
    assert.deepEqual([...files.keys()], ["index.json", "2026.json", "2028.json"]);
    assert.equal(files.get("index.json"), '{\n  "years": [2026, 2028]\n}\n');
    const y2028 = JSON.parse(files.get("2028.json"));
    assert.deepEqual(y2028.map((e) => e.id), ["evt-a", "evt-b"]);
    assert.deepEqual(Object.keys(y2028[1]), [
      "id", "name", "eventDate", "registrationDeadline", "cost", "registrationUrl", "moreInfoUrl", "description", "category", "location", "source",
    ]);
    assert.deepEqual(Object.keys(y2028[0]), ["id", "name", "eventDate", "registrationDeadline", "cost", "category", "source"]);
    assert.ok(files.get("2028.json").endsWith("]\n"));
    assert.equal(y2028[0].sport, undefined, "the year-file shape has no sport");
  });

  it("writes a dated snapshot and latest/, as JSON, and deletes latest/ year files that no longer have events", async () => {
    const db = createD1({ schemaOnly: true });
    insert(db, { id: "evt-a", name: "Alpha", event_date: "2027-02-01" });
    const bucket = memoryBucket({ pageSize: 1 });
    await bucket.put("latest/events/2019.json", "[]\n");
    await bucket.put("snapshots/2019-01-01/events/2019.json", "[]\n");
    const result = await exportToR2({ DB: db, BACKUPS: bucket }, { now });
    assert.deepEqual(result, { date: "2027-03-10", files: 2, staleDeleted: 1 });
    assert.deepEqual(bucket.keys(), [
      "latest/events/2027.json",
      "latest/events/index.json",
      "snapshots/2019-01-01/events/2019.json",
      "snapshots/2027-03-10/events/2027.json",
      "snapshots/2027-03-10/events/index.json",
    ]);
    assert.equal(bucket.text("latest/events/index.json"), indexFileText([2027]));
    assert.ok(bucket.puts.slice(2).every((p) => p.options.httpMetadata.contentType === "application/json; charset=utf-8"));
  });

  it("an empty board exports an index with no years", async () => {
    const bucket = memoryBucket();
    await exportToR2({ DB: createD1({ schemaOnly: true }), BACKUPS: bucket }, { now });
    assert.equal(bucket.text("latest/events/index.json"), '{\n  "years": []\n}\n');
  });

  it("is skipped without the bucket or D1", async () => {
    assert.deepEqual(await exportToR2({ DB: {} }, { now }), { skipped: "backups_not_configured" });
    assert.deepEqual(await exportToR2({ BACKUPS: memoryBucket() }, { now }), { skipped: "db_not_configured" });
  });

  it("toYearFileEvent omits empty optional fields", () => {
    assert.deepEqual(toYearFileEvent({ id: "e", name: "N", event_date: "2027-01-01", registration_deadline: "2027-01-01", cost_text: "$1", category: "Road", location: "", source: "seed", registration_url: null }), {
      id: "e", name: "N", eventDate: "2027-01-01", registrationDeadline: "2027-01-01", cost: "$1", category: "Road", source: "seed",
    });
  });
});

describe("nightly idempotency prune", { skip }, () => {
  it(`deletes records older than ${IDEMPOTENCY_RETENTION_DAYS} days and keeps the rest`, async () => {
    const db = createD1({ schemaOnly: true });
    const put = (key, createdAt) =>
      db.sqlite
        .prepare("INSERT INTO idempotency_keys (actor, key, request_hash, response_status, response_body, created_at) VALUES ('admin:owner', ?, 'h', 200, '{}', ?)")
        .run(key, createdAt);
    put("old", "2027-02-08T03:16:59.999Z");
    put("edge", "2027-02-08T03:17:00.000Z");
    put("new", "2027-03-09T00:00:00.000Z");
    const result = await pruneIdempotencyKeys({ DB: db }, { now });
    assert.deepEqual(result, { cutoff: "2027-02-08T03:17:00.000Z", deleted: 1 });
    assert.deepEqual(db.sqlite.prepare("SELECT key FROM idempotency_keys ORDER BY key").all().map((r) => r.key), ["edge", "new"]);
  });
});

describe("runNightly", { skip }, () => {
  it("runs every job, and one failing job neither stops the others nor goes unreported", async () => {
    const db = createD1({ schemaOnly: true });
    insert(db, { id: "evt-a", name: "Alpha", event_date: "2027-02-01" });
    const bucket = memoryBucket();
    bucket.put = async () => {
      throw new Error("R2 down");
    };
    db.sqlite.prepare("INSERT INTO idempotency_keys (actor, key, request_hash, response_status, response_body, created_at) VALUES ('a', 'k', 'h', 200, '{}', '2000-01-01T00:00:00.000Z')").run();
    await assert.rejects(runNightly({ DB: db, BACKUPS: bucket }, { now }), /nightly jobs failed: r2Export/);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM idempotency_keys").get().n, 0, "the prune still ran");
  });

  it("is what the scheduled handler runs", async () => {
    const db = createD1({ schemaOnly: true });
    const bucket = memoryBucket();
    const waited = [];
    await worker.scheduled({ cron: "17 3 * * *" }, { DB: db, BACKUPS: bucket }, { waitUntil: (p) => waited.push(p) });
    const report = await waited[0];
    assert.equal(report.githubIssueRetry.skipped, "github_not_configured");
    assert.equal(report.r2Export.files, 1);
    assert.equal(report.idempotencyPrune.deleted, 0);
    assert.ok(bucket.text("latest/events/index.json"));
  });
});

describe("nightly deploy config", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseJsonc } = await import("./helpers/jsonc.js");
  const config = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  // The top level is the local dev config (never deployed); staging and production are envs.
  const expected = [
    ["dev", config, "boardpost-backups-dev"],
    ["staging", config.env.staging, "boardpost-backups-staging"],
    ["production", config.env.production, "boardpost-backups-production"],
  ];
  for (const [name, env, bucket] of expected) {
    it(`${name}: BACKUPS is ${bucket}, on the nightly cron`, () => {
      assert.deepEqual(env.r2_buckets, [{ binding: "BACKUPS", bucket_name: bucket }]);
      assert.deepEqual(env.triggers, { crons: ["17 3 * * *"] });
    });
  }
});

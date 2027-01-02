import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exportToR2 } from "../worker/nightly.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { askEnvName, main, parseArgs, planRestore, restoreSql, snapshotPrefix, sportForCategory, ROW_COLUMNS } from "../scripts/restore-from-r2.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const skip = !hasSqlite && "node:sqlite is not available";
const BUCKET = "boardpost-backups-dev";
const exportedAt = new Date("2027-03-10T03:17:00.000Z");
const restoredAt = new Date("2027-03-11T09:00:00.000Z");

function memoryBucket() {
  const objects = new Map();
  return {
    async put(key, value) {
      objects.set(key, String(value));
    },
    async list({ prefix = "" } = {}) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).sort().map((key) => ({ key })), truncated: false };
    },
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
    text: (key) => objects.get(key),
    set: (key, text) => objects.set(key, text),
    keys: () => [...objects.keys()].sort(),
  };
}

/** wrangler stand-in: r2 object get reads the bucket; d1 execute runs against the D1 fake. */
function fakeWrangler(db, bucket) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args[0] === "r2") {
      const key = args[3].slice(`${BUCKET}/`.length);
      const text = bucket.text(key);
      if (text == null) throw new Error(`wrangler r2 object get failed: The specified key does not exist. (${key})`);
      return text;
    }
    if (args[0] === "d1" && args.includes("--command")) {
      const sql = args[args.indexOf("--command") + 1];
      return JSON.stringify([{ results: db.sqlite.prepare(sql).all().map((row) => ({ ...row })), success: true }]);
    }
    if (args[0] === "d1" && args.includes("--file")) {
      db.sqlite.exec(readFileSync(args[args.indexOf("--file") + 1], "utf8"));
      return "";
    }
    throw new Error(`unexpected wrangler call ${args.join(" ")}`);
  };
  run.calls = calls;
  run.writes = () => calls.filter((args) => args.includes("--file"));
  return run;
}

function insert(db, overrides = {}) {
  const row = {
    board: "events",
    sport: "cycling",
    name: "Spring Crit",
    event_date: "2027-05-01",
    registration_deadline: "2027-04-20",
    cost_text: "$20",
    category: "Road",
    location: null,
    registration_url: null,
    more_info_url: null,
    description: null,
    source: "submission",
    status: "pending",
    published_by: null,
    published_at: null,
    ...overrides,
  };
  row.name_key ??= normalizeName(row.name);
  row.url_key ??= normalizeUrl(row.registration_url);
  if (row.status === "published") {
    row.published_by ??= "admin:owner";
    row.published_at ??= "2027-02-01T00:00:00.000Z";
  }
  const columns = Object.keys(row);
  db.sqlite.prepare(`INSERT INTO events (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row));
  return row;
}

/** Full schema (all migrations) without the imported year-file rows. */
function emptyD1() {
  const db = createD1();
  db.sqlite.exec("DELETE FROM events");
  return db;
}

const allRows = (db) => db.sqlite.prepare("SELECT * FROM events ORDER BY id").all().map((row) => ({ ...row }));
const rowsFor = (db) => db.sqlite.prepare(`SELECT ${ROW_COLUMNS.join(", ")} FROM events ORDER BY id`).all().map((row) => ({ ...row }));

async function exported(db) {
  const bucket = memoryBucket();
  await exportToR2({ DB: db, BACKUPS: bucket }, { now: exportedAt });
  return bucket;
}

const event = (overrides = {}) => ({
  id: "evt-r1",
  name: "Spring Crit",
  eventDate: "2027-05-01",
  registrationDeadline: "2027-04-20",
  cost: "$20",
  category: "Road",
  source: "submission",
  ...overrides,
});
const asRow = (e, overrides = {}) => ({
  id: e.id,
  board: "events",
  status: "published",
  sport: "cycling",
  revision: 1,
  name: e.name,
  event_date: e.eventDate,
  registration_deadline: e.registrationDeadline,
  cost_text: e.cost,
  category: e.category,
  location: e.location ?? null,
  registration_url: e.registrationUrl ?? null,
  more_info_url: e.moreInfoUrl ?? null,
  description: e.description ?? null,
  source: e.source,
  name_key: normalizeName(e.name),
  url_key: normalizeUrl(e.registrationUrl),
  ...overrides,
});

describe("restore: the plan for each D1 status", () => {
  it("inserts snapshot events missing from D1 and leaves matching published rows alone", () => {
    const a = event({ id: "evt-a" });
    const b = event({ id: "evt-b", name: "Gravel Grinder", category: "Gravel" });
    const plan = planRestore([a, b], [asRow(a)]);
    assert.deepEqual(plan.unchanged, [{ id: "evt-a" }]);
    assert.deepEqual(plan.inserts.map((i) => [i.id, i.sport]), [["evt-b", "cycling"]]);
    assert.deepEqual(plan.updates, []);
  });

  it("sets a published row that differs back to the snapshot, naming the changed fields", () => {
    const a = event({ id: "evt-a", description: "Flat and fast." });
    const plan = planRestore([a], [asRow(a, { cost_text: "$99", description: null, revision: 3 })]);
    assert.equal(plan.updates.length, 1);
    assert.deepEqual(plan.updates[0].changed, ["cost", "description"]);
    assert.equal(plan.updates[0].revision, 3);
  });

  for (const status of ["pending", "rejected", "cancelled"]) {
    it(`never republishes or edits a row that is ${status} in D1`, () => {
      const a = event({ id: "evt-a" });
      const plan = planRestore([a], [asRow(a, { status, cost_text: "$1" })]);
      assert.deepEqual(plan.inserts, []);
      assert.deepEqual(plan.updates, []);
      assert.match(plan.skipped[0].reason, new RegExp(`^${status} in D1`));
    });
  }

  it("leaves every D1 row that is not in the snapshot as is, whatever its status", () => {
    const rows = ["pending", "published", "rejected", "cancelled"].map((status, i) =>
      asRow(event({ id: `evt-k${i}`, name: `Kept ${i}` }), { status })
    );
    const plan = planRestore([], rows);
    assert.deepEqual(plan.kept.map((k) => k.status), ["pending", "published", "rejected", "cancelled"]);
    assert.deepEqual([plan.inserts, plan.updates, plan.skipped], [[], [], []]);
  });

  it("skips an event that would duplicate another live row, and one on another board", () => {
    const a = event({ id: "evt-a", name: "Spring Crit" });
    const b = event({ id: "evt-b", name: "Other", eventDate: "2027-06-01" });
    const pendingTwin = asRow(event({ id: "evt-p", name: "SPRING  crit" }), { status: "pending" });
    const localB = asRow(b, { board: "local" });
    const plan = planRestore([a, b], [pendingTwin, localB]);
    assert.deepEqual(plan.skipped.map((s) => s.id), ["evt-a", "evt-b"]);
    assert.match(plan.skipped[0].reason, /pending evt-p/);
    assert.match(plan.skipped[1].reason, /local board/);
  });

  it("a rejected or cancelled twin does not block the insert (the indexes cover live rows only)", () => {
    const a = event({ id: "evt-a" });
    const plan = planRestore([a], [asRow(event({ id: "evt-x" }), { status: "rejected" }), asRow(event({ id: "evt-y" }), { status: "cancelled" })]);
    assert.deepEqual(plan.inserts.map((i) => i.id), ["evt-a"]);
  });

  it("finds the sport from the category, and skips a category no sport has", () => {
    assert.equal(sportForCategory("Cyclocross"), "cycling");
    assert.equal(sportForCategory("Curling"), null);
    const plan = planRestore([event({ id: "evt-a", category: "Curling" })], []);
    assert.match(plan.skipped[0].reason, /matches no single sport/);
  });
});

describe("restore: the SQL", { skip }, () => {
  it("never drops, deletes or changes a status", () => {
    const a = event({ id: "evt-a" });
    const sql = restoreSql(planRestore([a, event({ id: "evt-b", name: "B" })], [asRow(a, { cost_text: "$1" })]), {
      runAt: restoredAt.toISOString(),
      snapshot: "latest",
    });
    assert.doesNotMatch(sql, /\b(DROP|DELETE|ALTER|TRUNCATE|REPLACE)\b/i);
    const setClauses = [...sql.matchAll(/^UPDATE events SET (.*)$/gm)].map((m) => m[1]);
    assert.equal(setClauses.length, 1);
    assert.doesNotMatch(setClauses[0], /\bstatus\b|published_(by|at)/);
  });

  it("leaves a row that changed after the dry run, and is a no-op when run twice", () => {
    const db = emptyD1();
    const kept = insert(db, { id: "evt-a", status: "published", cost_text: "$1" });
    const plan = planRestore([event({ id: "evt-a" }), event({ id: "evt-b", name: "B" })], rowsFor(db));
    const sql = restoreSql(plan, { runAt: restoredAt.toISOString(), snapshot: "latest" });

    // A moderator unpublishes evt-a between the dry run and the write.
    db.sqlite.prepare("UPDATE events SET status = 'cancelled', revision = revision + 1 WHERE id = 'evt-a'").run();
    db.sqlite.exec(sql);
    db.sqlite.exec(sql);

    const a = db.sqlite.prepare("SELECT status, cost_text, revision FROM events WHERE id = 'evt-a'").get();
    assert.deepEqual({ ...a }, { status: "cancelled", cost_text: kept.cost_text, revision: 2 });
    const b = db.sqlite.prepare("SELECT status, published_by, revision FROM events WHERE id = 'evt-b'").get();
    assert.deepEqual({ ...b }, { status: "published", published_by: "admin:restore", revision: 1 });
    const logs = db.sqlite.prepare("SELECT event_id, actor, action, decision FROM moderation_log").all().map((r) => ({ ...r }));
    assert.deepEqual(logs, [{ event_id: "evt-b", actor: "admin:restore", action: "publish", decision: "restore_insert" }]);
  });

  // Each UPDATE guard on its own: the other one still matches the plan.
  const driftCases = [
    ["only its revision changed (still published)", "UPDATE events SET revision = revision + 1 WHERE id = 'evt-a'", { status: "published", revision: 2 }],
    ["only its status changed (same revision)", "UPDATE events SET status = 'cancelled' WHERE id = 'evt-a'", { status: "cancelled", revision: 1 }],
  ];
  for (const [title, change, expected] of driftCases) {
    it(`leaves a published row whose ${title} after the dry run`, () => {
      const db = emptyD1();
      insert(db, { id: "evt-a", status: "published", cost_text: "$1" });
      const plan = planRestore([event({ id: "evt-a" })], rowsFor(db));
      assert.equal(plan.updates.length, 1);
      db.sqlite.prepare(change).run();
      db.sqlite.exec(restoreSql(plan, { runAt: restoredAt.toISOString(), snapshot: "latest" }));
      const a = db.sqlite.prepare("SELECT status, cost_text, revision FROM events WHERE id = 'evt-a'").get();
      assert.deepEqual({ ...a }, { ...expected, cost_text: "$1" });
      assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM moderation_log").get().n, 0);
    });
  }

  it("does not insert over a live row that appeared after the dry run", () => {
    const db = emptyD1();
    const plan = planRestore([event({ id: "evt-a" })], rowsFor(db));
    insert(db, { id: "evt-new", status: "pending" }); // same name and date, submitted meanwhile
    db.sqlite.exec(restoreSql(plan, { runAt: restoredAt.toISOString(), snapshot: "latest" }));
    assert.deepEqual(allRows(db).map((r) => r.id), ["evt-new"]);
  });
});

describe("restore: round trip (export, wipe the published rows, restore, compare)", { skip }, () => {
  it("brings back every published event byte for byte and touches no other row", async () => {
    const db = createD1(); // all migrations, so the imported year files are published rows
    insert(db, { id: "evt-pub1", status: "published", name: "O'Brien's Crit", registration_url: "https://ex.com/r?a=1&b='x'", description: "Line one.\nLine two -- cash" });
    // A multi-day event: main() must read endDate from the snapshot (allowEndDate) and write it back.
    insert(db, { id: "evt-multi", status: "published", name: "Stage Race", event_date: "2027-06-01", end_date: "2027-06-05", registration_deadline: "2027-05-01" });
    insert(db, { id: "evt-pend", status: "pending", name: "Pending Ride" });
    insert(db, { id: "evt-rej", status: "rejected", name: "Rejected Ride" });
    insert(db, { id: "evt-can", status: "cancelled", name: "Cancelled Ride", published_at: "2027-01-05T00:00:00.000Z", published_by: "admin:owner" });
    insert(db, { id: "evt-loc", board: "local", status: "pending", name: "Local Ride" });

    const before = await exported(db);
    const others = allRows(db).filter((row) => row.status !== "published");
    const publishedCount = allRows(db).filter((row) => row.status === "published").length;
    assert.ok(publishedCount > 10);

    db.sqlite.exec("DELETE FROM events WHERE status = 'published'");
    // Empty board: that night's export would drop latest/ year files, so restore from the snapshot.
    const wrangler = fakeWrangler(db, before);
    const output = [];
    const dry = await main(["--snapshot", "2027-03-10"], { wrangler, bucket: BUCKET, now: restoredAt, log: (l) => output.push(l) });
    assert.equal(dry.written, false);
    assert.equal(wrangler.writes().length, 0, "a dry run never writes");
    assert.equal(dry.plan.inserts.length, publishedCount);
    assert.match(output.join("\n"), new RegExp(`insert as published: ${publishedCount}`));
    assert.match(output.join("\n"), /not in the snapshot, left as is: 4 \(events\/cancelled 1, events\/pending 1, events\/rejected 1, local\/pending 1\)/);
    assert.match(output.at(-1), /Dry run: nothing written/);

    const result = await main(["--snapshot", "2027-03-10", "--write"], { wrangler, bucket: BUCKET, now: restoredAt, log: () => {} });
    assert.equal(result.written, true);
    assert.deepEqual(result.missed, []);
    assert.equal(db.sqlite.prepare("SELECT end_date FROM events WHERE id = 'evt-multi'").get().end_date, "2027-06-05");
    assert.equal(wrangler.writes().length, 1);
    for (const args of wrangler.calls) assert.ok(args.includes("--local") && !args.includes("--remote"), args.join(" "));

    const after = await exported(db);
    for (const key of before.keys().filter((k) => k.startsWith("snapshots/"))) {
      assert.equal(after.text(key), before.text(key), key);
    }
    assert.deepEqual(allRows(db).filter((row) => row.status !== "published"), others);
    const restored = db.sqlite.prepare("SELECT COUNT(*) AS n FROM moderation_log WHERE actor = 'admin:restore' AND decision = 'restore_insert'").get();
    assert.equal(restored.n, publishedCount);

    // Running it again finds everything in place and writes nothing.
    const again = await main(["--snapshot", "latest", "--write"], { wrangler, bucket: BUCKET, now: restoredAt, log: () => {} });
    assert.equal(again.written, false);
    assert.equal(again.plan.unchanged.length, publishedCount);
  });
});

describe("restore: command line", { skip }, () => {
  it("reads latest/ or a dated snapshot", () => {
    assert.equal(snapshotPrefix("latest"), "latest/events/");
    assert.equal(snapshotPrefix("2027-03-10"), "snapshots/2027-03-10/events/");
    assert.throws(() => snapshotPrefix("yesterday"), /--snapshot must be/);
  });

  it("is local unless --remote, and --remote needs a deployed env", () => {
    assert.deepEqual(parseArgs(["--snapshot", "latest"]), { write: false, remote: false, snapshot: "latest" });
    assert.throws(() => parseArgs(["--snapshot", "latest", "--remote"]), /--remote needs --env/);
    assert.throws(() => parseArgs(["--snapshot", "latest", "--remote", "--env", "dev"]), /--remote needs --env/);
    assert.throws(() => parseArgs(["--snapshot", "latest", "--env", "production"]), /--env is only for --remote/);
    assert.throws(() => parseArgs(["--snapshot", "latest", "--remote", "--env", "staging", "--persist-to", "x"]), /only for local/);
    assert.throws(() => parseArgs([]), /--snapshot .* is required/);
    assert.throws(() => parseArgs(["--snapshot", "latest", "--force"]), /unknown option/);
  });

  it("a remote write asks for the env name and writes nothing without it", async () => {
    const db = emptyD1();
    const bucket = memoryBucket();
    bucket.set("latest/events/index.json", '{\n  "years": [2027]\n}\n');
    bucket.set("latest/events/2027.json", `${JSON.stringify([event({ id: "evt-a" })], null, 2)}\n`);
    const wrangler = fakeWrangler(db, bucket);
    const asked = [];
    const result = await main(["--snapshot", "latest", "--remote", "--env", "production", "--write"], {
      wrangler,
      bucket: BUCKET,
      log: () => {},
      confirm: async (env) => (asked.push(env), false),
    });
    assert.deepEqual(asked, ["production"]);
    assert.equal(result.written, false);
    assert.equal(wrangler.writes().length, 0);
    for (const args of wrangler.calls) assert.deepEqual(args.slice(-3), ["--remote", "--env", "production"]);
  });

  it("the confirmation refuses without a terminal on stdin, without asking", { timeout: 2000 }, async () => {
    const output = { write: () => assert.fail("must not prompt") };
    assert.equal(await askEnvName("production", { input: { isTTY: false }, output }), false);
    assert.equal(await askEnvName("production", { input: { isTTY: undefined }, output }), false);
  });

  it("a remote write from a non-interactive shell (the default confirmation) writes nothing", { timeout: 2000 }, async (t) => {
    const db = emptyD1();
    const bucket = memoryBucket();
    bucket.set("latest/events/index.json", '{\n  "years": [2027]\n}\n');
    bucket.set("latest/events/2027.json", `${JSON.stringify([event({ id: "evt-a" })], null, 2)}\n`);
    const wrangler = fakeWrangler(db, bucket);
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    t.after(() => (tty ? Object.defineProperty(process.stdin, "isTTY", tty) : delete process.stdin.isTTY));
    const output = [];
    const result = await main(["--snapshot", "latest", "--remote", "--env", "production", "--write"], {
      wrangler,
      bucket: BUCKET,
      log: (line) => output.push(line),
    });
    assert.equal(result.written, false);
    assert.equal(wrangler.writes().length, 0);
    assert.equal(output.at(-1), "Not confirmed; nothing written.");
  });

  it("refuses a snapshot that fails the year-file checks, before reading D1", async () => {
    const db = emptyD1();
    const bucket = memoryBucket();
    bucket.set("latest/events/index.json", '{\n  "years": []\n}\n');
    const wrangler = fakeWrangler(db, bucket);
    await assert.rejects(main(["--snapshot", "latest", "--write"], { wrangler, bucket: BUCKET, log: () => {} }), /lists no years/);
    bucket.set("latest/events/index.json", '{\n  "years": [2027]\n}\n');
    bucket.set("latest/events/2027.json", `${JSON.stringify([event({ id: "evt-a", eventDate: "2028-01-01" })])}\n`);
    await assert.rejects(main(["--snapshot", "latest", "--write"], { wrangler, bucket: BUCKET, log: () => {} }), /snapshot latest are not importable/);
    assert.equal(wrangler.calls.filter((args) => args[0] === "d1").length, 0);
  });
});

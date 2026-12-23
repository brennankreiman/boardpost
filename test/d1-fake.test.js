import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createD1, hasSqlite, migrationFiles } from "./fakes/d1.js";
import { eventRow, insertEvent } from "./fakes/events.js";

const skip = !hasSqlite && "node:sqlite is not available";

describe("D1 fake: migrations", { skip }, () => {
  it("applies every migration by default, including the 0002 import", async () => {
    const d1 = createD1();
    const { n } = await d1.prepare("SELECT count(*) AS n FROM events").first();
    assert.ok(n > 0, "0002 imports the year files");
    const tables = await d1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").raw();
    for (const name of ["events", "idempotency_keys", "moderation_log"]) assert.ok(tables.flat().includes(name), name);
  });

  it("stops at `through` and starts empty with migrations: false", async () => {
    assert.equal(await createD1({ through: "0001" }).prepare("SELECT count(*) AS n FROM events").first("n"), 0);
    assert.deepEqual(migrationFiles({ through: "0001" }), ["0001_events.sql"]);
    const empty = createD1({ migrations: false });
    assert.equal(await empty.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").first("n"), 0);
  });

  it("enforces foreign keys like D1", async () => {
    const d1 = createD1({ migrations: false });
    await d1.exec("CREATE TABLE a (id TEXT PRIMARY KEY); CREATE TABLE b (a_id TEXT REFERENCES a (id));");
    await assert.rejects(
      d1.prepare("INSERT INTO b VALUES (?)").bind("missing").run(),
      { message: "D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT" },
    );
  });
});

describe("D1 fake: statements", { skip }, () => {
  let d1;
  beforeEach(async () => {
    d1 = createD1({ through: "0001" });
    await insertEvent(d1, { id: "evt-a", name: "Alpha", registration_url: "https://a.example/reg" });
    await insertEvent(d1, { id: "evt-b", name: "Beta", event_date: "2027-05-01" });
  });

  it("all() resolves to { success, results, meta } with plain-object rows", async () => {
    const res = await d1.prepare("SELECT id, name FROM events ORDER BY id").all();
    assert.equal(res.success, true);
    assert.deepEqual(res.results, [{ id: "evt-a", name: "Alpha" }, { id: "evt-b", name: "Beta" }]);
    assert.equal(Object.getPrototypeOf(res.results[0]), Object.prototype);
    assert.equal(res.meta.changes, 0);
    assert.equal(res.meta.changed_db, false);
  });

  it("first() returns the row, a column, or null; a missing column throws D1_COLUMN_NOTFOUND", async () => {
    const stmt = d1.prepare("SELECT id, name FROM events WHERE id = ?");
    assert.deepEqual(await stmt.bind("evt-b").first(), { id: "evt-b", name: "Beta" });
    assert.equal(await stmt.bind("evt-b").first("name"), "Beta");
    assert.equal(await stmt.bind("nope").first(), null);
    assert.equal(await stmt.bind("nope").first("name"), null);
    await assert.rejects(stmt.bind("evt-b").first("nope"), { message: "D1_COLUMN_NOTFOUND: Column not found" });
  });

  it("raw() returns arrays, with column names first on request", async () => {
    const stmt = d1.prepare("SELECT id, name FROM events ORDER BY id LIMIT 1");
    assert.deepEqual(await stmt.raw(), [["evt-a", "Alpha"]]);
    assert.deepEqual(await stmt.raw({ columnNames: true }), [["id", "name"], ["evt-a", "Alpha"]]);
  });

  it("run() reports changes, last_row_id and RETURNING rows", async () => {
    const upd = await d1.prepare("UPDATE events SET cost_text = ? WHERE event_date >= ?").bind("$1", "2027-01-01").run();
    assert.equal(upd.meta.changes, 2);
    assert.equal(upd.meta.changed_db, true);
    const log = d1.prepare(
      "INSERT INTO moderation_log (actor, action, result_status, request_id) VALUES (?, ?, ?, ?) RETURNING id",
    );
    const first = await log.bind("bot:test", "publish", 200, "req-1").run();
    const second = await log.bind("bot:test", "publish", 200, "req-2").run();
    assert.deepEqual(first.results, [{ id: 1 }]);
    assert.equal(second.meta.last_row_id, 2);
    assert.equal(second.meta.changes, 1);
  });

  it("bind() returns a new statement and leaves the original reusable", async () => {
    const stmt = d1.prepare("SELECT name FROM events WHERE id = ?");
    const a = stmt.bind("evt-a");
    const b = stmt.bind("evt-b");
    assert.equal(await a.first("name"), "Alpha");
    assert.equal(await b.first("name"), "Beta");
  });

  it("bind() checks types synchronously like D1 and stores booleans as 1/0", async () => {
    const stmt = d1.prepare("SELECT ? AS v");
    assert.throws(() => stmt.bind(undefined), { message: "D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'" });
    assert.throws(() => stmt.bind({}), { message: "D1_TYPE_ERROR: Type 'object' not supported for value '[object Object]'" });
    assert.throws(() => stmt.bind(1n), /D1_TYPE_ERROR: Type 'bigint'/);
    assert.equal(await stmt.bind(true).first("v"), 1);
    assert.equal(await stmt.bind(null).first("v"), null);
    assert.deepEqual(await stmt.bind(new Uint8Array([1, 2])).first("v"), [1, 2]);
  });

  it("rejects the wrong number of bound values instead of binding NULL", async () => {
    const message = "D1_ERROR: Wrong number of parameter bindings for SQL query.";
    await assert.rejects(d1.prepare("SELECT * FROM events WHERE id = ? AND name = ?").bind("evt-a").all(), { message });
    await assert.rejects(d1.prepare("SELECT * FROM events WHERE id = ?").bind("evt-a", "x").all(), { message });
    await assert.rejects(d1.prepare("SELECT * FROM events WHERE id = ?").all(), { message });
    assert.equal(await d1.prepare("SELECT ?2 AS b, ?1 AS a").bind("x", "y").first("b"), "y");
  });

  it("is lazy: a SQL error rejects when the statement runs, not at prepare()", async () => {
    const stmt = d1.prepare("SELEC 1");
    await assert.rejects(stmt.all(), (error) => {
      assert.equal(error.message, 'D1_ERROR: near "SELEC": syntax error: SQLITE_ERROR');
      assert.equal(error.cause.message, 'near "SELEC": syntax error');
      return true;
    });
  });

  it("refuses SQL transactions: D1 only has batch()", async () => {
    await assert.rejects(d1.prepare("BEGIN TRANSACTION").run(), /D1_ERROR: SQL transactions .* use batch\(\)/);
  });
});

describe("D1 fake: constraint errors from the real schema", { skip }, () => {
  let d1;
  beforeEach(() => {
    d1 = createD1({ through: "0001" });
  });

  it("exact duplicate (board, date, name_key) among live rows: UNIQUE, D1 message", async () => {
    await insertEvent(d1, { name: "Gravel Grinder" });
    await assert.rejects(insertEvent(d1, { name: "gravel  GRINDER", status: "pending" }), (error) => {
      assert.equal(
        error.message,
        "D1_ERROR: UNIQUE constraint failed: events.board, events.event_date, events.name_key: SQLITE_CONSTRAINT",
      );
      assert.match(error.message, /UNIQUE constraint failed/);
      return true;
    });
  });

  it("exact duplicate URL key on the same board and date: UNIQUE on url_key", async () => {
    await insertEvent(d1, { name: "One", registration_url: "https://x.example/reg" });
    await assert.rejects(
      insertEvent(d1, { name: "Two", registration_url: "https://x.example/reg" }),
      { message: "D1_ERROR: UNIQUE constraint failed: events.board, events.event_date, events.url_key: SQLITE_CONSTRAINT" },
    );
  });

  it("rejected and cancelled rows do not block a resubmission (partial index)", async () => {
    await insertEvent(d1, { name: "Comeback", status: "rejected" });
    await insertEvent(d1, { name: "Comeback", status: "cancelled" });
    await insertEvent(d1, { name: "Comeback", status: "pending" });
    assert.equal(await d1.prepare("SELECT count(*) AS n FROM events").first("n"), 3);
  });

  it("primary key, CHECK and NOT NULL failures carry the SQLite text", async () => {
    await insertEvent(d1, { id: "evt-dup" });
    await assert.rejects(insertEvent(d1, { id: "evt-dup", name: "Other" }), {
      message: "D1_ERROR: UNIQUE constraint failed: events.id: SQLITE_CONSTRAINT",
    });
    await assert.rejects(insertEvent(d1, { name: "x".repeat(121) }), {
      message: "D1_ERROR: CHECK constraint failed: length(name) BETWEEN 1 AND 120: SQLITE_CONSTRAINT",
    });
    await assert.rejects(insertEvent(d1, { status: "draft" }), /D1_ERROR: CHECK constraint failed: status IN .*: SQLITE_CONSTRAINT$/);
    await assert.rejects(insertEvent(d1, { cost_text: null }), {
      message: "D1_ERROR: NOT NULL constraint failed: events.cost_text: SQLITE_CONSTRAINT",
    });
  });

  it("published needs published_at (table CHECK)", async () => {
    await assert.rejects(insertEvent(d1, { published_at: null }), /CHECK constraint failed: .*published_at IS NOT NULL.*SQLITE_CONSTRAINT/s);
  });
});

describe("D1 fake: batch, exec, sessions", { skip }, () => {
  let d1;
  beforeEach(() => {
    d1 = createD1({ through: "0001" });
  });

  it("batch() returns one result per statement", async () => {
    const insert = d1.prepare("INSERT INTO moderation_log (actor, action, result_status, request_id) VALUES (?, 'publish', 200, ?)");
    const results = await d1.batch([
      insert.bind("bot:a", "r1"),
      insert.bind("bot:a", "r2"),
      d1.prepare("SELECT count(*) AS n FROM moderation_log"),
    ]);
    assert.equal(results.length, 3);
    assert.equal(results[0].meta.changes, 1);
    assert.deepEqual(results[2].results, [{ n: 2 }]);
  });

  it("batch() is atomic: one failure rolls back every statement", async () => {
    const row = eventRow({ id: "evt-batch", name: "Batch" });
    const keys = Object.keys(row);
    const insert = d1.prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`);
    await assert.rejects(
      d1.batch([
        insert.bind(...keys.map((k) => row[k])),
        d1.prepare("UPDATE events SET github_issue_number = ? WHERE id = ?").bind(7, "evt-batch"),
        insert.bind(...keys.map((k) => row[k])), // same row again
      ]),
      /D1_ERROR: UNIQUE constraint failed/,
    );
    assert.equal(await d1.prepare("SELECT count(*) AS n FROM events").first("n"), 0);
    await d1.batch([insert.bind(...keys.map((k) => row[k]))]); // still usable after a rollback
    assert.equal(await d1.prepare("SELECT count(*) AS n FROM events").first("n"), 1);
  });

  it("batch() refuses statements from another database", async () => {
    const other = createD1({ through: "0001" });
    await assert.rejects(d1.batch([other.prepare("SELECT 1")]), TypeError);
  });

  it("exec() runs several statements and counts them", async () => {
    const res = await d1.exec("CREATE TABLE t (a); INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);");
    assert.equal(res.count, 3);
    assert.equal(await d1.prepare("SELECT count(*) AS n FROM t").first("n"), 2);
  });

  it("withSession() works against the same data", async () => {
    await insertEvent(d1, { id: "evt-s" });
    const session = d1.withSession("first-unconstrained");
    assert.equal(await session.prepare("SELECT id FROM events").first("id"), "evt-s");
    assert.equal(session.getBookmark(), null);
  });
});

describe("D1 fake: test extras", { skip }, () => {
  it("failNext() fails the next matching statement once, then recovers", async () => {
    const d1 = createD1({ through: "0001" });
    d1.failNext({ match: /FROM events/ });
    await assert.rejects(d1.prepare("SELECT * FROM events").all(), { message: "D1_ERROR: Network connection lost." });
    assert.deepEqual((await d1.prepare("SELECT * FROM events").all()).results, []);
    d1.failNext({ match: "INSERT", error: new Error("custom"), times: 2 });
    await d1.prepare("SELECT 1").all(); // no match: not consumed
    await assert.rejects(insertEvent(d1), { message: "custom" });
    await assert.rejects(insertEvent(d1), { message: "custom" });
    await insertEvent(d1);
  });

  it("queries records SQL and bound values", async () => {
    const d1 = createD1({ through: "0001" });
    await d1.prepare("SELECT * FROM events WHERE id = ?").bind("evt-x").all();
    assert.deepEqual(d1.queries.at(-1), { sql: "SELECT * FROM events WHERE id = ?", params: ["evt-x"] });
  });

  it("eventRow() fixtures satisfy the schema for every status", async () => {
    const d1 = createD1({ through: "0001" });
    for (const status of ["pending", "published", "rejected", "cancelled"]) {
      await insertEvent(d1, { status, name: `Status ${status}` });
    }
    assert.equal(await d1.prepare("SELECT count(*) AS n FROM events").first("n"), 4);
  });
});

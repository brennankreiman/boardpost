import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildImportSql, loadYearFiles, MIGRATION_PATH } from "../scripts/import-year-files.js";
import { handleEvents } from "../worker/events.js";
import { filterEvents } from "../public/lib/filter-events.js";
import { createD1, hasSqlite } from "./helpers/d1-sqlite.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "migrations");
const importSql = readFileSync(MIGRATION_PATH, "utf8");

async function apiEvents(env, query, now = new Date("2026-12-21T12:00:00Z")) {
  const res = await handleEvents(new Request(`https://board.example/api/events${query}`), env, { now });
  assert.equal(res.status, 200);
  return res.json();
}

describe("year-file import (0002)", () => {
  it("matches the year files exactly (rerun `node scripts/import-year-files.js` if this fails before the freeze)", () => {
    assert.equal(importSql, buildImportSql(), "migrations/0002_import_year_files.sql is out of date with public/data/events");
  });

  it("includes every event in the files, including the two from #40", () => {
    const ids = loadYearFiles().map((event) => event.id);
    for (const id of ids) assert.match(importSql, new RegExp(`VALUES \\('${id}',`), id);
    assert.ok(ids.includes("evt-0fefa948") && ids.includes("evt-18b91e01"));
  });

  it("refuses files with a problem instead of importing them", () => {
    const [first] = loadYearFiles();
    const year = first.eventDate.slice(0, 4);
    for (const [rows, problem] of [
      [[{ ...first, category: "Running" }], /category/],
      [[{ ...first, extra: "x" }], /unknown field extra/],
      [[first, { ...first, name: "Other" }], /duplicate id/],
      [[first, { ...first, id: "evt-other" }], /duplicate name\+date/],
      [[{ ...first, eventDate: "1999-01-01" }], /not in/],
    ]) {
      const dir = mkdtempSync(path.join(tmpdir(), "bp-import-"));
      writeFileSync(path.join(dir, "index.json"), JSON.stringify({ years: [Number(year)] }));
      writeFileSync(path.join(dir, `${year}.json`), JSON.stringify(rows));
      assert.throws(() => loadYearFiles(dir), problem);
      rmSync(dir, { recursive: true });
    }
  });

  it("escapes quotes in text", () => {
    const [first] = loadYearFiles();
    assert.match(buildImportSql([{ ...first, name: "O'Brien Ride" }]), /'O''Brien Ride'/);
  });
});

/**
 * SQL with string literals, quoted identifiers ("x", `x`, [x]), and comments blanked in one pass, so whichever
 * starts first wins (a `--` inside a string is not a comment, and a quote inside a comment is
 * not a string).
 */
function sqlCode(sql) {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) =>
    m[0] === "'" ? "''" : m[0] === '"' || m[0] === "`" || m[0] === "[" ? '""' : " "
  );
}

function destructive(sql) {
  return /\b(DROP|RENAME)\b/i.test(sqlCode(sql));
}

describe("migrations stay additive", () => {
  for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith(".sql"))) {
    it(`${file} has no DROP, ALTER ... DROP, or RENAME`, () => {
      assert.equal(destructive(readFileSync(path.join(migrationsDir, file), "utf8")), false);
    });
  }

  it("catches destructive statements and ignores strings, identifiers, and comments", () => {
    const url = "INSERT INTO events (registration_url) VALUES ('https://example.com/naccc--2027');";
    for (const sql of [
      `${url}\nDROP TABLE events;`,
      "ALTER TABLE events DROP COLUMN city;",
      "ALTER TABLE events RENAME TO old_events;",
      "/* note */ DROP INDEX events_live_url_key;",
      "-- don't\nDROP TABLE events;",
    ]) {
      assert.equal(destructive(sql), true, sql);
    }
    for (const sql of [
      `${url}\nINSERT INTO events (name) VALUES ('Drop Bar Classic');`,
      "SELECT 1; /* DROP */",
      'CREATE TABLE t ("drop" TEXT);',
      "CREATE TABLE t (`drop` TEXT, [rename] TEXT);",
      "SELECT [drop] FROM t; SELECT `rename` FROM t;",
      "-- don't DROP anything here\nSELECT 1;",
      "INSERT INTO events (name) VALUES ('It''s a drop-in ride');",
    ]) {
      assert.equal(destructive(sql), false, sql);
    }
  });
});

describe("year files → D1 → GET /api/events", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  const files = loadYearFiles();
  const withSport = (event) => ({ sport: "cycling", endDate: null, ...event });

  it("returns every file event unchanged, plus sport, in date, name, id order", async () => {
    const env = { DB: createD1() };
    const { events, truncated } = await apiEvents(env, "?from=1900-01-01&to=2999-12-31");
    assert.equal(truncated, false);
    const expected = [...files]
      .sort((a, b) => a.eventDate.localeCompare(b.eventDate) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1))
      .map(withSport);
    assert.deepEqual(events, expected);
  });

  it("stores the import columns: published by import, sport cycling, board events, keys set", () => {
    const db = createD1().sqlite;
    const rows = db.prepare("SELECT * FROM events").all();
    assert.equal(rows.length, files.length);
    for (const row of rows) {
      assert.equal(row.status, "published");
      assert.equal(row.published_by, "import");
      assert.match(row.published_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.equal(row.sport, "cycling");
      assert.equal(row.board, "events");
      assert.equal(row.revision, 1);
      assert.ok(row.name_key);
    }
  });

  it("shows the same events, in the same date order, as the board does today", async () => {
    const env = { DB: createD1() };
    for (const [query, opts, now] of [
      ["", { today: "2026-12-21" }, new Date("2026-12-21T12:00:00Z")],
      ["?from=2027-01-01&to=2027-06-30", { from: "2027-01-01", to: "2027-06-30" }],
      ["?to=2026-12-31", { to: "2026-12-31" }],
    ]) {
      const board = filterEvents(files, opts);
      const { events } = await apiEvents(env, query, now);
      assert.deepEqual(new Set(events.map((e) => e.id)), new Set(board.map((e) => e.id)), query);
      assert.deepEqual(events.map((e) => e.eventDate), board.map((e) => e.eventDate), query);
    }
  });

  it("is idempotent and never clobbers: re-running 0002 keeps one row per id and existing values", () => {
    const db = createD1().sqlite;
    db.prepare("UPDATE events SET cost_text = 'changed' WHERE id = ?").run(files[0].id);
    db.exec(importSql);
    db.exec(importSql);
    assert.equal(db.prepare("SELECT count(*) AS n FROM events").get().n, files.length);
    assert.equal(db.prepare("SELECT cost_text FROM events WHERE id = ?").get(files[0].id).cost_text, "changed");
  });

  it("does not insert a second live copy of an event a submission already added", () => {
    const db = createD1({ schemaOnly: true }).sqlite;
    const event = files[0];
    db.prepare(
      `INSERT INTO events (id, name, event_date, registration_deadline, cost_text, category, source, name_key)
       VALUES ('evt-fromform', ?, ?, ?, ?, ?, 'submission', ?)`
    ).run(event.name, event.eventDate, event.registrationDeadline, event.cost, event.category, event.name.toLowerCase());
    assert.throws(() => db.exec(importSql), /UNIQUE/);
  });
});

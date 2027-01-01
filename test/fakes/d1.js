/**
 * In-memory D1 fake for the Worker test suites (P1-QA-1).
 *
 * Real SQLite (node:sqlite) with the repo's migrations/ applied, so CHECK, UNIQUE, NOT NULL and
 * partial unique indexes are the real ones. The wrapper copies the D1 Workers API surface and
 * the D1 behaviours the Worker code depends on:
 *
 *   - prepare(sql) is lazy: SQL errors surface when the statement runs, as a rejected promise.
 *   - bind(...values) returns a new statement and checks types synchronously, like D1:
 *     null, number, string, boolean (stored as 1/0), ArrayBuffer and typed arrays (BLOB).
 *     Anything else throws "D1_TYPE_ERROR: Type '<type>' not supported for value '<value>'".
 *   - Running with the wrong number of bound values rejects with
 *     "D1_ERROR: Wrong number of parameter bindings for SQL query." (SQLite would bind NULL.)
 *   - Only ordered (?NNN) and anonymous (?) parameters are supported, as in D1.
 *   - all() and run() resolve to { success, results, meta }; first(column?) to a row, a value or
 *     null; raw({ columnNames }) to arrays. Rows are plain objects; BLOBs come back as number[].
 *   - batch(statements) runs in one transaction: all results, or a rejection and a rollback.
 *   - exec(sql) runs raw SQL (migrations, fixtures) and resolves to { count, duration }.
 *   - SQLite errors are wrapped like D1: Error("D1_ERROR: <sqlite message>: SQLITE_<CODE>")
 *     with the bare SQLite message as error.cause, e.g.
 *     "D1_ERROR: UNIQUE constraint failed: events.board, events.event_date, events.name_key: SQLITE_CONSTRAINT".
 *   - SQL BEGIN/COMMIT/ROLLBACK/SAVEPOINT in prepare() is refused: D1 has no SQL transactions,
 *     use batch().
 *   - Foreign keys are enforced (D1 default).
 *
 * Test-only extras (not on real D1): `sqlite` (the raw DatabaseSync, for fixtures and
 * EXPLAIN QUERY PLAN), `queries` (every statement run: { sql, params }), `failNext(...)` for
 * fault injection, and `close()`.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MIGRATIONS_DIR = path.join(root, "migrations");

let sqlite = null;
try {
  sqlite = await import("node:sqlite");
} catch {
  // Node without node:sqlite: callers skip their D1 tests with { skip: !hasSqlite }.
}

/** True when node:sqlite is available. D1 suites should skip when it is not. */
export const hasSqlite = Boolean(sqlite);

// Primary SQLite result codes D1 appends to its error messages.
const SQLITE_CODES = {
  1: "SQLITE_ERROR",
  2: "SQLITE_INTERNAL",
  4: "SQLITE_ABORT",
  5: "SQLITE_BUSY",
  8: "SQLITE_READONLY",
  11: "SQLITE_CORRUPT",
  13: "SQLITE_FULL",
  18: "SQLITE_TOOBIG",
  19: "SQLITE_CONSTRAINT",
  20: "SQLITE_MISMATCH",
  23: "SQLITE_AUTH",
  25: "SQLITE_RANGE",
};

const TRANSACTION_SQL = /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

/** Wrap a SQLite (or any) error the way D1 reports it to the Worker. */
export function d1Error(error) {
  const message = error?.message ?? String(error);
  if (/^D1_[A-Z_]+:/.test(message)) return error;
  const code = SQLITE_CODES[(error?.errcode ?? 1) & 0xff] ?? "SQLITE_ERROR";
  return new Error(`D1_ERROR: ${message}: ${code}`, { cause: new Error(message) });
}

/** Migrations that only load data (the year-file import), skipped by `schemaOnly`. */
export const DATA_MIGRATIONS = Object.freeze(["0002_import_year_files.sql"]);

/**
 * The migration files, sorted, optionally only up to a prefix such as "0001", or every schema
 * migration without the data-only ones.
 */
export function migrationFiles({ through, schemaOnly = false } = {}) {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .filter((name) => !through || name.slice(0, through.length) <= through)
    .filter((name) => !schemaOnly || !DATA_MIGRATIONS.includes(name));
}

function checkBindValue(value) {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new Error(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${String(value)}'`);
}

function plainRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) out[key] = value instanceof Uint8Array ? [...value] : value;
  return out;
}

function plainValue(value) {
  return value instanceof Uint8Array ? [...value] : value;
}

/**
 * Create a fresh in-memory D1 database.
 *
 * @param {{ through?: string, schemaOnly?: boolean, migrations?: boolean }} [options]
 *   through: apply migrations up to this prefix ("0001" = the first schema only).
 *   schemaOnly: the current schema (every migration but the data-only ones), no imported rows.
 *   migrations: false for an empty database.
 */
export function createD1({ through, schemaOnly = false, migrations = true } = {}) {
  if (!sqlite) throw new Error("node:sqlite is not available; skip D1 tests with { skip: !hasSqlite }");
  const db = new sqlite.DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  if (migrations) {
    for (const file of migrationFiles({ through, schemaOnly })) {
      db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
    }
  }

  const totalChanges = db.prepare("SELECT total_changes() AS n");
  const lastChange = db.prepare("SELECT changes() AS changes, last_insert_rowid() AS rowid");
  const queries = [];
  const failures = [];
  let inBatch = false;

  function takeFailure(sql) {
    const index = failures.findIndex((failure) => !failure.match || (failure.match instanceof RegExp
      ? failure.match.test(sql)
      : sql.includes(failure.match)));
    if (index === -1) return null;
    const failure = failures[index];
    if (--failure.times <= 0) failures.splice(index, 1);
    return failure.error;
  }

  function compile(sql, params) {
    if (TRANSACTION_SQL.test(sql)) {
      throw new Error("D1_ERROR: SQL transactions (BEGIN, COMMIT, SAVEPOINT) are not supported by D1; use batch(): SQLITE_AUTH");
    }
    const injected = takeFailure(sql);
    if (injected) throw injected;
    let stmt;
    try {
      stmt = db.prepare(sql);
    } catch (error) {
      throw d1Error(error);
    }
    // Bind check without executing: iterate() binds eagerly and only steps on next().
    try {
      stmt.iterate(...params).return?.();
    } catch {
      throw new Error("D1_ERROR: Wrong number of parameter bindings for SQL query.");
    }
    try {
      stmt.iterate(...params, null).return?.();
    } catch {
      return stmt; // one more value is out of range: params.length is exactly right
    }
    throw new Error("D1_ERROR: Wrong number of parameter bindings for SQL query.");
  }

  function execute(sql, params, mode) {
    queries.push({ sql, params });
    const stmt = compile(sql, params);
    const before = totalChanges.get().n;
    const started = performance.now();
    let rows;
    try {
      if (mode === "raw" && typeof stmt.setReturnArrays === "function") {
        stmt.setReturnArrays(true);
        rows = stmt.all(...params).map((row) => row.map(plainValue));
      } else if (mode === "raw") {
        rows = stmt.all(...params).map((row) => Object.values(row).map(plainValue)); // Node < 22.16
      } else {
        rows = stmt.all(...params).map(plainRow);
      }
    } catch (error) {
      throw d1Error(error);
    }
    const changed = totalChanges.get().n - before;
    const { changes, rowid } = lastChange.get();
    return {
      stmt,
      rows,
      meta: {
        served_by: "boardpost-d1-fake",
        duration: performance.now() - started,
        changes: changed > 0 ? changes : 0,
        last_row_id: rowid,
        changed_db: changed > 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: changed,
      },
    };
  }

  function statement(sql, params = []) {
    const self = {
      bind: (...values) => statement(sql, values.map(checkBindValue)),
      async all() {
        const { rows, meta } = execute(sql, params, "all");
        return { success: true, results: rows, meta };
      },
      async run() {
        const { rows, meta } = execute(sql, params, "all");
        return { success: true, results: rows, meta };
      },
      async first(column) {
        const { rows } = execute(sql, params, "all");
        const row = rows[0] ?? null;
        if (column === undefined) return row;
        if (row === null) return null;
        if (!(column in row)) throw new Error("D1_COLUMN_NOTFOUND: Column not found");
        return row[column];
      },
      async raw({ columnNames = false } = {}) {
        const { stmt, rows } = execute(sql, params, "raw");
        if (!columnNames) return rows;
        const names = typeof stmt.columns === "function"
          ? stmt.columns().map((c) => c.name)
          : Object.keys(stmt.get(...params) ?? {}); // Node < 22.16
        return [names, ...rows];
      },
    };
    statements.set(self, { sql, params });
    return self;
  }

  const statements = new WeakMap();

  async function batch(list) {
    if (!Array.isArray(list)) throw new TypeError("batch() expects an array of prepared statements");
    const items = list.map((stmt) => {
      const item = statements.get(stmt);
      if (!item) throw new TypeError("batch() got a statement that was not prepared on this database");
      return item;
    });
    if (inBatch) throw new Error("D1_ERROR: batch() is already running: SQLITE_BUSY");
    inBatch = true;
    db.exec("BEGIN");
    try {
      const results = items.map(({ sql, params }) => {
        const { rows, meta } = execute(sql, params, "all");
        return { success: true, results: rows, meta };
      });
      db.exec("COMMIT");
      return results;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      inBatch = false;
    }
  }

  async function exec(sql) {
    const started = performance.now();
    queries.push({ sql, params: [] });
    const injected = takeFailure(sql);
    if (injected) throw injected;
    try {
      db.exec(sql);
    } catch (error) {
      throw d1Error(error);
    }
    const count = sql.split(";").filter((part) => part.replace(/--.*$/gm, "").trim()).length;
    return { count, duration: performance.now() - started };
  }

  const d1 = {
    prepare: (sql) => statement(sql),
    batch,
    exec,
    /** D1 Sessions API: same database, no replicas. */
    withSession: () => ({ prepare: (sql) => statement(sql), batch, getBookmark: () => null }),

    // Test-only extras.
    sqlite: db,
    queries,
    /**
     * Make the next matching statement fail (rejected promise from all/run/first/raw/batch/exec).
     * @param {{ match?: string | RegExp, error?: Error, times?: number }} [options]
     */
    failNext({ match, error = new Error("D1_ERROR: Network connection lost."), times = 1 } = {}) {
      failures.push({ match, error, times });
    },
    close: () => db.close(),
  };
  return d1;
}

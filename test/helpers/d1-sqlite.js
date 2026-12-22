/**
 * Minimal D1 stand-in over node:sqlite, with migrations/ applied. Only the calls the Worker
 * uses today: prepare(sql).bind(...).all() / .first() / .run(). A shared in-memory D1 fake
 * (QA's) can replace this later; tests only depend on the `env.DB` shape.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const migrationsDir = path.join(root, "migrations");

let sqlite = null;
try {
  sqlite = await import("node:sqlite");
} catch {
  // Older Node without node:sqlite: callers skip their D1 tests.
}

export const hasSqlite = Boolean(sqlite);

/** @param {{ through?: string }} [options] apply migrations up to this prefix, e.g. "0001" (schema only). */
export function createD1({ through } = {}) {
  const db = new sqlite.DatabaseSync(":memory:");
  const files = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files.filter((name) => !through || name.slice(0, through.length) <= through)) {
    db.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  }

  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    async all() {
      return { results: db.prepare(sql).all(...params), success: true };
    },
    async first() {
      return db.prepare(sql).get(...params) ?? null;
    },
    async run() {
      const info = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: info.changes } };
    },
  });

  return {
    sqlite: db,
    prepare: (sql) => statement(sql),
  };
}

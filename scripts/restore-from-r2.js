#!/usr/bin/env node
/**
 * Restore the published events from an R2 backup (P1-API-5's nightly export) into D1.
 *
 *   node scripts/restore-from-r2.js --snapshot latest                 dry run against local D1/R2
 *   node scripts/restore-from-r2.js --snapshot 2027-03-10 --write     write to local D1
 *   node scripts/restore-from-r2.js --snapshot latest --env production --remote [--write]
 *                                                                     the real thing (product owner only)
 *
 * The default is a dry run: it reads the snapshot and D1, prints what a restore would change,
 * and writes nothing. `--write` applies it. Local is the default; `--remote` needs `--env` and,
 * with `--write`, typing the env name to confirm. Steps for the product owner are in
 * docs/api/moderation-runbook.md ("Restore from an R2 backup").
 *
 * What a restore does. The snapshot holds only the events board's `published` events, so:
 *   - In the snapshot, missing from D1:   inserted as `published` (published_by `admin:restore`).
 *   - In the snapshot, `published` in D1: fields set back to the snapshot's if they differ
 *                                         (revision + 1); left alone if they match.
 *   - In the snapshot, `pending`, `rejected` or `cancelled` in D1: left as is, never republished.
 *     Its status changed after the snapshot (a `cancelled` row was taken down on purpose).
 *   - In D1, not in the snapshot (any status, including `published` rows newer than the
 *     snapshot): left as is. A restore never deletes a row, never changes a status, and never
 *     drops or alters a table.
 *   - A snapshot event that would collide with another live row (same board, date, and name or
 *     URL key), or whose category matches no sport, is skipped and reported.
 * Every statement re-checks its condition when it runs, so a row that changed between the dry
 * run and the write is left alone, and running the same restore twice changes nothing the
 * second time. Each restored row gets a moderation_log entry (action `publish`, decision
 * `restore_insert` or `restore_update`).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { CATEGORIES_BY_SPORT } from "../public/lib/categories.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { toYearFileEvent } from "../worker/nightly.js";
import { parseYearFiles } from "./import-year-files.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const RESTORE_ACTOR = "admin:restore";
const LIVE = new Set(["pending", "published"]);

/** The D1 columns a restore reads: the year-file fields plus what the plan needs. */
export const ROW_COLUMNS = [
  "id", "board", "status", "sport", "revision", "name", "event_date", "end_date", "registration_deadline", "cost_text",
  "category", "location", "registration_url", "more_info_url", "description", "source", "name_key", "url_key",
];
// Year-file key -> D1 column, for the fields a restore writes.
const FIELDS = [
  ["name", "name"],
  ["eventDate", "event_date"],
  ["endDate", "end_date"],
  ["registrationDeadline", "registration_deadline"],
  ["cost", "cost_text"],
  ["category", "category"],
  ["location", "location"],
  ["registrationUrl", "registration_url"],
  ["moreInfoUrl", "more_info_url"],
  ["description", "description"],
  ["source", "source"],
];

/** R2 key prefix for `--snapshot latest` or `--snapshot YYYY-MM-DD`. */
export function snapshotPrefix(snapshot) {
  if (snapshot === "latest") return "latest/events/";
  if (/^\d{4}-\d{2}-\d{2}$/.test(snapshot ?? "")) return `snapshots/${snapshot}/events/`;
  throw new Error('--snapshot must be "latest" or a date like 2027-03-10');
}

/** The sport whose category list has `category`, or null when none or several do. */
export function sportForCategory(category) {
  const sports = Object.keys(CATEGORIES_BY_SPORT).filter((sport) => CATEGORIES_BY_SPORT[sport].includes(category));
  return sports.length === 1 ? sports[0] : null;
}

function keysOf(event) {
  return { nameKey: normalizeName(event.name), urlKey: normalizeUrl(event.registrationUrl) };
}

function collides(live, { id, date, nameKey, urlKey }) {
  return live.find(
    (row) => row.id !== id && row.event_date === date && (row.name_key === nameKey || (urlKey && row.url_key === urlKey))
  );
}

/**
 * What a restore of `events` (validated snapshot events) would do to `rows` (D1 rows with
 * ROW_COLUMNS, any board and status). Pure; nothing is written.
 */
export function planRestore(events, rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const snapshotIds = new Set(events.map((event) => event.id));
  // Live rows on the events board, as they will be after the planned writes (for collisions).
  const live = rows.filter((row) => row.board === "events" && LIVE.has(row.status)).map((row) => ({ ...row }));
  const plan = { inserts: [], updates: [], unchanged: [], skipped: [], kept: [] };

  for (const event of events) {
    const row = byId.get(event.id);
    const { nameKey, urlKey } = keysOf(event);
    const target = { id: event.id, date: event.eventDate, nameKey, urlKey };

    if (row && row.board !== "events") {
      plan.skipped.push({ id: event.id, reason: `the id is on the ${row.board} board in D1` });
      continue;
    }
    if (row && row.status !== "published") {
      plan.skipped.push({ id: event.id, reason: `${row.status} in D1 (changed after the snapshot); left as is` });
      continue;
    }
    if (row && sameFields(row, event)) {
      plan.unchanged.push({ id: event.id });
      continue;
    }
    const other = collides(live, target);
    if (other) {
      plan.skipped.push({ id: event.id, reason: `same date and name or URL as ${other.status} ${other.id}` });
      continue;
    }
    if (row) {
      plan.updates.push({ id: event.id, revision: row.revision, event, nameKey, urlKey, changed: changedFields(row, event) });
      Object.assign(live.find((r) => r.id === event.id), { event_date: event.eventDate, name_key: nameKey, url_key: urlKey });
      continue;
    }
    const sport = sportForCategory(event.category);
    if (!sport) {
      plan.skipped.push({ id: event.id, reason: `category "${event.category}" matches no single sport` });
      continue;
    }
    plan.inserts.push({ id: event.id, sport, event, nameKey, urlKey });
    live.push({ id: event.id, status: "published", event_date: event.eventDate, name_key: nameKey, url_key: urlKey });
  }

  for (const row of rows) {
    if (!snapshotIds.has(row.id)) plan.kept.push({ id: row.id, status: row.status, board: row.board });
  }
  return plan;
}

function sameFields(row, event) {
  return changedFields(row, event).length === 0;
}

function changedFields(row, event) {
  const current = toYearFileEvent(row);
  return FIELDS.map(([key]) => key).filter((key) => (current[key] ?? null) !== (event[key] ?? null));
}

function sqlText(value) {
  if (value == null) return "NULL";
  const text = String(value);
  if (text === "") return "NULL";
  if (text.includes("\u0000")) throw new Error("NUL character in event text");
  return `'${text.replaceAll("'", "''")}'`;
}

function noLiveCollision({ id, event, nameKey, urlKey }) {
  const url = urlKey ? ` OR o.url_key = ${sqlText(urlKey)}` : "";
  return (
    `NOT EXISTS (SELECT 1 FROM events o WHERE o.board = 'events' AND o.status IN ('pending', 'published') ` +
    `AND o.id <> ${sqlText(id)} AND o.event_date = ${sqlText(event.eventDate)} AND (o.name_key = ${sqlText(nameKey)}${url}))`
  );
}

function logRow({ id }, decision, runAt, requestId, summary) {
  // Written only when the row now carries this run's timestamp, and only once per run.
  return [
    "INSERT INTO moderation_log (event_id, actor, action, decision, result_status, request_id, public_summary)",
    `SELECT ${sqlText(id)}, '${RESTORE_ACTOR}', 'publish', '${decision}', 200, ${sqlText(requestId)}, ${sqlText(summary)}`,
    `WHERE EXISTS (SELECT 1 FROM events WHERE id = ${sqlText(id)} AND updated_at = ${sqlText(runAt)})`,
    `AND NOT EXISTS (SELECT 1 FROM moderation_log WHERE event_id = ${sqlText(id)} AND request_id = ${sqlText(requestId)});`,
  ].join("\n");
}

/** The SQL for a plan. Every statement guards itself; see the header. */
export function restoreSql(plan, { runAt, snapshot }) {
  const requestId = `restore:${snapshot}:${runAt}`;
  const summary = `Restored from the R2 backup ${snapshot}.`;
  const out = [`-- Restore from the R2 backup ${snapshot} at ${runAt}: ${plan.inserts.length} inserts, ${plan.updates.length} updates.`];

  for (const item of plan.inserts) {
    const { event } = item;
    const values = [
      sqlText(item.id), "'events'", sqlText(item.sport),
      ...FIELDS.map(([key]) => sqlText(event[key])),
      "'published'", `'${RESTORE_ACTOR}'`, sqlText(runAt), sqlText(item.nameKey), sqlText(item.urlKey), sqlText(runAt), sqlText(runAt),
    ];
    out.push(
      [
        `INSERT INTO events (id, board, sport, ${FIELDS.map(([, column]) => column).join(", ")}, status, published_by, published_at, name_key, url_key, created_at, updated_at)`,
        `SELECT ${values.join(", ")}`,
        `WHERE NOT EXISTS (SELECT 1 FROM events WHERE id = ${sqlText(item.id)}) AND ${noLiveCollision(item)};`,
      ].join("\n"),
      logRow(item, "restore_insert", runAt, requestId, summary)
    );
  }

  for (const item of plan.updates) {
    const sets = FIELDS.map(([key, column]) => `${column} = ${sqlText(item.event[key])}`);
    sets.push(`name_key = ${sqlText(item.nameKey)}`, `url_key = ${sqlText(item.urlKey)}`, "revision = revision + 1", `updated_at = ${sqlText(runAt)}`);
    out.push(
      [
        `UPDATE events SET ${sets.join(", ")}`,
        `WHERE id = ${sqlText(item.id)} AND board = 'events' AND status = 'published' AND revision = ${Number(item.revision)} AND ${noLiveCollision(item)};`,
      ].join("\n"),
      logRow(item, "restore_update", runAt, requestId, summary)
    );
  }
  return `${out.join("\n\n")}\n`;
}

/** Human-readable diff for the dry run (and before a write). */
export function formatPlan(plan, { snapshot, target }) {
  const lines = [`Restore from ${snapshot} into ${target}:`];
  const section = (title, items, line) => {
    lines.push(`  ${title}: ${items.length}`);
    for (const item of items) lines.push(`    ${line(item)}`);
  };
  section("insert as published", plan.inserts, (i) => `+ ${i.id}  ${i.event.eventDate}  ${i.event.name}`);
  section("set back to the snapshot", plan.updates, (u) => `~ ${u.id}  ${u.changed.join(", ")}`);
  lines.push(`  already match: ${plan.unchanged.length}`);
  section("skipped", plan.skipped, (s) => `! ${s.id}  ${s.reason}`);
  const counts = {};
  for (const k of plan.kept) counts[`${k.board}/${k.status}`] = (counts[`${k.board}/${k.status}`] ?? 0) + 1;
  lines.push(
    `  not in the snapshot, left as is: ${plan.kept.length}` +
      (plan.kept.length ? ` (${Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${k} ${n}`).join(", ")})` : "")
  );
  return lines.join("\n");
}

// ---- CLI ---------------------------------------------------------------------------------

const VALUE_OPTIONS = { "--snapshot": "snapshot", "--env": "env", "--persist-to": "persistTo" };

export function parseArgs(argv) {
  const opts = { write: false, remote: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--write") opts.write = true;
    else if (arg === "--remote") opts.remote = true;
    else if (arg in VALUE_OPTIONS) {
      if (argv[i + 1] == null || argv[i + 1].startsWith("--")) throw new Error(`${arg} needs a value`);
      opts[VALUE_OPTIONS[arg]] = argv[++i];
    } else throw new Error(`unknown option ${arg}`);
  }
  if (!opts.snapshot) throw new Error("--snapshot latest|YYYY-MM-DD is required");
  snapshotPrefix(opts.snapshot);
  if (opts.remote && !["staging", "production"].includes(opts.env)) throw new Error("--remote needs --env staging or --env production");
  if (!opts.remote && opts.env) throw new Error("--env is only for --remote; local runs use the top-level (dev) config");
  if (opts.remote && opts.persistTo) throw new Error("--persist-to is only for local runs");
  return opts;
}

/** wrangler, run with `npx`. Returns stdout; throws with stderr on failure. */
export function runWrangler(args) {
  const result = spawnSync("npx", ["wrangler", ...args], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed:\n${result.stderr || result.stdout}`);
  return result.stdout;
}

function scopeArgs(opts) {
  const args = [opts.remote ? "--remote" : "--local"];
  if (opts.env) args.push("--env", opts.env);
  if (opts.persistTo) args.push("--persist-to", opts.persistTo);
  return args;
}

async function bucketName(opts) {
  const { unstable_readConfig } = await import("wrangler");
  const config = unstable_readConfig({ config: path.join(root, "wrangler.jsonc"), env: opts.env }, { hideWarnings: true });
  const binding = config.r2_buckets.find((bucket) => bucket.binding === "BACKUPS");
  if (!binding) throw new Error("no BACKUPS bucket in wrangler.jsonc for this env");
  return binding.bucket_name;
}

function d1Rows(stdout) {
  const parsed = JSON.parse(stdout);
  return parsed.flatMap((part) => part.results ?? []);
}

export async function main(argv, { wrangler = runWrangler, bucket, now = new Date(), log = console.log, confirm = askEnvName } = {}) {
  const opts = parseArgs(argv);
  const scope = scopeArgs(opts);
  const target = opts.remote ? `${opts.env} (remote)` : "local D1";
  const name = bucket ?? (await bucketName(opts));
  const prefix = snapshotPrefix(opts.snapshot);

  const files = new Map();
  const readText = (file) => {
    if (!files.has(file)) files.set(file, wrangler(["r2", "object", "get", `${name}/${prefix}${file}`, "--pipe", ...scope]));
    return files.get(file);
  };
  const events = parseYearFiles(readText, { label: `snapshot ${opts.snapshot}`, allowEndDate: true });

  const select = `SELECT ${ROW_COLUMNS.join(", ")} FROM events ORDER BY id`;
  const rows = d1Rows(wrangler(["d1", "execute", "DB", "--json", "--command", select, ...scope]));
  const plan = planRestore(events, rows);
  log(formatPlan(plan, { snapshot: opts.snapshot, target }));

  if (!opts.write) {
    log("Dry run: nothing written. Add --write to apply.");
    return { plan, written: false };
  }
  if (!plan.inserts.length && !plan.updates.length) {
    log("Nothing to write.");
    return { plan, written: false };
  }
  if (opts.remote && !(await confirm(opts.env))) {
    log("Not confirmed; nothing written.");
    return { plan, written: false };
  }

  const runAt = now.toISOString();
  const dir = mkdtempSync(path.join(tmpdir(), "boardpost-restore-"));
  const file = path.join(dir, "restore.sql");
  try {
    writeFileSync(file, restoreSql(plan, { runAt, snapshot: opts.snapshot }));
    wrangler(["d1", "execute", "DB", "--file", file, "--yes", ...scope]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Check what landed: every planned row now matches the snapshot and is published.
  const after = new Map(d1Rows(wrangler(["d1", "execute", "DB", "--json", "--command", select, ...scope])).map((row) => [row.id, row]));
  const missed = [...plan.inserts, ...plan.updates]
    .map(({ id, event }) => ({ id, row: after.get(id), event }))
    .filter(({ row, event }) => !row || row.status !== "published" || !sameFields(row, event))
    .map(({ id }) => id);
  log(`Wrote ${plan.inserts.length + plan.updates.length - missed.length} of ${plan.inserts.length + plan.updates.length} rows.`);
  if (missed.length) log(`Not restored (the row changed after the dry run; run it again to see why): ${missed.join(", ")}`);
  return { plan, written: true, missed };
}

/**
 * The remote-write confirmation: the person must type the env name. With no terminal on stdin
 * (a script, CI, or an agent's shell) it refuses without asking, so nothing is written.
 */
export async function askEnvName(env, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) return false;
  const rl = createInterface({ input, output });
  try {
    return (await rl.question(`This writes to the ${env} database. Type ${env} to continue: `)).trim() === env;
  } finally {
    rl.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (result) => process.exit(result.missed?.length ? 1 : 0),
    (error) => {
      console.error(error.message);
      process.exit(1);
    }
  );
}

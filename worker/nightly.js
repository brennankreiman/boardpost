/**
 * Nightly cron jobs (P1-API-5), run by the scheduled handler next to the GitHub issue retry:
 *
 * - exportToR2: published events from D1, written to the BACKUPS bucket in the exact
 *   public/data/events format (index.json plus one <year>.json each). Each run writes a dated
 *   snapshot (snapshots/<UTC date>/events/...) and refreshes latest/events/... . The output is
 *   byte for byte what the frozen year files were, so a backup can be restored as files.
 * - pruneIdempotencyKeys: drops replay records older than 30 days (decision H).
 */

export const IDEMPOTENCY_RETENTION_DAYS = 30;

// The year files' key order (every object in them follows it). Empty fields are omitted.
const YEAR_FILE_KEYS = [
  ["id", "id"],
  ["name", "name"],
  ["eventDate", "event_date"],
  // Multi-day events only (0004). Omitted when null, so one-day events export exactly as before.
  ["endDate", "end_date"],
  ["registrationDeadline", "registration_deadline"],
  ["cost", "cost_text"],
  ["registrationUrl", "registration_url"],
  ["moreInfoUrl", "more_info_url"],
  ["description", "description"],
  ["category", "category"],
  ["location", "location"],
  ["source", "source"],
];

/** A D1 row in the year-file event shape (no `sport`: the files predate it). */
export function toYearFileEvent(row) {
  const event = {};
  for (const [key, column] of YEAR_FILE_KEYS) {
    if (row[column] != null && row[column] !== "") event[key] = row[column];
  }
  return event;
}

/** `public/data/events/<year>.json` text: two-space JSON and a final newline. */
export function yearFileText(events) {
  return `${JSON.stringify(events, null, 2)}\n`;
}

/** `public/data/events/index.json` text, with the years on one line as in the repo. */
export function indexFileText(years) {
  return `{\n  "years": [${years.join(", ")}]\n}\n`;
}

/**
 * The export as a Map of file name to text: `index.json` and `<year>.json` for every year that
 * has a published event on the events board, sorted by date, then name, then id (the board's order).
 */
export async function buildExport(db) {
  const columns = YEAR_FILE_KEYS.map(([, column]) => column).join(", ");
  const { results } = await db
    .prepare(`SELECT ${columns} FROM events WHERE board = 'events' AND status = 'published' ORDER BY event_date, name, id`)
    .all();

  const byYear = new Map();
  for (const row of results) {
    const year = Number(row.event_date.slice(0, 4));
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(toYearFileEvent(row));
  }
  const years = [...byYear.keys()].sort((a, b) => a - b);
  const files = new Map([["index.json", indexFileText(years)]]);
  for (const year of years) files.set(`${year}.json`, yearFileText(byYear.get(year)));
  return files;
}

/**
 * Writes the export to env.BACKUPS. Skipped (not failed) when the bucket or D1 is not bound.
 * Stale latest/ year files (a year with nothing published any more) are deleted.
 */
export async function exportToR2(env, { now = new Date() } = {}) {
  if (!env?.BACKUPS) return { skipped: "backups_not_configured" };
  if (!env?.DB) return { skipped: "db_not_configured" };

  const files = await buildExport(env.DB);
  const date = now.toISOString().slice(0, 10);
  const options = { httpMetadata: { contentType: "application/json; charset=utf-8" } };
  for (const [name, text] of files) {
    await env.BACKUPS.put(`snapshots/${date}/events/${name}`, text, options);
    await env.BACKUPS.put(`latest/events/${name}`, text, options);
  }

  const stale = [];
  let cursor;
  do {
    const listed = await env.BACKUPS.list({ prefix: "latest/events/", cursor });
    for (const object of listed.objects) {
      if (!files.has(object.key.slice("latest/events/".length))) stale.push(object.key);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  if (stale.length) await env.BACKUPS.delete(stale);

  return { date, files: files.size, staleDeleted: stale.length };
}

/** Deletes idempotency records older than the retention window. Returns the number deleted. */
export async function pruneIdempotencyKeys(env, { now = new Date() } = {}) {
  if (!env?.DB) return { skipped: "db_not_configured" };
  const cutoff = new Date(now.getTime() - IDEMPOTENCY_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const result = await env.DB.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").bind(cutoff).run();
  return { cutoff, deleted: result?.meta?.changes ?? 0 };
}

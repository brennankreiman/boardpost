/**
 * Moderation views of an events row: the PendingEvent shape (docs/api/openapi.yaml) with the
 * server-computed duplicates[] (D-3 item 2) over other live rows on the same board and date.
 */

import { findNearDuplicates, normalizeName, normalizeUrl } from "../../public/lib/duplicates.js";
import { toEvent } from "../events.js";

export const ROW_COLUMNS = [
  "id",
  "board",
  "sport",
  "name",
  "event_date",
  "end_date",
  "registration_deadline",
  "cost_text",
  "category",
  "location",
  "registration_url",
  "more_info_url",
  "description",
  "source",
  "status",
  "revision",
  "published_by",
  "published_at",
  "flagged_at",
  "flag_actor",
  "flag_decision",
  "flag_criteria_version",
  "flag_payload_json",
  "github_issue_number",
  "name_key",
  "url_key",
  "created_at",
  "updated_at",
].join(", ");

// D1 allows at most 100 bound parameters per statement.
const DATES_PER_QUERY = 90;

/** Live (pending or published) rows on `board` for any of `dates`, grouped by date. */
export async function liveRowsByDate(db, board, dates) {
  const unique = [...new Set(dates)];
  const byDate = new Map(unique.map((date) => [date, []]));
  for (let i = 0; i < unique.length; i += DATES_PER_QUERY) {
    const chunk = unique.slice(i, i + DATES_PER_QUERY);
    const { results } = await db
      .prepare(
        "SELECT id, status, name, event_date, registration_url, name_key, url_key FROM events " +
          `WHERE board = ? AND status IN ('pending', 'published') AND event_date IN (${chunk.map(() => "?").join(", ")})`
      )
      .bind(board, ...chunk)
      .all();
    for (const row of results) byDate.get(row.event_date)?.push(row);
  }
  return byDate;
}

/**
 * Exact (name, url) and near matches for `row` among `live` rows of the same board and date.
 * Never includes the row itself. One entry per other row; an exact match wins over near.
 * Entries are `{id, status, match}`. With `named` (the admin pages), each also carries the
 * other row's `name` and `eventDate`; the Bearer API keeps the short shape.
 */
export function duplicatesFor(row, live, { named = false } = {}) {
  const found = matchesFor(row, live);
  if (!named) return found;
  const byId = new Map(live.map((other) => [other.id, other]));
  return found.map((entry) => ({ ...entry, name: byId.get(entry.id).name, eventDate: byId.get(entry.id).event_date }));
}

function matchesFor(row, live) {
  const others = live.filter((other) => other.id !== row.id && other.event_date === row.event_date);
  // Keys are recomputed with public/lib, not read from name_key/url_key: the unique indexes
  // already stop two live rows sharing a stored key, so this catches rows whose stored keys
  // predate a normalization change.
  const nameKey = normalizeName(row.name);
  const urlKey = normalizeUrl(row.registration_url);
  const found = [];
  for (const other of others) {
    if (normalizeName(other.name) === nameKey) found.push({ id: other.id, status: other.status, match: "name" });
    else if (urlKey && normalizeUrl(other.registration_url) === urlKey) found.push({ id: other.id, status: other.status, match: "url" });
  }
  const near = findNearDuplicates(
    { id: row.id, board: row.board, name: row.name, eventDate: row.event_date, registrationUrl: row.registration_url },
    others.map((other) => ({
      id: other.id,
      status: other.status,
      board: row.board,
      name: other.name,
      eventDate: other.event_date,
      registrationUrl: other.registration_url,
    }))
  );
  return [...found, ...near];
}

/** Exact duplicates only (the publish-time 409). */
export function exactDuplicatesFor(row, live, options) {
  return duplicatesFor(row, live, options).filter((match) => match.match !== "near");
}

/** PendingEvent: the public event shape plus moderation fields. */
export function toPendingEvent(row, duplicates) {
  return {
    ...toEvent(row),
    board: row.board,
    status: row.status,
    revision: row.revision,
    submittedAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at ?? null,
    publishedBy: row.published_by ?? null,
    flag: row.flagged_at
      ? {
          flaggedAt: row.flagged_at,
          actor: row.flag_actor,
          decision: row.flag_decision,
          criteriaVersion: row.flag_criteria_version,
          payload: parseJson(row.flag_payload_json),
        }
      : null,
    githubIssueNumber: row.github_issue_number ?? null,
    duplicates,
  };
}

function parseJson(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

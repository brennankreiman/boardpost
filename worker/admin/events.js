/**
 * Admin reads of the events table (admin queue PR 2b), for the Published tab and the edit form.
 * Reached only through worker/admin/index.js (signed in). Read-only; not written to the audit log.
 *
 *   GET /api/admin/events        a page of events, by event date
 *   GET /api/admin/events/:id    one event, any status
 *
 * List query:
 *   status   published (default), pending, rejected or cancelled
 *   q        1 to 100 characters, matched case-insensitively (ASCII case) anywhere in the name or
 *            location, or exactly against the id
 *   from     YYYY-MM-DD: events still running on or after this day (an event counts until its
 *            end date, as on /api/events)
 *   to       YYYY-MM-DD: events that start on or before this day
 *   board    events (the only board for now)
 *   limit    1 to 200 (default 50)
 *   cursor   from the previous page's nextCursor
 *
 * Items are PendingEvent (docs/api/openapi.yaml): the public fields (the ones edit takes) plus
 * status and revision (for expectedRevision), with duplicates[] carrying the other event's name
 * and eventDate. Sorted by eventDate, then name, then id.
 */

import { MAX_EVENT_DAYS, addDays } from "../../public/lib/end-date.js";
import { isISODate } from "../../public/lib/validate-event.js";
import { ROW_COLUMNS, duplicatesFor, liveRowsByDate, toPendingEvent } from "../moderation/pending-event.js";

export const EVENTS_DEFAULT_LIMIT = 50;
export const EVENTS_MAX_LIMIT = 200;
export const MAX_QUERY_CHARS = 100;
export const ADMIN_EVENT_STATUSES = Object.freeze(["published", "pending", "rejected", "cancelled"]);
const NAMED = Object.freeze({ named: true });

/**
 * @param {Request} request
 * @param {object} env DB
 */
export async function handleEventList(request, env) {
  const params = new URL(request.url).searchParams;
  const status = params.get("status") ?? "published";
  if (!ADMIN_EVENT_STATUSES.includes(status)) {
    return errorResponse(400, "invalid_query", `status must be one of: ${ADMIN_EVENT_STATUSES.join(", ")}.`);
  }
  const board = params.get("board") ?? "events";
  if (board !== "events") return errorResponse(400, "invalid_board", "Only the events board is available.");
  const q = params.get("q");
  const query = q === null ? "" : q.trim();
  if (q !== null && query.length > MAX_QUERY_CHARS) {
    return errorResponse(400, "invalid_query", `q must be at most ${MAX_QUERY_CHARS} characters.`);
  }
  const from = params.get("from");
  const to = params.get("to");
  if ((from !== null && !isISODate(from)) || (to !== null && !isISODate(to))) {
    return errorResponse(400, "invalid_date", "from and to must be YYYY-MM-DD dates.");
  }
  if (from !== null && to !== null && from > to) return errorResponse(400, "invalid_range", "from must not be after to.");
  const limitText = params.get("limit");
  const limit = limitText === null ? EVENTS_DEFAULT_LIMIT : Number(limitText);
  if ((limitText !== null && !/^\d+$/.test(limitText)) || !Number.isInteger(limit) || limit < 1 || limit > EVENTS_MAX_LIMIT) {
    return errorResponse(400, "invalid_query", `limit must be 1 to ${EVENTS_MAX_LIMIT}.`);
  }
  const cursorText = params.get("cursor");
  const cursor = cursorText === null ? null : decodeCursor(cursorText);
  if (cursorText !== null && !cursor) return errorResponse(400, "invalid_cursor", "cursor is not valid.");

  const db = env?.DB;
  if (!db) return unavailable();

  const where = ["board = ?", "status = ?"];
  const binds = [board, status];
  if (query) {
    // instr, not LIKE: no wildcards to escape. SQLite's lower() folds ASCII only, so q is folded
    // the same way.
    const folded = query.replace(/[A-Z]/g, (c) => c.toLowerCase());
    where.push("(instr(lower(name), ?) > 0 OR instr(lower(coalesce(location, '')), ?) > 0 OR id = ?)");
    binds.push(folded, folded, query);
  }
  if (from !== null) {
    // As on /api/events: the first bound keeps the date index; no event starts more than
    // MAX_EVENT_DAYS - 1 days before its last day.
    where.push("event_date >= ?", "(event_date >= ? OR end_date >= ?)");
    binds.push(addDays(from, -(MAX_EVENT_DAYS - 1)), from, from);
  }
  if (to !== null) {
    where.push("event_date <= ?");
    binds.push(to);
  }
  if (cursor) {
    where.push("(event_date > ? OR (event_date = ? AND (name > ? OR (name = ? AND id > ?))))");
    binds.push(cursor[0], cursor[0], cursor[1], cursor[1], cursor[2]);
  }
  const { results } = await db
    .prepare(`SELECT ${ROW_COLUMNS} FROM events WHERE ${where.join(" AND ")} ORDER BY event_date, name, id LIMIT ?`)
    .bind(...binds, limit + 1)
    .all();

  const rows = results.slice(0, limit);
  const items = await withDuplicates(db, rows);
  const last = rows[rows.length - 1];
  const nextCursor = results.length > limit ? encodeCursor([last.event_date, last.name, last.id]) : null;
  return json(200, { items, nextCursor });
}

/**
 * @param {Request} request
 * @param {object} env DB
 * @param {string} id
 */
export async function handleEventGet(request, env, id) {
  const db = env?.DB;
  if (!db) return unavailable();
  const row = await db.prepare(`SELECT ${ROW_COLUMNS} FROM events WHERE id = ?`).bind(id).first();
  if (!row) return errorResponse(404, "not_found", "No event has this id.");
  const [event] = await withDuplicates(db, [row]);
  return json(200, { event });
}

// duplicates[] is over live rows on the same board and date, as in the queue.
async function withDuplicates(db, rows) {
  const byBoard = new Map();
  for (const row of rows) byBoard.set(row.board, [...(byBoard.get(row.board) ?? []), row.event_date]);
  const live = new Map();
  for (const [board, dates] of byBoard) live.set(board, await liveRowsByDate(db, board, dates));
  return rows.map((row) => toPendingEvent(row, duplicatesFor(row, live.get(row.board).get(row.event_date) ?? [], NAMED)));
}

// base64url of the UTF-8 JSON (names can be non-ASCII).
function encodeCursor(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(text) {
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    if (Array.isArray(value) && value.length === 3 && isISODate(value[0]) && typeof value[1] === "string" && typeof value[2] === "string") {
      return value;
    }
  } catch {
    // fall through
  }
  return null;
}

function unavailable() {
  console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
  return errorResponse(503, "unavailable", "Events are not available right now.");
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

function errorResponse(status, code, message) {
  return json(status, { error: { code, message } });
}

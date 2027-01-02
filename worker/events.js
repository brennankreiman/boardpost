/**
 * GET /api/events (P1-API-3): published events from D1, per docs/api/openapi.yaml.
 * GET /api/events/:id: one published event, for deep links outside the board's range.
 *
 * D1 is the event store and the board reads this endpoint. The year files were imported by
 * 0002 and are frozen, so events published through the moderation API (P1-API-6) appear here,
 * never in public/data/events.
 */

import { isKnownSport } from "../public/lib/categories.js";
import { MAX_EVENT_DAYS, addDays } from "../public/lib/end-date.js";
import { isISODate } from "../public/lib/validate-event.js";

export const MAX_EVENTS = 1000;
export const EVENTS_PATH = "/api/events";
// Event ids: "evt-" plus lowercase letters, digits and hyphens (imported ids and evt-<8 hex>).
const EVENT_ID = /^evt-[0-9a-z-]{1,40}$/;
// Browsers revalidate every time (max-age=0); the edge keeps a copy for 60 s
// (worker/edge-cache.js). So a publish or unpublish shows within about 60 s in total, not the
// 120 s that browser and edge caches stacked would allow.
export const EVENTS_CACHE_CONTROL = "public, max-age=0, s-maxage=60";

// Matches the index events_board_status_date (board, status, event_date, name, id), so the
// sort is read from the index (see test/events-endpoint.test.js).
const COLUMNS = [
  "id",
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
].join(", ");

/**
 * @param {Request} request
 * @param {{ DB?: D1Database }} env
 * @param {{ now?: Date }} [options]
 */
export async function handleEvents(request, env, { now = new Date() } = {}) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse(405, "method_not_allowed", "Use GET.", { Allow: "GET, HEAD" });
  }

  const url = new URL(request.url);
  if (url.pathname !== EVENTS_PATH) {
    return handleEvent(url.pathname.slice(EVENTS_PATH.length + 1), env); // raw: ids never need escaping
  }

  const params = url.searchParams;
  const board = params.get("board") ?? "events";
  const sport = params.get("sport");
  let from = params.get("from");
  const to = params.get("to");

  if (board !== "events") {
    return errorResponse(400, "invalid_board", "Only the events board is available.");
  }
  if (sport !== null && !isKnownSport(sport)) {
    return errorResponse(400, "invalid_sport", "Unknown sport.");
  }
  if ((from !== null && !isISODate(from)) || (to !== null && !isISODate(to))) {
    return errorResponse(400, "invalid_date", "Dates must be real dates in YYYY-MM-DD form.");
  }
  if (from !== null && to !== null && from > to) {
    return errorResponse(400, "invalid_range", "from must not be after to.");
  }
  // Neither bound: upcoming from today (UTC), including events still running today. Only `to`:
  // no lower bound (filterEvents parity). `to` bounds the start date.
  if (from === null && to === null) {
    from = now.toISOString().slice(0, 10);
  }

  if (!env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return errorResponse(503, "unavailable", "Events are not available right now.");
  }

  const where = ["board = ?", "status = 'published'"];
  const binds = [board];
  if (sport !== null) {
    where.push("sport = ?");
    binds.push(sport);
  }
  if (from !== null) {
    // An event counts from `from` while it is still running: multi-day events stay on the board
    // (and in a range) through their end date. The first bound keeps this a range scan on the
    // index: no event starts more than MAX_EVENT_DAYS - 1 days before its end.
    where.push("event_date >= ?", "(event_date >= ? OR end_date >= ?)");
    binds.push(addDays(from, -(MAX_EVENT_DAYS - 1)), from, from);
  }
  if (to !== null) {
    where.push("event_date <= ?");
    binds.push(to);
  }
  const sql =
    `SELECT ${COLUMNS} FROM events WHERE ${where.join(" AND ")} ` +
    `ORDER BY event_date, name, id LIMIT ${MAX_EVENTS + 1}`;

  let rows;
  try {
    ({ results: rows } = await env.DB.prepare(sql).bind(...binds).all());
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to read events", error: err instanceof Error ? err.message : String(err) }));
    return errorResponse(503, "unavailable", "Events are not available right now.");
  }

  const truncated = rows.length > MAX_EVENTS;
  const events = rows.slice(0, MAX_EVENTS).map(toEvent);
  return new Response(JSON.stringify({ events, truncated }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": EVENTS_CACHE_CONTROL },
  });
}

/**
 * GET /api/events/:id: `{ event }` in the list's shape, only while the event is published on
 * the events board. Anything else (pending, rejected, cancelled, another board, an unknown or
 * malformed id) is the same 404, so the endpoint never reveals unpublished rows.
 */
async function handleEvent(id, env) {
  if (!isEventId(id)) return notFound();
  if (!env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return errorResponse(503, "unavailable", "Events are not available right now.");
  }
  let event;
  try {
    event = await findPublishedEvent(env.DB, id);
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to read event", error: err instanceof Error ? err.message : String(err) }));
    return errorResponse(503, "unavailable", "Events are not available right now.");
  }
  if (!event) return notFound();
  return new Response(JSON.stringify({ event }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": EVENTS_CACHE_CONTROL },
  });
}

/** True for a well-formed event id ("evt-" plus lowercase letters, digits and hyphens). */
export function isEventId(id) {
  return typeof id === "string" && EVENT_ID.test(id);
}

/**
 * One event in the public shape while it is published on the events board, else null. Shared by
 * GET /api/events/:id and the share tags for /?event=<id> (worker/meta.js). D1 errors throw.
 */
export async function findPublishedEvent(db, id) {
  if (!isEventId(id)) return null;
  const row = await db.prepare(`SELECT ${COLUMNS} FROM events WHERE id = ? AND board = 'events' AND status = 'published'`).bind(id).first();
  return row ? toEvent(row) : null;
}

function notFound() {
  return errorResponse(404, "not_found", "No published event has this id.");
}

/**
 * D1 row to today's public event shape plus `sport`. Empty optional fields are omitted, as in the
 * year files, except endDate, which is always present: YYYY-MM-DD, or null for a one-day event.
 */
export function toEvent(row) {
  const event = {
    id: row.id,
    sport: row.sport,
    name: row.name,
    eventDate: row.event_date,
    endDate: row.end_date ?? null,
    registrationDeadline: row.registration_deadline,
    cost: row.cost_text,
    category: row.category,
  };
  if (row.location != null) event.location = row.location;
  if (row.registration_url != null) event.registrationUrl = row.registration_url;
  if (row.more_info_url != null) event.moreInfoUrl = row.more_info_url;
  if (row.description != null) event.description = row.description;
  event.source = row.source;
  return event;
}

function errorResponse(status, code, message, headers = {}) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

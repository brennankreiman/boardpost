/**
 * GET /api/events (P1-API-3): published events from D1, per docs/api/openapi.yaml.
 *
 * D1 is the event store and the board reads this endpoint. The year files were imported by
 * 0002 and are frozen, so events published through the moderation API (P1-API-6) appear here,
 * never in public/data/events.
 */

import { isKnownSport } from "../public/lib/categories.js";
import { isISODate } from "../public/lib/validate-event.js";

export const MAX_EVENTS = 1000;
export const EVENTS_CACHE_CONTROL = "public, max-age=60, s-maxage=60";

// Matches the index events_board_status_date (board, status, event_date, name, id), so the
// sort is read from the index (see test/events-endpoint.test.js).
const COLUMNS = [
  "id",
  "sport",
  "name",
  "event_date",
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

  const params = new URL(request.url).searchParams;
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
  // Neither bound: upcoming from today (UTC). Only `to`: no lower bound (filterEvents parity).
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
    where.push("event_date >= ?");
    binds.push(from);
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

/** D1 row to today's public event shape plus `sport`. Empty optional fields are omitted, as in the year files. */
export function toEvent(row) {
  const event = {
    id: row.id,
    sport: row.sport,
    name: row.name,
    eventDate: row.event_date,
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

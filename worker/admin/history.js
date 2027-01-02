/**
 * GET /api/admin/history: recent moderation actions, newest first (admin queue PR 2).
 *
 * Reads both audit logs: moderation_log (list, publish, reject, flag, unpublish, restores) and
 * moderation_edits (admin edits). Reached only through worker/admin/index.js (signed in).
 *
 * Query:
 *   limit    1 to 200 (default 50)
 *   cursor   from the previous page's nextCursor
 *   eventId  only this event's actions
 *   include  "all" adds refused calls, list calls and replays; by default only changes that
 *            happened are listed (2xx publish, reject, flag, unpublish, restore and edits that
 *            changed something, each once: an idempotent replay is not listed again)
 *
 * Item: { id, at, actor, action, eventId, eventName, decision, reasonCodes, summary, changes,
 *         revision, status, errorCode }
 *   summary is the reject/unpublish summary or the edit reason. changes is an edit's
 *   { field: { from, to } }, else null. eventName is the event's current name (null if unknown).
 */

export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = 200;
const EVENT_ID = /^evt-[0-9a-z-]{1,40}$/;

// One shape for both logs. `src` orders same-instant rows and names the log in item ids.
const LOG_SELECT =
  "SELECT 'log' AS src, l.id, l.created_at, l.actor, l.action, l.event_id, l.decision, l.reason_codes_json, " +
  "l.public_summary AS summary, NULL AS changes_json, l.revision, l.result_status, l.error_code FROM moderation_log l";
const EDIT_SELECT =
  "SELECT 'edit' AS src, e.id, e.created_at, e.actor, 'edit' AS action, e.event_id, NULL AS decision, NULL AS reason_codes_json, " +
  "e.reason AS summary, e.changes_json, e.revision, e.result_status, e.error_code FROM moderation_edits e";

// Default view: changes that happened, once each. A replay is logged again with the same actor and
// key; only the first 2xx row for an (actor, key) counts.
const LOG_DEFAULT =
  "l.result_status BETWEEN 200 AND 299 AND l.action <> 'list_pending' AND (l.idempotency_key IS NULL OR NOT EXISTS (" +
  "SELECT 1 FROM moderation_log o WHERE o.actor = l.actor AND o.idempotency_key = l.idempotency_key AND o.id < l.id " +
  "AND o.result_status BETWEEN 200 AND 299))";
const EDIT_DEFAULT = "e.result_status BETWEEN 200 AND 299 AND e.changes_json IS NOT NULL";

/**
 * @param {Request} request
 * @param {object} env DB
 */
export async function handleHistory(request, env) {
  const params = new URL(request.url).searchParams;
  const limitText = params.get("limit");
  const limit = limitText === null ? HISTORY_DEFAULT_LIMIT : Number(limitText);
  if ((limitText !== null && !/^\d+$/.test(limitText)) || !Number.isInteger(limit) || limit < 1 || limit > HISTORY_MAX_LIMIT) {
    return errorResponse(400, "invalid_query", `limit must be 1 to ${HISTORY_MAX_LIMIT}.`);
  }
  const include = params.get("include");
  if (include !== null && include !== "all") return errorResponse(400, "invalid_query", 'include must be "all".');
  const eventId = params.get("eventId");
  if (eventId !== null && !EVENT_ID.test(eventId)) return errorResponse(400, "invalid_query", "eventId is not an event id.");
  const cursorText = params.get("cursor");
  const cursor = cursorText === null ? null : decodeCursor(cursorText);
  if (cursorText !== null && !cursor) return errorResponse(400, "invalid_cursor", "cursor is not valid.");

  if (!env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return errorResponse(503, "unavailable", "History is not available right now.");
  }

  const logWhere = [];
  const editWhere = [];
  const logBinds = [];
  const editBinds = [];
  if (include !== "all") {
    logWhere.push(LOG_DEFAULT);
    editWhere.push(EDIT_DEFAULT);
  }
  if (eventId !== null) {
    logWhere.push("l.event_id = ?");
    logBinds.push(eventId);
    editWhere.push("e.event_id = ?");
    editBinds.push(eventId);
  }
  const where = (parts) => (parts.length ? ` WHERE ${parts.join(" AND ")}` : "");
  // Newest first: created_at, then src ('log' > 'edit'), then id, all descending.
  const page = cursor ? " WHERE (created_at < ? OR (created_at = ? AND (src < ? OR (src = ? AND id < ?))))" : "";
  const pageBinds = cursor ? [cursor[0], cursor[0], cursor[1], cursor[1], cursor[2]] : [];
  const sql =
    `SELECT * FROM (${LOG_SELECT}${where(logWhere)} UNION ALL ${EDIT_SELECT}${where(editWhere)})${page} ` +
    "ORDER BY created_at DESC, src DESC, id DESC LIMIT ?";

  let rows;
  let names;
  try {
    ({ results: rows } = await env.DB.prepare(sql).bind(...logBinds, ...editBinds, ...pageBinds, limit + 1).all());
    const ids = [...new Set(rows.slice(0, limit).map((row) => row.event_id).filter(Boolean))];
    names = new Map();
    if (ids.length) {
      const { results } = await env.DB.prepare(`SELECT id, name FROM events WHERE id IN (${ids.map(() => "?").join(", ")})`)
        .bind(...ids)
        .all();
      for (const event of results) names.set(event.id, event.name);
    }
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to read history", error: err instanceof Error ? err.message : String(err) }));
    return errorResponse(503, "unavailable", "History is not available right now.");
  }

  const items = rows.slice(0, limit).map((row) => ({
    id: `${row.src}:${row.id}`,
    at: row.created_at,
    actor: row.actor,
    action: row.action,
    eventId: row.event_id ?? null,
    eventName: row.event_id ? names.get(row.event_id) ?? null : null,
    decision: row.decision ?? null,
    reasonCodes: parseJson(row.reason_codes_json),
    summary: row.summary ?? null,
    changes: parseJson(row.changes_json),
    revision: row.revision ?? null,
    status: row.result_status,
    errorCode: row.error_code ?? null,
  }));
  const last = rows[limit - 1];
  const nextCursor = rows.length > limit ? encodeCursor([last.created_at, last.src, last.id]) : null;
  return new Response(JSON.stringify({ items, nextCursor }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function parseJson(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function encodeCursor(value) {
  return btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(text) {
  try {
    const value = JSON.parse(atob(text.replaceAll("-", "+").replaceAll("_", "/")));
    if (
      Array.isArray(value) &&
      value.length === 3 &&
      typeof value[0] === "string" &&
      (value[1] === "log" || value[1] === "edit") &&
      Number.isInteger(value[2])
    ) {
      return value;
    }
  } catch {
    // fall through
  }
  return null;
}

function errorResponse(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

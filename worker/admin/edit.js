/**
 * POST /api/admin/events/:id/edit: an admin fixes an event's fields (admin queue PR 2).
 *
 * Reached only through worker/admin/index.js, so the caller is signed in (Cloudflare Access), the
 * request is same-origin, and the body is declared JSON. The actor is admin:<email>.
 *
 * Body: { expectedRevision, fields: { <field>: string | null, ... }, reason? }
 *   fields is a partial patch of EDIT_FIELDS (public names). null or "" clears an optional field;
 *   clearing a required one is a validation error. reason is an optional note (<= 280 chars).
 *
 * Checks, in order (the first failure answers):
 *   413 too_large · 400 idempotency_key_missing · 400 invalid_body · 428 revision_required ·
 *   idempotency replay / 422 idempotency_key_reused · 404 not_found · 429 rate_limited ·
 *   409 not_editable (only pending and published rows) · 412 revision_mismatch ·
 *   422 invalid_submission (submissionIssues on the edited event, endDate included, plus
 *   register-by on or before the event date when either date changes; the past-date rule is
 *   for new submissions only) · 409 duplicate (another live event, same board and date, with
 *   this name or registration URL)
 * A patch that changes nothing answers 200 with changed: [] and writes no event change.
 *
 * The write is one D1 batch: the UPDATE guarded on id, revision and status (revision + 1,
 * updated_at = now, duplicate keys recomputed), its moderation_edits row with the changed fields,
 * and the replay record. The log and replay rows are written only if the UPDATE changed the row.
 * Every call, refused ones included, is logged in moderation_edits.
 */

import { normalizeName, normalizeUrl } from "../../public/lib/duplicates.js";
import { DATE_ISSUES, submissionIssues, submissionRecord } from "../../public/lib/validate-submission.js";
import { isISODate } from "../../public/lib/validate-event.js";
import { readLimitedBody } from "../body.js";
import { canonicalJson, rowAsSubmission } from "../moderation/index.js";
import { ROW_COLUMNS, duplicatesFor, exactDuplicatesFor, liveRowsByDate, toPendingEvent } from "../moderation/pending-event.js";

export const MAX_EDIT_BODY_BYTES = 16 * 1024;
// The admin pages get duplicates[] with the other event's name and eventDate.
const NAMED = Object.freeze({ named: true });
export const MAX_REASON_CHARS = 280;
export const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

/** Editable fields: public name -> events column, in the public shape's order. */
export const EDIT_FIELDS = Object.freeze({
  name: "name",
  eventDate: "event_date",
  endDate: "end_date",
  registrationDeadline: "registration_deadline",
  cost: "cost_text",
  category: "category",
  location: "location",
  registrationUrl: "registration_url",
  moreInfoUrl: "more_info_url",
  description: "description",
});

const EVENT_ID = /^evt-[0-9a-z-]{1,40}$/;
const EDITABLE = new Set(["pending", "published"]);
// Stored for replay, as in the moderation API (idempotency_keys allows only these).
const STORED = (status) => (status >= 200 && status < 300) || status === 409 || status === 412 || status === 422;

const LOG_COLUMNS = "event_id, actor, revision, changes_json, reason, idempotency_key, result_status, error_code, request_id";
const LOG_SQL = `INSERT INTO moderation_edits (${LOG_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const LOG_IF_CHANGED_SQL = `INSERT INTO moderation_edits (${LOG_COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`;
const STORE_SQL =
  "INSERT OR IGNORE INTO idempotency_keys (actor, key, request_hash, response_status, response_body) VALUES (?, ?, ?, ?, ?)";
const STORE_IF_CHANGED_SQL =
  "INSERT OR IGNORE INTO idempotency_keys (actor, key, request_hash, response_status, response_body) SELECT ?, ?, ?, ?, ? WHERE changes() = 1";

/**
 * @param {Request} request
 * @param {object} env DB, optional MODERATION_RATE_LIMITER
 * @param {{ actor: string, id: string, path: string, now?: () => Date }} context
 */
export async function handleEdit(request, env, { actor, id, path, now = () => new Date() }) {
  const call = {
    db: env?.DB,
    env,
    actor,
    now,
    path,
    requestId: request.headers.get("cf-ray") || crypto.randomUUID(),
    log: { event_id: EVENT_ID.test(id) ? id : null, revision: null, changes_json: null, reason: null, idempotency_key: null },
    store: null,
  };
  if (!call.db) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return errorResponse(503, "unavailable", "Editing is not available right now.");
  }

  try {
    // Request shape.
    let raw;
    try {
      raw = await readLimitedBody(request, MAX_EDIT_BODY_BYTES);
    } catch (err) {
      if (err?.code === "too_large") return finish(call, errorResponse(413, "too_large", "The body is over 16 KiB."));
      throw err;
    }
    const key = request.headers.get("Idempotency-Key");
    if (typeof key !== "string" || !key.trim() || key.length > 200) {
      return finish(call, errorResponse(400, "idempotency_key_missing", "An Idempotency-Key header of 1 to 200 characters is required."));
    }
    call.log.idempotency_key = key;

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return finish(call, errorResponse(400, "invalid_body", "The body must be JSON."));
    }
    const problem = bodyProblem(body);
    if (problem) return finish(call, errorResponse(problem.status, problem.code, problem.message));
    call.log.revision = body.expectedRevision;
    call.log.reason = reasonOf(body);

    // Idempotency, before the row is read.
    const hash = await requestHash(request.method, path, body);
    const stored = await call.db
      .prepare("SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE actor = ? AND key = ?")
      .bind(actor, key)
      .first();
    if (stored) {
      if (stored.request_hash !== hash) {
        return finish(call, errorResponse(422, "idempotency_key_reused", "This Idempotency-Key was used with a different body."));
      }
      const replay = new Response(stored.response_body, {
        status: stored.response_status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Idempotent-Replayed": "true" },
      });
      return finish(call, replay);
    }
    call.store = { key, hash };
    return await decide(call, body, id, 0);
  } catch (err) {
    console.error(JSON.stringify({ message: "admin edit failed", error: err instanceof Error ? err.message : String(err) }));
    return finish(call, errorResponse(503, "unavailable", "Editing is not available right now."));
  }
}

/** Body shape problems: { status, code, message } or null. */
export function bodyProblem(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("The body must be a JSON object.");
  if (!("expectedRevision" in body)) return { status: 428, code: "revision_required", message: "expectedRevision is required." };
  if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) return invalid("expectedRevision must be a positive integer.");
  const { fields } = body;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return invalid("fields must be an object.");
  const unknown = Object.keys(fields).filter((name) => !Object.hasOwn(EDIT_FIELDS, name));
  if (unknown.length) return invalid(`Unknown fields: ${unknown.join(", ")}. Editable: ${Object.keys(EDIT_FIELDS).join(", ")}.`);
  for (const [name, value] of Object.entries(fields)) {
    if (value !== null && typeof value !== "string") return invalid(`${name} must be a string or null.`);
  }
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") return invalid("reason must be a string.");
    if (body.reason.trim().length > MAX_REASON_CHARS) return invalid(`reason must be ${MAX_REASON_CHARS} characters or fewer.`);
  }
  for (const extra of Object.keys(body)) {
    if (!["expectedRevision", "fields", "reason"].includes(extra)) return invalid(`Unknown key: ${extra}.`);
  }
  return null;
}

function invalid(message) {
  return { status: 400, code: "invalid_body", message };
}

function reasonOf(body) {
  return typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : null;
}

async function decide(call, body, id, attempt) {
  const row = EVENT_ID.test(id) ? await readRow(call.db, id) : null;
  if (!row) return finish(call, errorResponse(404, "not_found", "No event with this id."));
  call.log.event_id = row.id;

  if (attempt === 0) {
    const limited = await rateLimited(call);
    if (limited) return finish(call, limited);
  }

  const state = { status: row.status, revision: row.revision };
  if (!EDITABLE.has(row.status)) {
    return finish(call, errorResponse(409, "not_editable", `The event is ${row.status}; only pending and published events can be edited.`, {}, { state }));
  }
  if (row.revision !== body.expectedRevision) {
    return finish(call, errorResponse(412, "revision_mismatch", "The event changed since it was read.", {}, { state }));
  }

  // The edited event, validated like a submission (and like publish).
  const before = rowAsSubmission(row);
  if (before.endDate === undefined) before.endDate = null;
  const merged = { ...before };
  for (const [name, value] of Object.entries(body.fields)) {
    // null or blank clears the field (a required one then fails validation as missing).
    if (value === null || value.trim() === "") delete merged[name];
    else merged[name] = value;
  }
  const issues = submissionIssues(merged);
  const touchedDates = "eventDate" in body.fields || "registrationDeadline" in body.fields;
  if (
    touchedDates &&
    typeof merged.eventDate === "string" &&
    typeof merged.registrationDeadline === "string" &&
    isISODate(merged.eventDate.trim()) &&
    isISODate(merged.registrationDeadline.trim()) &&
    merged.registrationDeadline.trim() > merged.eventDate.trim()
  ) {
    issues.push(DATE_ISSUES.deadlineAfterEvent);
  }
  if (issues.length) return finish(call, errorResponse(422, "invalid_submission", issues[0], {}, { detail: { issues } }));

  // What changes, in stored form (trimmed; empty optional values are NULL).
  const record = submissionRecord(merged);
  const changes = {};
  for (const [name, column] of Object.entries(EDIT_FIELDS)) {
    const from = row[column] ?? null;
    const to = record[name] ?? null;
    if (from !== to) changes[name] = { from, to };
  }
  const changed = Object.keys(changes);

  const after = { ...row };
  for (const name of changed) after[EDIT_FIELDS[name]] = changes[name].to;
  after.name_key = normalizeName(after.name);
  after.url_key = normalizeUrl(after.registration_url);

  if (!changed.length) {
    const live = await liveRowsByDate(call.db, row.board, [row.event_date]);
    return finish(call, jsonResponse(200, { event: toPendingEvent(row, duplicatesFor(row, live.get(row.event_date) ?? [], NAMED)), changed: [] }));
  }

  // Exact duplicates among other live rows on the (new) date: the partial unique indexes would
  // refuse the UPDATE anyway; this answers with which row it is.
  const live = await liveRowsByDate(call.db, row.board, [after.event_date]);
  const duplicates = exactDuplicatesFor(after, live.get(after.event_date) ?? [], NAMED);
  if (duplicates.length) {
    return finish(call, errorResponse(409, "duplicate", "Another live event has this name or registration URL on this date.", {}, { detail: { duplicates } }));
  }

  call.log.changes_json = JSON.stringify(changes);
  const stamp = call.now().toISOString();
  after.revision = row.revision + 1;
  after.updated_at = stamp;

  const sets = changed.map((name) => `${EDIT_FIELDS[name]} = ?`);
  const update = call.db
    .prepare(
      `UPDATE events SET ${sets.join(", ")}, name_key = ?, url_key = ?, revision = revision + 1, updated_at = ? ` +
        "WHERE id = ? AND revision = ? AND status IN ('pending', 'published')"
    )
    .bind(...changed.map((name) => changes[name].to), after.name_key, after.url_key, stamp, row.id, body.expectedRevision);

  const otherLive = (live.get(after.event_date) ?? []).filter((other) => other.id !== row.id);
  const response = jsonResponse(200, { event: toPendingEvent(after, duplicatesFor(after, otherLive, NAMED)), changed });
  const text = await response.clone().text();

  let results;
  try {
    results = await call.db.batch([
      update,
      call.db.prepare(LOG_IF_CHANGED_SQL).bind(...logBinds(call, 200, null)),
      call.db.prepare(STORE_IF_CHANGED_SQL).bind(call.actor, call.store.key, call.store.hash, 200, text),
    ]);
  } catch (err) {
    // A concurrent change took the name or URL on that date: the same 409 as above.
    if (/UNIQUE constraint failed: .*events\.(name_key|url_key)/.test(err instanceof Error ? err.message : String(err))) {
      call.log.changes_json = null;
      return finish(call, errorResponse(409, "duplicate", "Another live event has this name or registration URL on this date."));
    }
    throw err;
  }
  if ((results[0]?.meta?.changes ?? 0) === 1) return response;

  // The guarded UPDATE changed nothing: the row moved on since it was read. Re-run the checks once.
  call.log.changes_json = null;
  if (attempt === 0) return decide(call, body, id, 1);
  return finish(call, errorResponse(412, "revision_mismatch", "The event changed while this call ran.", {}, { state }));
}

async function readRow(db, id) {
  return db.prepare(`SELECT ${ROW_COLUMNS} FROM events WHERE id = ?`).bind(id).first();
}

async function rateLimited(call) {
  const limiter = call.env?.MODERATION_RATE_LIMITER;
  if (!limiter?.limit) return null;
  const { success } = await limiter.limit({ key: call.actor });
  if (success) return null;
  return errorResponse(429, "rate_limited", "Too many requests.", { "Retry-After": String(RATE_LIMIT_RETRY_AFTER_SECONDS) });
}

/** Logs the call (and stores a replayable result) and returns the response. Never changes the answer. */
async function finish(call, response) {
  const text = await response.clone().text();
  const code = errorCodeOf(text);
  const statements = [call.db.prepare(LOG_SQL).bind(...logBinds(call, response.status, code))];
  const replayed = response.headers.get("Idempotent-Replayed") === "true";
  if (call.store && !replayed && STORED(response.status) && code !== "idempotency_key_reused") {
    statements.unshift(call.db.prepare(STORE_SQL).bind(call.actor, call.store.key, call.store.hash, response.status, text));
  }
  try {
    if (statements.length === 1) await statements[0].run();
    else await call.db.batch(statements);
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to write edit log", error: err instanceof Error ? err.message : String(err) }));
  }
  return response;
}

function logBinds(call, status, code) {
  const log = call.log;
  return [log.event_id, call.actor, log.revision, log.changes_json, log.reason, log.idempotency_key, status, code, call.requestId];
}

function errorCodeOf(text) {
  try {
    const code = JSON.parse(text)?.error?.code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

async function requestHash(method, path, body) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${method}\n${path}\n${canonicalJson(body)}`)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function errorResponse(status, code, message, headers = {}, extra = {}) {
  return jsonResponse(status, { error: { code, message, ...extra } }, headers);
}

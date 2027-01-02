/**
 * Moderation API (P1-API-6): docs/api/openapi.yaml, docs/api/phase-1-contract.md section 4,
 * and docs/prd/decisions.md D-3.
 *
 *   GET  /api/moderation/pending
 *   POST /api/moderation/:id/publish | reject | flag | unpublish
 *
 * Tokens (Worker secrets, names only): MODERATION_TOKEN is the bot (`bot:boardpost-review`:
 * list, publish, reject, flag). MODERATION_ADMIN_TOKEN is the product owner (`admin:owner`:
 * list, publish with `approve`, reject, unpublish). The actor always comes from the token.
 *
 * Mutations run the checks in the contract's fixed order; the first failure answers:
 *   1 401 unauthorized · 2 413 too_large, 400 idempotency_key_missing, 400 invalid_body,
 *   428 revision_required · 3 idempotency replay / 422 idempotency_key_reused · 4 404 not_found ·
 *   5 403 forbidden / bot_publish_disabled · 6 429 rate_limited / daily_publish_cap ·
 *   7 409 not_pending · 8 412 revision_mismatch · 9 422 invalid_submission, evidence_too_large,
 *   checks_*, criteria_unknown · 10 409 duplicate
 * Only 2xx, 409, 412 and 422 results are stored for replay (never the 422 for a reused key).
 * Every call is written to moderation_log, including refused and unauthenticated ones.
 */

import { submissionIssues } from "../../public/lib/validate-submission.js";
import { readLimitedBody } from "../body.js";
import registryFile from "./criteria-registry.json" with { type: "json" };
import { bodyProblem, evidenceProblem, exactSetProblem, storedReasonCodes } from "./checks.js";
import { ROW_COLUMNS, duplicatesFor, exactDuplicatesFor, liveRowsByDate, toPendingEvent } from "./pending-event.js";

export const BOT_ACTOR = "bot:boardpost-review";
export const ADMIN_ACTOR = "admin:owner";
export const MAX_MODERATION_BODY_BYTES = 256 * 1024;
export const DAILY_BOT_PUBLISH_CAP = 5;
export const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;
export const MAX_PAGE = 200;
export const DEFAULT_PAGE = 50;

const SCOPES = {
  [BOT_ACTOR]: new Set(["list_pending", "publish", "reject", "flag"]),
  [ADMIN_ACTOR]: new Set(["list_pending", "publish", "reject", "unpublish"]),
};
/** A signed-in admin (admin:<email>) has the admin token's scopes. */
function scopesFor(actor) {
  return SCOPES[actor] ?? (isAdminActor(actor) ? SCOPES[ADMIN_ACTOR] : new Set());
}
const EVENT_ID = /^evt-[0-9a-z-]{1,40}$/;
const ACTION_PATH = /^\/api\/moderation\/([^/]+)\/(publish|reject|flag|unpublish)$/;
const STORED = (status) => (status >= 200 && status < 300) || status === 409 || status === 412 || status === 422;
const REQUIRED_STATUS = { publish: "pending", reject: "pending", flag: "pending", unpublish: "published" };

const LOG_SQL =
  "INSERT INTO moderation_log (event_id, actor, actor_version, action, decision, reason_codes_json, reasons_json, " +
  "criteria_version, idempotency_key, revision, lib_sha, result_status, error_code, request_id, public_summary, evidence_json) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const LOG_COLUMNS =
  "event_id, actor, actor_version, action, decision, reason_codes_json, reasons_json, criteria_version, " +
  "idempotency_key, revision, lib_sha, result_status, error_code, request_id, public_summary, evidence_json";
// Inside the commit batch: written only when the preceding statement changed exactly one row.
const LOG_IF_CHANGED_SQL = `INSERT INTO moderation_log (${LOG_COLUMNS}) SELECT ${Array(16).fill("?").join(", ")} WHERE changes() = 1`;
const STORE_IF_CHANGED_SQL =
  "INSERT OR IGNORE INTO idempotency_keys (actor, key, request_hash, response_status, response_body) SELECT ?, ?, ?, ?, ? WHERE changes() = 1";
const STORE_SQL =
  "INSERT OR IGNORE INTO idempotency_keys (actor, key, request_hash, response_status, response_body) VALUES (?, ?, ?, ?, ?)";

/**
 * @param {Request} request
 * @param {object} env DB, MODERATION_TOKEN, MODERATION_ADMIN_TOKEN, BOT_PUBLISH_ENABLED, MODERATION_RATE_LIMITER
 * @param {{ now?: () => Date, registry?: Record<string, string[]> }} [options]
 */
export async function handleModeration(request, env, { now = () => new Date(), registry = registryFile } = {}) {
  const url = new URL(request.url);
  const route = parseRoute(url.pathname);
  if (!route) return errorResponse(404, "not_found", "Not found.");
  return runModeration(request, env, { now, registry, route, path: url.pathname, authenticate: () => actorFor(request, env) });
}

/**
 * The same moderation calls for a signed-in admin (worker/admin/index.js, Cloudflare Access):
 * the actor is `admin:<email>` with the admin token's scopes. The caller has already verified
 * the sign-in, the same-origin check and the JSON content type. `actor.version` is set to
 * ADMIN_WEB_VERSION (the browser has none to send), and publish defaults to decision "approve".
 *
 * @param {Request} request
 * @param {object} env as for handleModeration
 * @param {{ actor: string, route: { action: string, id: string | null }, path: string, now?: () => Date, registry?: Record<string, string[]> }} context
 */
export async function handleAdminModeration(request, env, { actor, route, path, now = () => new Date(), registry = registryFile }) {
  if (!isAdminActor(actor)) throw new Error("handleAdminModeration needs an admin:<email> actor");
  return runModeration(request, env, {
    now,
    registry,
    route,
    path,
    authenticate: async () => actor,
    namedDuplicates: true,
    bodyDefaults: (body) =>
      body && typeof body === "object" && !Array.isArray(body)
        ? { ...(route.action === "publish" ? { decision: "approve" } : {}), ...body, actor: { version: ADMIN_WEB_VERSION } }
        : body,
  });
}

export const ADMIN_WEB_VERSION = "admin-web";

/** A person signed in to the admin area (Cloudflare Access), not a token or the restore script. */
function isAdminActor(actor) {
  return typeof actor === "string" && /^admin:[^:\s]+@[^:\s]+$/.test(actor);
}

async function runModeration(request, env, { now, registry, route, path, authenticate, bodyDefaults = (body) => body, namedDuplicates = false }) {
  const call = {
    db: env?.DB,
    env,
    now,
    registry,
    route,
    path,
    bodyDefaults,
    duplicateOptions: { named: namedDuplicates },
    requestId: request.headers.get("cf-ray") || crypto.randomUUID(),
    log: { event_id: null, actor: "unauthenticated", action: route.action },
  };

  try {
    // 1. Authentication. Unauthenticated calls are logged with no body fields.
    const actor = await authenticate();
    if (!actor) {
      const refused = errorResponse(401, "unauthorized", "A valid moderation token is required.", { "WWW-Authenticate": "Bearer" });
      // Unauthenticated log rows share one limiter bucket, so a flood cannot grow the log
      // without bound. Past the limit the call is still refused, just not logged.
      if (!(await limiterAllows(env, "unauthenticated"))) return refused;
      return await finish(call, refused);
    }
    call.actor = actor;
    call.log.actor = actor;

    const wanted = route.action === "list_pending" ? "GET" : "POST";
    if (request.method !== wanted) {
      return await finish(call, errorResponse(405, "method_not_allowed", `Use ${wanted}.`, { Allow: wanted }));
    }
    if (!call.db) {
      console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
      return errorResponse(503, "unavailable", "Moderation is not available right now.");
    }

    return route.action === "list_pending" ? await listPending(call, new URL(request.url).searchParams) : await mutate(call, request);
  } catch (err) {
    console.error(JSON.stringify({ message: "moderation call failed", action: route.action, error: err instanceof Error ? err.message : String(err) }));
    return finish(call, errorResponse(503, "unavailable", "Moderation is not available right now."));
  }
}

function parseRoute(pathname) {
  if (pathname === "/api/moderation/pending") return { action: "list_pending", id: null };
  const match = ACTION_PATH.exec(pathname);
  if (!match) return null;
  let id;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    id = match[1];
  }
  return { action: match[2], id };
}

/** The actor for the bearer token, or null. Comparison is constant-time over SHA-256 digests. */
async function actorFor(request, env) {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return null;
  if (await sameSecret(match[1], env?.MODERATION_TOKEN)) return BOT_ACTOR;
  if (await sameSecret(match[1], env?.MODERATION_ADMIN_TOKEN)) return ADMIN_ACTOR;
  return null;
}

async function sameSecret(given, expected) {
  if (typeof expected !== "string" || expected.length === 0) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// ---------------------------------------------------------------------------------------------
// GET /api/moderation/pending

async function listPending(call, params) {
  const board = params.get("board") ?? "events";
  const flagged = params.get("flagged");
  const editedSinceFlag = params.get("editedSinceFlag");
  const limitText = params.get("limit");
  const cursorText = params.get("cursor");

  if (board !== "events") return finish(call, errorResponse(400, "invalid_board", "Only the events board is available."));
  if (flagged !== null && flagged !== "0" && flagged !== "1") {
    return finish(call, errorResponse(400, "invalid_query", "flagged must be 0 or 1."));
  }
  if (editedSinceFlag !== null && (editedSinceFlag !== "1" || flagged !== "1")) {
    return finish(call, errorResponse(400, "invalid_query", "editedSinceFlag=1 needs flagged=1."));
  }
  const limit = limitText === null ? DEFAULT_PAGE : Number(limitText);
  if (!/^\d+$/.test(limitText ?? "50") || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
    return finish(call, errorResponse(400, "invalid_query", `limit must be 1 to ${MAX_PAGE}.`));
  }
  const cursor = cursorText === null ? null : decodeCursor(cursorText);
  if (cursorText !== null && !cursor) return finish(call, errorResponse(400, "invalid_cursor", "cursor is not valid."));

  const limited = await rateLimited(call);
  if (limited) return finish(call, limited);

  const where = ["status = 'pending'", "board = ?"];
  const binds = [board];
  if (flagged === "0") where.push("flagged_at IS NULL");
  if (flagged === "1") where.push("flagged_at IS NOT NULL");
  if (editedSinceFlag === "1") where.push("updated_at > flagged_at");
  if (cursor) {
    where.push("(created_at > ? OR (created_at = ? AND id > ?))");
    binds.push(cursor[0], cursor[0], cursor[1]);
  }
  const { results } = await call.db
    .prepare(`SELECT ${ROW_COLUMNS} FROM events WHERE ${where.join(" AND ")} ORDER BY created_at, id LIMIT ?`)
    .bind(...binds, limit + 1)
    .all();

  const rows = results.slice(0, limit);
  const live = await liveRowsByDate(call.db, board, rows.map((row) => row.event_date));
  const items = rows.map((row) => toPendingEvent(row, duplicatesFor(row, live.get(row.event_date) ?? [], call.duplicateOptions)));
  const last = rows[rows.length - 1];
  const nextCursor = results.length > limit ? encodeCursor([last.created_at, last.id]) : null;
  return finish(call, jsonResponse(200, { items, nextCursor }));
}

function encodeCursor(value) {
  return btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(text) {
  try {
    const value = JSON.parse(atob(text.replaceAll("-", "+").replaceAll("_", "/")));
    if (Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "string")) return value;
  } catch {
    // fall through
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// POST /api/moderation/:id/{publish,reject,flag,unpublish}

async function mutate(call, request) {
  const { action, id } = call.route;

  // 2. Request shape: 413, idempotency key, body, 428.
  let raw;
  try {
    raw = await readLimitedBody(request, MAX_MODERATION_BODY_BYTES);
  } catch (err) {
    if (err?.code === "too_large") return finish(call, errorResponse(413, "too_large", "The body is over 256 KiB."));
    throw err;
  }
  const key = request.headers.get("Idempotency-Key");
  if (typeof key !== "string" || !key.trim() || key.length > 200) {
    return finish(call, errorResponse(400, "idempotency_key_missing", "An Idempotency-Key header of 1 to 200 characters is required."));
  }
  call.log.idempotency_key = key;

  let body;
  try {
    body = call.bodyDefaults(JSON.parse(raw));
  } catch {
    return finish(call, errorResponse(400, "invalid_body", "The body must be JSON."));
  }
  const shape = bodyProblem(action, body);
  if (shape?.status === 400 || shape?.status === 428) {
    if (body && typeof body === "object" && !Array.isArray(body)) recordBodyFields(call, body);
    return finish(call, errorResponse(shape.status, shape.code, shape.message));
  }
  recordBodyFields(call, body);

  // 3. Idempotency, before the row is read.
  const hash = await requestHash(request.method, call.path, body);
  const stored = await call.db
    .prepare("SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE actor = ? AND key = ?")
    .bind(call.actor, key)
    .first();
  if (stored) {
    if (stored.request_hash !== hash) {
      return finish(call, errorResponse(422, "idempotency_key_reused", "This Idempotency-Key was used with a different body."));
    }
    call.log.event_id = EVENT_ID.test(id) ? id : null;
    const replay = new Response(stored.response_body, {
      status: stored.response_status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Idempotent-Replayed": "true" },
    });
    return finish(call, replay, { errorCode: errorCodeOf(stored.response_body) });
  }

  call.store = { key, hash };
  return decide(call, body, id, 0);
}

/** Steps 4–10 and the write. `attempt` re-runs the state checks once if a concurrent change wins. */
async function decide(call, body, id, attempt) {
  const { action } = call.route;

  // 4. The row.
  const row = EVENT_ID.test(id) ? await readRow(call.db, id) : null;
  if (!row) return finish(call, errorResponse(404, "not_found", "No event with this id."));
  call.log.event_id = row.id;

  // 5. Scope, decision pairing, kill switch.
  const isBot = call.actor === BOT_ACTOR;
  if (!scopesFor(call.actor).has(action)) return finish(call, errorResponse(403, "forbidden", "This token cannot do that."));
  if (action === "publish") {
    const expected = isBot ? "auto_post" : "approve";
    if (body.decision !== expected) {
      return finish(call, errorResponse(403, "forbidden", `This token publishes with decision ${expected}.`));
    }
    if (isBot && call.env.BOT_PUBLISH_ENABLED !== "true") {
      return finish(call, errorResponse(403, "bot_publish_disabled", "Bot publishing is turned off."));
    }
  }

  // 6. Rate limit, then the daily bot publish ceiling.
  if (attempt === 0) {
    const limited = await rateLimited(call);
    if (limited) return finish(call, limited);
    if (action === "publish" && isBot) {
      const capped = await dailyCapReached(call);
      if (capped) return finish(call, capped);
    }
  }

  // 7 and 8. State, then revision.
  const state = { status: row.status, revision: row.revision };
  if (row.status !== REQUIRED_STATUS[action]) {
    return finish(call, errorResponse(409, "not_pending", `The event is ${row.status}.`, {}, { state }));
  }
  if (row.revision !== body.expectedRevision) {
    return finish(call, errorResponse(412, "revision_mismatch", "The event changed since it was read.", {}, { state }));
  }

  // 9. Validation and checks.
  if (action === "publish") {
    const issues = submissionIssues(rowAsSubmission(row));
    if (issues.length) {
      return finish(call, errorResponse(422, "invalid_submission", issues[0], {}, { detail: { issues } }));
    }
  }
  const evidence = evidenceProblem(action, body);
  if (evidence) return finish(call, errorResponse(422, evidence.code, evidence.message));
  if (action === "publish" && isBot) {
    const checks = exactSetProblem(body, call.registry);
    if (checks) {
      return finish(call, errorResponse(422, checks.code, checks.message, {}, checks.detail ? { detail: checks.detail } : {}));
    }
  }

  // 10. Exact duplicates among other live rows (publish only).
  if (action === "publish") {
    const live = await liveRowsByDate(call.db, row.board, [row.event_date]);
    const duplicates = exactDuplicatesFor(row, live.get(row.event_date) ?? [], call.duplicateOptions);
    if (duplicates.length) {
      return finish(call, errorResponse(409, "duplicate", "Another live event has this name or registration URL on this date.", {}, { detail: { duplicates } }));
    }
  }

  // The write. The UPDATE (guarded on status and revision, and for a bot publish on the daily
  // cap), its log row, and its replay record go in one D1 batch, which is one transaction: the
  // log and replay rows are written only if the UPDATE changed the row (changes() = 1), and if
  // any statement fails nothing is written and the call answers 503. No unaudited change.
  const committed = await commit(call, row, body);
  if (committed) return committed;

  const current = await readRow(call.db, row.id);
  const unchanged = current && current.status === row.status && current.revision === row.revision;
  if (unchanged && action === "publish" && isBot) return finish(call, dailyCapResponse(call.now()));
  if (attempt === 0) return decide(call, body, id, 1);
  return finish(call, errorResponse(409, "not_pending", "The event changed while this call ran.", {}, { state }));
}

/** Runs the batch. Returns the 200 response, or null when the guarded UPDATE changed nothing. */
async function commit(call, row, body) {
  const { action } = call.route;
  const now = call.now();
  const stamp = now.toISOString();
  const guard = "WHERE id = ? AND status = ? AND revision = ?";
  const guardBinds = [row.id, REQUIRED_STATUS[action], body.expectedRevision];
  // updated_at tracks field edits (editedSinceFlag); status changes and flags leave it alone.
  let update;
  let after;
  if (action === "publish") {
    const capped = call.actor === BOT_ACTOR;
    update = call.db
      .prepare(
        `UPDATE events SET status = 'published', published_by = ?, published_at = ? ${guard}` +
          (capped ? ` AND ${CAP_COUNT_SQL} < ?` : "")
      )
      .bind(call.actor, stamp, ...guardBinds, ...(capped ? [BOT_ACTOR, dayStartOf(now), DAILY_BOT_PUBLISH_CAP] : []));
    after = { ...row, status: "published", published_by: call.actor, published_at: stamp };
  } else if (action === "reject") {
    update = call.db.prepare(`UPDATE events SET status = 'rejected' ${guard}`).bind(...guardBinds);
    after = { ...row, status: "rejected" };
  } else if (action === "unpublish") {
    update = call.db.prepare(`UPDATE events SET status = 'cancelled' ${guard}`).bind(...guardBinds);
    after = { ...row, status: "cancelled" };
  } else {
    const payload = JSON.stringify(body.payload);
    update = call.db
      .prepare(
        `UPDATE events SET flagged_at = ?, flag_actor = ?, flag_decision = ?, flag_criteria_version = ?, flag_payload_json = ? ${guard}`
      )
      .bind(stamp, call.actor, body.decision, body.criteriaVersion, payload, ...guardBinds);
    after = {
      ...row,
      flagged_at: stamp,
      flag_actor: call.actor,
      flag_decision: body.decision,
      flag_criteria_version: body.criteriaVersion,
      flag_payload_json: payload,
    };
  }

  // duplicates[] is over other rows, so it can be computed before the write.
  const live = await liveRowsByDate(call.db, row.board, [row.event_date]);
  const response = jsonResponse(200, { event: toPendingEvent(after, duplicatesFor(after, live.get(row.event_date) ?? [], call.duplicateOptions)) });
  const text = await response.clone().text();

  const results = await call.db.batch([
    update,
    call.db.prepare(LOG_IF_CHANGED_SQL).bind(...logBinds(call, 200, null)),
    call.db.prepare(STORE_IF_CHANGED_SQL).bind(call.actor, call.store.key, call.store.hash, 200, text),
  ]);
  if ((results[0]?.meta?.changes ?? 0) !== 1) return null;
  return response;
}

async function readRow(db, id) {
  return db.prepare(`SELECT ${ROW_COLUMNS} FROM events WHERE id = ?`).bind(id).first();
}

/** The row in the shape submissionIssues checks (publish and the admin edit re-run today's validation). */
export function rowAsSubmission(row) {
  const body = {
    sport: row.sport,
    board: row.board,
    name: row.name,
    eventDate: row.event_date,
    registrationDeadline: row.registration_deadline,
    cost: row.cost_text,
    category: row.category,
  };
  if (row.end_date != null) body.endDate = row.end_date;
  if (row.location != null) body.location = row.location;
  if (row.registration_url != null) body.registrationUrl = row.registration_url;
  if (row.more_info_url != null) body.moreInfoUrl = row.more_info_url;
  if (row.description != null) body.description = row.description;
  return body;
}

async function limiterAllows(env, key) {
  const limiter = env?.MODERATION_RATE_LIMITER;
  if (!limiter?.limit) return true;
  const { success } = await limiter.limit({ key });
  return success;
}

async function rateLimited(call) {
  if (await limiterAllows(call.env, call.actor)) return null;
  return errorResponse(429, "rate_limited", "Too many requests for this token.", {
    "Retry-After": String(RATE_LIMIT_RETRY_AFTER_SECONDS),
  });
}

// Bot publishes today: events the bot published since 00:00 UTC, counted from the rows themselves,
// so a replay never counts and a later unpublish (which keeps published_at) still does. The same
// condition guards the publish UPDATE, so concurrent publishes cannot overshoot the cap.
const CAP_COUNT_SQL = "(SELECT COUNT(*) FROM events WHERE published_by = ? AND published_at >= ?)";

function dayStartOf(now) {
  return `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
}

async function dailyCapReached(call) {
  const now = call.now();
  const count = await call.db.prepare(`SELECT ${CAP_COUNT_SQL} AS n`).bind(BOT_ACTOR, dayStartOf(now)).first("n");
  if (count < DAILY_BOT_PUBLISH_CAP) return null;
  return dailyCapResponse(now);
}

function dailyCapResponse(now) {
  const dayStart = dayStartOf(now);
  const nextDay = Date.parse(dayStart) + 24 * 60 * 60 * 1000;
  const retryAfter = Math.max(1, Math.ceil((nextDay - now.getTime()) / 1000));
  return errorResponse(429, "daily_publish_cap", `At most ${DAILY_BOT_PUBLISH_CAP} bot publishes per UTC day.`, {
    "Retry-After": String(retryAfter),
  });
}

// ---------------------------------------------------------------------------------------------
// Logging, replay storage, responses

function recordBodyFields(call, body) {
  const { action } = call.route;
  Object.assign(call.log, {
    actor_version: typeof body.actor?.version === "string" ? body.actor.version : null,
    decision: action === "publish" || action === "flag" ? stringOrNull(body.decision) : null,
    reason_codes_json:
      action === "reject" && Array.isArray(body.reasonCodes) && body.reasonCodes.every((code) => typeof code === "string")
        ? JSON.stringify(storedReasonCodes(body.reasonCodes))
        : null,
    reasons_json: (action === "publish" || action === "reject") && Array.isArray(body.reasons) ? JSON.stringify(body.reasons) : null,
    criteria_version: action !== "unpublish" ? stringOrNull(body.criteriaVersion) : null,
    revision: Number.isInteger(body.expectedRevision) ? body.expectedRevision : null,
    lib_sha: stringOrNull(body.libSha),
    public_summary: action === "reject" || action === "unpublish" ? stringOrNull(body.publicSummary)?.trim() ?? null : null,
    evidence_json:
      (action === "publish" || action === "reject") && body.evidence && typeof body.evidence === "object"
        ? JSON.stringify(body.evidence)
        : null,
  });
}

function stringOrNull(value) {
  return typeof value === "string" ? value : null;
}

/**
 * Writes the log row (and, for a state-determined result of a new key, the replay record) and
 * returns the response. Used for every answer except a successful change, which commit() logs
 * atomically with the change. Here nothing changed, so a log failure is reported but never
 * changes the response.
 */
async function finish(call, response, { errorCode } = {}) {
  const text = await response.clone().text();
  const code = errorCode ?? errorCodeOf(text);
  if (!call.db) return response;

  const log = call.log;
  const statements = [call.db.prepare(LOG_SQL).bind(...logBinds(call, response.status, code))];
  if (call.store && STORED(response.status) && code !== "idempotency_key_reused") {
    statements.unshift(
      call.db.prepare(STORE_SQL).bind(call.actor, call.store.key, call.store.hash, response.status, text)
    );
  }
  try {
    if (statements.length === 1) await statements[0].run();
    else await call.db.batch(statements);
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to write moderation log", action: log.action, error: err instanceof Error ? err.message : String(err) }));
  }
  return response;
}

function logBinds(call, status, code) {
  const log = call.log;
  return [
    log.event_id ?? null,
    log.actor,
    log.actor_version ?? null,
    log.action,
    log.decision ?? null,
    log.reason_codes_json ?? null,
    log.reasons_json ?? null,
    log.criteria_version ?? null,
    log.idempotency_key ?? null,
    log.revision ?? null,
    log.lib_sha ?? null,
    status,
    code,
    call.requestId,
    log.public_summary ?? null,
    log.evidence_json ?? null,
  ];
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
  const digest = await sha256(`${method}\n${path}\n${canonicalJson(body)}`);
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** JSON with object keys sorted at every level, so key order never changes the hash. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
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

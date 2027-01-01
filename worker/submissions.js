/**
 * POST /api/submissions (P1-API-4): a pending D1 row, then the GitHub review issue.
 * Contract: docs/api/phase-1-contract.md section 4 and docs/api/openapi.yaml.
 *
 * 1. Origin (403), size (413), JSON (400), then public/lib validation (400 invalid_submission).
 * 2. Exact duplicate of a live (pending or published) row on the same board and date: 409.
 *    The keys come from public/lib/duplicates.js; the partial unique indexes catch a race.
 *    A near match never blocks. It is a hint, recorded in the review issue and the response.
 * 3. The D1 insert is the commit point. After it, the visitor always gets 201.
 * 4. The GitHub issue (dual-write, decision C). Skipped when GitHub is not configured
 *    (staging). On success the row records github_issue_number. On failure the column stays
 *    NULL, which is the retry marker for retryGithubIssues (the nightly cron).
 */

import { findNearDuplicates, normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { readLimitedBody } from "./body.js";
import { earliestToday, submissionDateIssues, submissionIssues, submissionRecord, submissionTarget } from "../public/lib/validate-submission.js";

export const MAX_BODY_BYTES = 8000;
/** Rows younger than this are left to the request that is still creating their issue. */
export const RETRY_MIN_AGE_MS = 10 * 60 * 1000;
/** Issues per cron run. Keeps one run well inside the Worker subrequest limit. */
export const RETRY_BATCH = 10;

const LIVE_COLUMNS = "id, status, name, event_date, registration_url, name_key, url_key";
const INSERT_SQL =
  "INSERT INTO events (id, board, sport, name, event_date, end_date, registration_deadline, cost_text, category, " +
  "location, registration_url, more_info_url, description, source, status, name_key, url_key) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submission', 'pending', ?, ?)";
// updated_at is left alone on purpose: it tracks field edits (editedSinceFlag), and recording
// the issue number is bookkeeping, not an edit.
const RECORD_ISSUE_SQL = "UPDATE events SET github_issue_number = ? WHERE id = ? AND github_issue_number IS NULL";

/**
 * @param {Request} request
 * @param {{ DB?: D1Database, ALLOWED_ORIGINS?: string, GITHUB_TOKEN?: string, GITHUB_OWNER?: string, GITHUB_REPO?: string }} env
 * @param {{ githubFetch?: typeof fetch, newId?: () => string }} [options]
 */
export async function handleSubmission(request, env, { githubFetch = fetch, newId = eventId, now = new Date() } = {}) {
  const origin = request.headers.get("Origin");
  const allowed = String(env?.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const cors = origin && allowed.includes(origin) ? corsHeaders(origin) : null;

  if (request.method === "OPTIONS") {
    if (!cors) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: cors });
  }

  if (request.method !== "POST") {
    return errorResponse(405, "method_not_allowed", "Method not allowed", cors, { Allow: "POST, OPTIONS" });
  }

  if (!cors) {
    return errorResponse(403, "origin_not_allowed", "This form cannot be submitted from this site.", null);
  }

  if (!env?.DB) {
    console.error(JSON.stringify({ message: "D1 binding DB is not configured" }));
    return errorResponse(503, "unavailable", "Submissions are not available right now.", cors);
  }

  let raw;
  try {
    raw = await readLimitedBody(request, MAX_BODY_BYTES);
  } catch (err) {
    if (err?.code === "too_large") {
      return errorResponse(413, "too_large", "Submission is too large.", cors);
    }
    throw err;
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse(400, "invalid_json", "Submission must be JSON.", cors);
  }

  // The date rules apply to new submissions only (never at publish or import), against the
  // earliest "today" on Earth so a same-day event is accepted from any time zone.
  const issues = [...submissionIssues(body), ...submissionDateIssues(body, { today: earliestToday(now) })];
  if (issues.length) {
    return errorResponse(400, "invalid_submission", issues[0], cors, {}, { issues });
  }

  const event = submissionRecord(body);
  const { sport, board } = submissionTarget(body);
  const nameKey = normalizeName(event.name);
  const urlKey = normalizeUrl(event.registrationUrl);

  let live;
  try {
    ({ results: live } = await env.DB.prepare(
      `SELECT ${LIVE_COLUMNS} FROM events WHERE board = ? AND status IN ('pending', 'published') AND event_date = ?`
    )
      .bind(board, event.eventDate)
      .all());
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to read events", error: errorMessage(err) }));
    return errorResponse(503, "unavailable", "Could not submit the event. Try again.", cors);
  }

  const exact = live.find((row) => row.name_key === nameKey) ? "name" : live.find((row) => urlKey && row.url_key === urlKey) ? "url" : null;
  if (exact) return duplicateResponse(exact, cors);

  const near = findNearDuplicates(
    { board, name: event.name, eventDate: event.eventDate, registrationUrl: event.registrationUrl },
    live.map((row) => ({ id: row.id, status: row.status, board, name: row.name, eventDate: row.event_date, registrationUrl: row.registration_url }))
  );

  // The commit point. An id collision (32 random bits) gets one more try with a fresh id.
  let id;
  for (let attempt = 0; ; attempt += 1) {
    id = newId();
    try {
      await env.DB.prepare(INSERT_SQL)
        .bind(
          id,
          board,
          sport,
          event.name,
          event.eventDate,
          event.endDate,
          event.registrationDeadline,
          event.cost,
          event.category,
          event.location ?? null,
          event.registrationUrl ?? null,
          event.moreInfoUrl ?? null,
          event.description ?? null,
          nameKey,
          urlKey
        )
        .run();
      break;
    } catch (err) {
      const message = errorMessage(err);
      // A simultaneous identical submission won: the partial unique indexes answer 409.
      if (/UNIQUE constraint failed: .*events\.name_key/.test(message)) return duplicateResponse("name", cors);
      if (/UNIQUE constraint failed: .*events\.url_key/.test(message)) return duplicateResponse("url", cors);
      if (/UNIQUE constraint failed: events\.id\b/.test(message) && attempt === 0) continue;
      console.error(JSON.stringify({ message: "failed to store submission", error: message }));
      return errorResponse(503, "unavailable", "Could not submit the event. Try again.", cors);
    }
  }
  console.log(JSON.stringify({ message: "submission stored", id, nearMatches: near.length }));

  // From here on the submission is stored; GitHub problems never reach the visitor.
  await openIssueFor(env, issueRecord({ ...event, id }), near, githubFetch);

  return json(near.length ? { ok: true, nearMatch: true } : { ok: true }, 201, cors);
}

/**
 * Nightly retry (scheduled handler): opens the review issue for pending submissions whose
 * issue was never recorded, oldest first, up to RETRY_BATCH per run. Stops at the first GitHub
 * failure so an outage is not hammered. A no-op where GitHub is not configured (staging).
 *
 * @returns {Promise<{ skipped?: string, attempted: number, created: number, failed: number }>}
 */
export async function retryGithubIssues(env, { githubFetch = fetch, now = new Date(), limit = RETRY_BATCH } = {}) {
  const result = { attempted: 0, created: 0, failed: 0 };
  const skipped = !githubConfigured(env) ? "github_not_configured" : !env?.DB ? "db_not_configured" : null;
  if (skipped) {
    console.log(JSON.stringify({ message: "github issue retry skipped", reason: skipped }));
    return { skipped, ...result };
  }

  const cutoff = new Date(now.getTime() - RETRY_MIN_AGE_MS).toISOString();
  const { results: rows } = await env.DB.prepare(
    "SELECT id, board, name, event_date, end_date, registration_deadline, cost_text, category, location, registration_url, " +
      "more_info_url, description FROM events WHERE status = 'pending' AND source = 'submission' " +
      "AND github_issue_number IS NULL AND created_at <= ? ORDER BY created_at, id LIMIT ?"
  )
    .bind(cutoff, limit)
    .all();

  const lookupCache = {};
  for (const row of rows) {
    result.attempted += 1;
    const record = issueRecord({
      id: row.id,
      name: row.name,
      eventDate: row.event_date,
      endDate: row.end_date,
      registrationDeadline: row.registration_deadline,
      cost: row.cost_text,
      category: row.category,
      location: row.location ?? undefined,
      registrationUrl: row.registration_url ?? undefined,
      description: row.description ?? undefined,
      moreInfoUrl: row.more_info_url ?? undefined,
    });
    if (await openIssueFor(env, record, await nearMatchesFor(env, row), githubFetch, { reuseExisting: true, lookupCache })) {
      result.created += 1;
    } else {
      result.failed += 1;
      break;
    }
  }
  console.log(JSON.stringify({ message: "github issue retry", ...result }));
  return result;
}

/** The near-match hint for a stored row, recomputed for the retry. A failed read only drops the hint. */
async function nearMatchesFor(env, row) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT ${LIVE_COLUMNS} FROM events WHERE board = ? AND status IN ('pending', 'published') AND event_date = ?`
    )
      .bind(row.board, row.event_date)
      .all();
    return findNearDuplicates(
      { id: row.id, board: row.board, name: row.name, eventDate: row.event_date, registrationUrl: row.registration_url },
      results.map((other) => ({
        id: other.id,
        status: other.status,
        board: row.board,
        name: other.name,
        eventDate: other.event_date,
        registrationUrl: other.registration_url,
      }))
    );
  } catch (err) {
    console.error(JSON.stringify({ message: "failed to read near matches", id: row.id, error: errorMessage(err) }));
    return [];
  }
}

/**
 * Opens the issue and records its number. Returns true when the number is recorded.
 * With `reuseExisting` (the nightly retry), it first looks for an issue already opened for this
 * row (one whose number was never recorded) and records that one instead of opening a second.
 */
async function openIssueFor(env, record, near, githubFetch, { reuseExisting = false, lookupCache } = {}) {
  if (!githubConfigured(env)) {
    console.log(JSON.stringify({ message: "github issue skipped: not configured", id: record.id }));
    return false;
  }

  let issue = null;
  if (reuseExisting) {
    try {
      const number = await findExistingIssue(env, record.id, githubFetch, lookupCache);
      if (number != null) issue = { number, reused: true };
    } catch (err) {
      // Without the lookup a new issue could be a duplicate, so this row waits for the next run.
      console.error(JSON.stringify({ message: "failed to look up an existing issue", id: record.id, error: errorMessage(err) }));
      return false;
    }
  }

  if (!issue) {
    try {
      issue = await createIssue(env, record, near, githubFetch);
    } catch (err) {
      console.error(JSON.stringify({ message: "failed to create issue", id: record.id, error: errorMessage(err) }));
      return false;
    }
  }

  try {
    await env.DB.prepare(RECORD_ISSUE_SQL).bind(issue.number, record.id).run();
  } catch (err) {
    // The issue exists but the row does not know it. The next retry finds it by its marker.
    console.error(JSON.stringify({ message: "failed to record issue number", id: record.id, issue: issue.number, error: errorMessage(err) }));
    return false;
  }
  console.log(JSON.stringify({ message: issue.reused ? "existing issue recorded" : "issue created", id: record.id, issue: issue.number }));
  return true;
}

/** The hidden line in every review issue that ties it to its D1 row. */
export function issueMarker(id) {
  return `<!-- boardpost-event-id: ${id} -->`;
}

/**
 * The number of an open or closed issue already opened for `id` by this Worker's own GitHub
 * user, or null. The repo is public, so anyone could write the marker into an issue: the search
 * is limited to `author:@me` and each hit's `user.login` is checked against the token's login.
 * A hit matches on the marker, or the JSON `"id"` line for issues opened before the marker
 * existed. Throws when GitHub cannot answer. Retried rows are at least RETRY_MIN_AGE_MS old,
 * which gives GitHub's search index time to catch up. (`label:submission` is not used: an issue
 * falls back to no label when the label is refused.)
 */
async function findExistingIssue(env, id, githubFetch, cache = {}) {
  const query = `repo:${repoPath(env)} is:issue author:@me in:body "${id}"`;
  const response = await github(env, githubFetch, `/search/issues?q=${encodeURIComponent(query)}&per_page=20`);
  if (!response.ok) throw new Error(`search ${response.status}`);
  const { items = [] } = await response.json();
  const marker = issueMarker(id);
  const jsonId = `"id": "${id}"`;
  const candidates = items.filter(
    (item) => !item.pull_request && typeof item.body === "string" && (item.body.includes(marker) || item.body.includes(jsonId))
  );
  if (!candidates.length) return null;
  // Only now is the token's login needed (one /user call per run).
  cache.login ??= await tokenLogin(env, githubFetch);
  const match = candidates.find((item) => item.user?.login === cache.login);
  return match ? match.number : null;
}

/** The login of the GitHub user behind GITHUB_TOKEN. */
async function tokenLogin(env, githubFetch) {
  const response = await github(env, githubFetch, "/user");
  if (!response.ok) throw new Error(`user ${response.status}`);
  const { login } = await response.json();
  if (typeof login !== "string" || !login) throw new Error("user has no login");
  return login;
}

/** GitHub is used only when the token and the repo are all set. Staging leaves the repo empty. */
export function githubConfigured(env) {
  return Boolean(env?.GITHUB_TOKEN && env?.GITHUB_OWNER && env?.GITHUB_REPO);
}

/** The JSON object in the review issue: the year-file event shape, in the Phase 0 key order. */
function issueRecord(event) {
  const record = {
    name: event.name,
    eventDate: event.eventDate,
  };
  // Multi-day events only: one-day events keep the Phase 0 shape exactly.
  if (event.endDate != null && event.endDate !== "") record.endDate = event.endDate;
  Object.assign(record, {
    registrationDeadline: event.registrationDeadline,
    cost: event.cost,
    category: event.category,
  });
  for (const key of ["location", "registrationUrl", "description", "moreInfoUrl"]) {
    if (event[key] != null && event[key] !== "") record[key] = event[key];
  }
  record.id = event.id;
  record.source = "submission";
  return record;
}

/**
 * The review issue: the Phase 0 title, `submission` label, and JSON block. The year files are
 * frozen (0002), so the body points at the moderation API instead of a year file.
 */
async function createIssue(env, record, near, githubFetch) {
  const title = `Event: ${record.name} (${record.eventDate})`;
  const lines = [
    "Submitted from the board for review.",
    "",
    `This event is stored as **pending** (\`${record.id}\`). It is not on the board until it is published.`,
    `- Approve: \`POST /api/moderation/${record.id}/publish\` with the admin token.`,
    `- Turn down: \`POST /api/moderation/${record.id}/reject\` with the admin token.`,
    "",
    "Steps: `docs/api/moderation-runbook.md`. The year files are frozen: do not add this event to them.",
    "",
    "```json",
    JSON.stringify(record, null, 2),
    "```",
  ];
  if (near.length) {
    lines.push(
      "",
      `Possible near duplicate (a hint, not a block): ${near.map((match) => `\`${match.id}\` (${match.status})`).join(", ")}.`
    );
  }
  lines.push("", issueMarker(record.id));
  const body = lines.join("\n");

  const labeled = await github(env, githubFetch, `/repos/${repoPath(env)}/issues`, {
    method: "POST",
    body: JSON.stringify({ title, body, labels: ["submission"] }),
  });

  if (labeled.ok) return labeled.json();

  if (labeled.status === 422) {
    const retry = await github(env, githubFetch, `/repos/${repoPath(env)}/issues`, {
      method: "POST",
      body: JSON.stringify({ title, body }),
    });
    if (retry.ok) return retry.json();
    throw new Error(`issues ${retry.status}`);
  }

  throw new Error(`issues ${labeled.status}`);
}

function eventId() {
  return `evt-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function duplicateResponse(match, cors) {
  const which = match === "url" ? "registration URL and date" : "name and date";
  return errorResponse(409, "duplicate", `An event with this ${which} is already listed.`, cors, {}, { match });
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

function json(payload, status, cors, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...(cors ?? {}), ...headers },
  });
}

function errorResponse(status, code, message, cors, headers = {}, detail = null) {
  const error = { code, message };
  if (detail) error.detail = detail;
  return json({ error }, status, cors, headers);
}

function repoPath(env) {
  return `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`;
}

function github(env, githubFetch, path, init = {}) {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/vnd.github+json");
  headers.set("Authorization", `Bearer ${env.GITHUB_TOKEN}`);
  headers.set("User-Agent", "boardpost-submissions");
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  if (init.body) headers.set("Content-Type", "application/json");
  return githubFetch(`https://api.github.com${path}`, { ...init, headers });
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

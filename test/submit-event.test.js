import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker, { handleRequest } from "../worker/index.js";
import { retryGithubIssues, RETRY_BATCH } from "../worker/submissions.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { useFixedClock } from "./helpers/clock.js";

// New submissions may not be dated in the past; pin "today" so the fixtures never expire.
useFixedClock();

const baseEnv = {
  GITHUB_TOKEN: "test-token",
  GITHUB_OWNER: "brennankreiman",
  GITHUB_REPO: "boardpost",
  ALLOWED_ORIGINS: "http://localhost:8787,https://boardpost.app",
};

const submission = {
  name: "Local Gravel Fondo",
  eventDate: "2027-09-12",
  registrationDeadline: "2027-09-01",
  cost: "$75",
  category: "Gravel",
  location: "Portland, OR",
  registrationUrl: "https://example.com/fondo",
};

function request(body, { method = "POST", origin = "http://localhost:8787", raw } = {}) {
  return new Request("https://boardpost.example/api/submissions", {
    method,
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

function githubMock({ issueStatus = 201, number = 42, failLabeledWith, searchItems = [], searchStatus = 200, login = "boardpost-bot", userStatus = 200 } = {}) {
  const calls = [];
  let next = number;
  const githubFetch = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    if (url === "https://api.github.com/user") {
      if (userStatus !== 200) return new Response("no", { status: userStatus });
      return Response.json({ login });
    }
    if (url.startsWith("https://api.github.com/search/issues?")) {
      if (searchStatus !== 200) return new Response("search down", { status: searchStatus });
      return Response.json({ total_count: searchItems.length, items: searchItems });
    }
    if (url.endsWith("/issues") && init.method === "POST") {
      const payload = JSON.parse(init.body);
      if (failLabeledWith && payload.labels) return new Response("no", { status: failLabeledWith });
      if (issueStatus >= 400) return new Response("down", { status: issueStatus });
      return Response.json({ number: next++ }, { status: issueStatus });
    }
    return new Response("unexpected", { status: 500 });
  };
  return { calls, githubFetch, issueCalls: () => calls.filter((call) => call.url.endsWith("/issues")) };
}

function insertLive(db, overrides = {}) {
  const row = {
    id: `evt-${Math.random().toString(16).slice(2, 10)}`,
    board: "events",
    sport: "cycling",
    name: "Spring Gravel",
    event_date: "2027-09-12",
    registration_deadline: "2027-09-01",
    cost_text: "$50",
    category: "Gravel",
    registration_url: null,
    source: "seed",
    status: "published",
    published_by: "import",
    published_at: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
  if (row.status !== "published" && row.status !== "cancelled") {
    row.published_by = null;
    row.published_at = null;
  }
  row.name_key = normalizeName(row.name);
  row.url_key = row.registration_url ? normalizeUrl(row.registration_url) : null;
  const keys = Object.keys(row);
  db.sqlite
    .prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .run(...keys.map((key) => row[key]));
  return row;
}

const rows = (db) => db.sqlite.prepare("SELECT * FROM events WHERE source = 'submission' ORDER BY created_at, id").all();

describe("POST /api/submissions: request checks (no D1 needed)", () => {
  it("answers a preflight from an allowed origin, and 403 with no body otherwise", async () => {
    const ok = await handleRequest(request(undefined, { method: "OPTIONS" }), baseEnv);
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "http://localhost:8787");
    const refused = await handleRequest(request(undefined, { method: "OPTIONS", origin: "https://evil.example" }), baseEnv);
    assert.equal(refused.status, 403);
    assert.equal(await refused.text(), "");
  });

  it("refuses an unknown origin with 403 origin_not_allowed and no CORS headers", async () => {
    const response = await handleRequest(request(submission, { origin: "https://evil.example" }), baseEnv);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    assert.deepEqual(await response.json(), {
      error: { code: "origin_not_allowed", message: "This form cannot be submitted from this site." },
    });
  });

  it("answers other methods with 405 method_not_allowed and an Allow header", async () => {
    const response = await handleRequest(request(undefined, { method: "GET" }), baseEnv);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("Allow"), "POST, OPTIONS");
    assert.equal((await response.json()).error.code, "method_not_allowed");
  });

  it("answers 503 unavailable when the D1 binding is missing (the legacy top-level Worker)", async () => {
    const { githubFetch, calls } = githubMock();
    const response = await handleRequest(request(submission), baseEnv, githubFetch);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: { code: "unavailable", message: "Submissions are not available right now." },
    });
    assert.equal(calls.length, 0);
  });
});

describe("POST /api/submissions into D1", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  const setup = (overrides = {}) => {
    const db = createD1({ schemaOnly: true });
    return { db, env: { ...baseEnv, DB: db, ...overrides } };
  };

  it("stores a pending row, opens the review issue, records its number, and returns only {ok: true}", async () => {
    const { db, env } = setup();
    const { githubFetch, issueCalls } = githubMock({ number: 77 });
    const response = await handleRequest(request({ ...submission, description: " Bring lights. " }), env, githubFetch);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "http://localhost:8787");
    assert.deepEqual(await response.json(), { ok: true });

    const [row] = rows(db);
    assert.match(row.id, /^evt-[0-9a-f]{8}$/);
    assert.equal(row.status, "pending");
    assert.equal(row.board, "events");
    assert.equal(row.sport, "cycling");
    assert.equal(row.source, "submission");
    assert.equal(row.name, "Local Gravel Fondo");
    assert.equal(row.cost_text, "$75");
    assert.equal(row.description, "Bring lights.");
    assert.equal(row.more_info_url, null);
    assert.equal(row.name_key, normalizeName(submission.name));
    assert.equal(row.url_key, normalizeUrl(submission.registrationUrl));
    assert.equal(row.published_at, null);
    assert.equal(row.github_issue_number, 77);
    assert.equal(row.revision, 1);

    const [call] = issueCalls();
    assert.equal(call.body.title, "Event: Local Gravel Fondo (2027-09-12)");
    assert.deepEqual(call.body.labels, ["submission"]);
    assert.equal(call.init.headers.get("Authorization"), "Bearer test-token");
    assert.ok(call.url.startsWith("https://api.github.com/repos/brennankreiman/boardpost/issues"));
    assert.match(call.body.body, /^Submitted from the board for review\.\n\nThis event is stored as \*\*pending\*\* \(`evt-[0-9a-f]{8}`\)/);
    assert.ok(call.body.body.includes(`POST /api/moderation/${row.id}/publish`), "points at the admin publish path");
    assert.ok(call.body.body.includes("docs/api/moderation-runbook.md"));
    assert.doesNotMatch(call.body.body, /Add this object to/);
    const record = JSON.parse(call.body.body.match(/```json\n([\s\S]*?)\n```/)[1]);
    assert.deepEqual(Object.keys(record), [
      "name", "eventDate", "registrationDeadline", "cost", "category", "location", "registrationUrl", "description", "id", "source",
    ]);
    assert.equal(record.id, row.id, "the issue names the D1 row");
    assert.equal(record.source, "submission");
    assert.doesNotMatch(call.body.body, /near duplicate/);
    assert.ok(call.body.body.endsWith(`\n\n<!-- boardpost-event-id: ${row.id} -->`), "the hidden marker ties the issue to the row");
  });

  it("refuses invalid submissions with 400 invalid_submission, the first problem as the message, and every problem in detail", async () => {
    const { db, env } = setup();
    const { githubFetch, calls } = githubMock();
    const response = await handleRequest(request({ ...submission, name: "", category: "road" }), env, githubFetch);
    assert.equal(response.status, 400);
    const { error } = await response.json();
    assert.equal(error.code, "invalid_submission");
    assert.equal(error.message, "name is required");
    assert.equal(error.detail.issues.length, 2);
    assert.match(error.detail.issues[1], /^category must be one of: Alleycat/);
    assert.equal(rows(db).length, 0);
    assert.equal(calls.length, 0);
  });

  it("refuses a non-JSON body (400 invalid_json) and an oversized one (413 too_large)", async () => {
    const { env } = setup();
    const bad = await handleRequest(request(undefined, { raw: "{nope" }), env);
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: "invalid_json", message: "Submission must be JSON." } });
    const big = await handleRequest(request({ ...submission, description: "x".repeat(9000) }), env);
    assert.equal(big.status, 413);
    assert.equal((await big.json()).error.code, "too_large");
  });

  it("accepts sport cycling and board events, and refuses an unknown sport or the local board", async () => {
    const { db, env } = setup({ GITHUB_TOKEN: "" });
    const ok = await handleRequest(request({ ...submission, sport: "cycling", board: "events" }), env);
    assert.equal(ok.status, 201);
    for (const extra of [{ sport: "curling" }, { board: "local" }]) {
      const response = await handleRequest(request({ ...submission, name: "Another", ...extra }), env);
      assert.equal(response.status, 400, JSON.stringify(extra));
      assert.equal((await response.json()).error.code, "invalid_submission");
    }
    assert.equal(rows(db).length, 1);
  });

  for (const status of ["published", "pending"]) {
    it(`409 duplicate on the same NFKC name and date as a ${status} row, with no row and no issue`, async () => {
      const { db, env } = setup();
      // The full-width letters fold to ASCII under NFKC.
      insertLive(db, { name: "Local Gravel Fondo", status });
      const { githubFetch, calls } = githubMock();
      const response = await handleRequest(request({ ...submission, name: "  ＬＯＣＡＬ gravel   Fondo " }), env, githubFetch);
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), {
        error: { code: "duplicate", message: "An event with this name and date is already listed.", detail: { match: "name" } },
      });
      assert.equal(rows(db).length, 0);
      assert.equal(calls.length, 0);
    });
  }

  it("409 duplicate on the same registration URL key and date, with the Phase 0 wording", async () => {
    const { db, env } = setup();
    insertLive(db, { name: "Something Else", registration_url: "https://example.com/fondo/?utm_source=x" });
    const response = await handleRequest(request(submission), env);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.message, "An event with this registration URL and date is already listed.");
  });

  it("treats an NFC/NFD pair as an exact duplicate", async () => {
    const { db, env } = setup({ GITHUB_TOKEN: "" });
    insertLive(db, { name: "Café Fondo".normalize("NFC") });
    const response = await handleRequest(request({ ...submission, name: "Café Fondo".normalize("NFD") }), env);
    assert.equal(response.status, 409);
  });

  it("lets a rejected or cancelled row be submitted again (decision F), and a different date is never a duplicate", async () => {
    const { db, env } = setup({ GITHUB_TOKEN: "" });
    insertLive(db, { name: submission.name, status: "rejected" });
    insertLive(db, { name: submission.name, status: "cancelled", registration_url: submission.registrationUrl });
    insertLive(db, { name: submission.name, event_date: "2027-09-13" });
    const response = await handleRequest(request(submission), env);
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true });
  });

  it("maps a lost insert race on the unique index to 409, not 503", async () => {
    const { db, env } = setup({ GITHUB_TOKEN: "" });
    // The pre-check sees nothing; the row appears before the insert (a simultaneous submit).
    const racing = {
      prepare(sql) {
        if (sql.startsWith("INSERT INTO events")) insertLive(db, { name: submission.name, status: "pending" });
        return db.prepare(sql);
      },
    };
    const response = await handleRequest(request(submission), { ...env, DB: racing });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.detail.match, "name");
    assert.equal(rows(db).length, 0, "only the seeded racing row, which is source seed");
  });

  it("near match: still 201, flags nearMatch without naming the other row, and lists it in the issue", async () => {
    const { db, env } = setup();
    const other = insertLive(db, { name: "The Local Gravel-Fondo 2027", status: "pending" });
    const { githubFetch, issueCalls } = githubMock();
    const response = await handleRequest(request(submission), env, githubFetch);
    assert.equal(response.status, 201);
    const payload = await response.json();
    assert.deepEqual(payload, { ok: true, nearMatch: true });
    assert.doesNotMatch(JSON.stringify(payload), /evt-/);
    assert.match(issueCalls()[0].body.body, new RegExp(`Possible near duplicate \\(a hint, not a block\\): \`${other.id}\` \\(pending\\)\\.$`, "m"));
    assert.equal(rows(db).length, 1);
  });

  it("staging (no token, empty repo vars): 201 into D1, no GitHub call, the issue number stays empty", async () => {
    const { db, env } = setup({ GITHUB_TOKEN: "", GITHUB_OWNER: "", GITHUB_REPO: "" });
    const { githubFetch, calls } = githubMock();
    const response = await handleRequest(request(submission), env, githubFetch);
    assert.equal(response.status, 201);
    assert.equal(calls.length, 0);
    assert.equal(rows(db)[0].github_issue_number, null);
  });

  it("a token with empty repo vars still opens no issue", async () => {
    const { env } = setup({ GITHUB_OWNER: "", GITHUB_REPO: "" });
    const { githubFetch, calls } = githubMock();
    assert.equal((await handleRequest(request(submission), env, githubFetch)).status, 201);
    assert.equal(calls.length, 0);
  });

  it("GitHub failure after the insert: still 201, and the row keeps a NULL issue number for the retry", async () => {
    const { db, env } = setup();
    const { githubFetch } = githubMock({ issueStatus: 502 });
    const response = await handleRequest(request(submission), env, githubFetch);
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(rows(db)[0].github_issue_number, null);

    const thrower = async () => {
      throw new Error("network down");
    };
    const again = await handleRequest(request({ ...submission, name: "Other Ride", registrationUrl: "" }), env, thrower);
    assert.equal(again.status, 201);
  });

  it("answers 503 when the duplicate read fails, before any insert", async () => {
    const { db, env } = setup();
    db.failNext({ match: /^SELECT .* FROM events WHERE board = \?/ });
    const response = await handleRequest(request(submission), env);
    assert.equal(response.status, 503);
    assert.equal(rows(db).length, 0);
  });

  it("issue created but recording its number fails: still 201, and the NULL marker stays for the retry", async () => {
    const { db, env } = setup();
    db.failNext({ match: "UPDATE events SET github_issue_number" });
    const { githubFetch, issueCalls } = githubMock({ number: 12 });
    const response = await handleRequest(request(submission), env, githubFetch);
    assert.equal(response.status, 201);
    assert.equal(issueCalls().length, 1);
    assert.equal(rows(db)[0].github_issue_number, null);
  });

  it("falls back to an unlabeled issue when the label is refused (422), as in Phase 0", async () => {
    const { db, env } = setup();
    const { githubFetch, issueCalls } = githubMock({ failLabeledWith: 422, number: 9 });
    assert.equal((await handleRequest(request(submission), env, githubFetch)).status, 201);
    assert.equal(issueCalls().length, 2);
    assert.equal(issueCalls()[1].body.labels, undefined);
    assert.equal(rows(db)[0].github_issue_number, 9);
  });

  it("answers 503 unavailable with the Phase 0 wording when the D1 write fails", async () => {
    const { db, env } = setup();
    db.failNext({ match: "INSERT INTO events" });
    const { githubFetch, calls } = githubMock();
    const response = await handleRequest(request(submission), env, githubFetch);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: { code: "unavailable", message: "Could not submit the event. Try again." } });
    assert.equal(calls.length, 0);
  });

  it("works through the Worker's router at /api/submissions on top of the 0002 import", async () => {
    const db = createD1();
    const env = { ...baseEnv, GITHUB_TOKEN: "", DB: db, ASSETS: { fetch: async () => new Response("asset") } };
    const make = (body) => request(body);
    const created = await worker.fetch(make(submission), env);
    assert.equal(created.status, 201);
    const [imported] = db.sqlite.prepare("SELECT name, event_date FROM events WHERE source = 'seed' AND event_date >= '2027-01-01' ORDER BY event_date LIMIT 1").all();
    const dup = await worker.fetch(make({ ...submission, name: imported.name, eventDate: imported.event_date, registrationDeadline: imported.event_date, registrationUrl: "" }), env);
    assert.equal(dup.status, 409);
  });
});

describe("nightly GitHub issue retry", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  const now = new Date("2027-01-10T03:17:00.000Z");
  const setup = () => {
    const db = createD1({ schemaOnly: true });
    return { db, env: { ...baseEnv, DB: db } };
  };
  const pending = (db, id, createdAt, extra = {}) =>
    insertLive(db, { id, name: `Ride ${id}`, status: "pending", source: "submission", created_at: createdAt, ...extra });

  it("opens issues for old pending submissions with no issue number, oldest first, and records them", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000002", "2027-01-09T10:00:00.000Z");
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z", { more_info_url: "https://example.com/info" });
    pending(db, "evt-00000003", "2027-01-10T03:12:00.000Z"); // 5 minutes old: still in flight
    pending(db, "evt-00000004", "2027-01-09T09:00:00.000Z", { github_issue_number: 5 });
    insertLive(db, { id: "evt-00000005", name: "Rejected", status: "rejected", source: "submission", created_at: "2027-01-01T00:00:00.000Z" });
    insertLive(db, { id: "evt-00000006", name: "Imported", event_date: "2027-09-14" });

    const { githubFetch, issueCalls } = githubMock({ number: 100 });
    const result = await retryGithubIssues(env, { githubFetch, now });
    assert.deepEqual(result, { attempted: 2, created: 2, failed: 0 });
    const ids = issueCalls().map((call) => JSON.parse(call.body.body.match(/```json\n([\s\S]*?)\n```/)[1]).id);
    assert.deepEqual(ids, ["evt-00000001", "evt-00000002"]);
    const first = JSON.parse(issueCalls()[0].body.body.match(/```json\n([\s\S]*?)\n```/)[1]);
    assert.equal(first.moreInfoUrl, "https://example.com/info");
    assert.equal(issueCalls()[0].body.title, "Event: Ride evt-00000001 (2027-09-12)");

    const numbers = Object.fromEntries(
      db.sqlite.prepare("SELECT id, github_issue_number AS n FROM events").all().map((row) => [row.id, row.n])
    );
    assert.equal(numbers["evt-00000001"], 100);
    assert.equal(numbers["evt-00000002"], 101);
    assert.equal(numbers["evt-00000003"], null);
    assert.equal(numbers["evt-00000004"], 5);
  });

  it("recomputes the near-match hint for the retried issue", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z", { name: "Cascade Gravel Grinder 2027" });
    insertLive(db, { id: "evt-000000ff", name: "The Cascade Gravel-Grinder" });
    const { githubFetch, issueCalls } = githubMock();
    await retryGithubIssues(env, { githubFetch, now });
    assert.match(issueCalls()[0].body.body, /Possible near duplicate \(a hint, not a block\): `evt-000000ff` \(published\)\.$/m);
  });

  it("records an issue already opened for the row (marker or JSON id) instead of opening a second one", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z");
    pending(db, "evt-00000002", "2027-01-09T10:00:00.000Z");
    const { githubFetch, calls, issueCalls } = githubMock({
      number: 500,
      searchItems: [
        { number: 11, user: { login: "boardpost-bot" }, body: "Some other issue mentioning evt-00000001 in passing." },
        { number: 12, user: { login: "boardpost-bot" }, body: "...\n\n<!-- boardpost-event-id: evt-00000001 -->" },
        { number: 13, user: { login: "boardpost-bot" }, pull_request: {}, body: "<!-- boardpost-event-id: evt-00000002 -->" },
      ],
    });
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), { attempted: 2, created: 2, failed: 0 });
    const numbers = db.sqlite.prepare("SELECT id, github_issue_number AS n FROM events ORDER BY id").all();
    assert.deepEqual(numbers.map((r) => r.n), [12, 500], "row 1 reuses #12; a PR never counts, so row 2 gets a new issue");
    assert.equal(issueCalls().length, 1);
    const search = calls.find((call) => call.url.includes("/search/issues"));
    assert.match(decodeURIComponent(search.url), /repo:brennankreiman\/boardpost is:issue author:@me in:body "evt-00000001"/);
    assert.equal(calls.filter((call) => call.url === "https://api.github.com/user").length, 1, "the login is read once per run");

    // Issues opened before the marker existed carry the id in the JSON block.
    const legacy = setup();
    pending(legacy.db, "evt-00000003", "2027-01-09T09:00:00.000Z");
    const old = githubMock({ searchItems: [{ number: 7, user: { login: "boardpost-bot" }, body: '```json\n{\n  "id": "evt-00000003"\n}\n```' }] });
    await retryGithubIssues(legacy.env, { githubFetch: old.githubFetch, now });
    assert.equal(old.issueCalls().length, 0);
    assert.equal(legacy.db.sqlite.prepare("SELECT github_issue_number AS n FROM events").get().n, 7);
  });

  it("ignores a matching issue opened by anyone but the token's user (the repo is public)", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z");
    const { githubFetch, issueCalls } = githubMock({
      number: 600,
      searchItems: [
        { number: 66, user: { login: "someone-else" }, body: "<!-- boardpost-event-id: evt-00000001 -->" },
        { number: 67, body: '"id": "evt-00000001"' },
      ],
    });
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), { attempted: 1, created: 1, failed: 0 });
    assert.equal(issueCalls().length, 1, "a new issue, not someone else's");
    assert.equal(db.sqlite.prepare("SELECT github_issue_number AS n FROM events").get().n, 600);
  });

  it("if the token's login cannot be read, a candidate is not trusted and nothing is opened", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z");
    const { githubFetch, issueCalls } = githubMock({
      userStatus: 401,
      searchItems: [{ number: 66, user: { login: "boardpost-bot" }, body: "<!-- boardpost-event-id: evt-00000001 -->" }],
    });
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), { attempted: 1, created: 0, failed: 1 });
    assert.equal(issueCalls().length, 0);
  });

  it("a failed issue search opens nothing and stops the run, so no duplicate can be created", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z");
    pending(db, "evt-00000002", "2027-01-09T10:00:00.000Z");
    const { githubFetch, issueCalls } = githubMock({ searchStatus: 403 });
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), { attempted: 1, created: 0, failed: 1 });
    assert.equal(issueCalls().length, 0);
  });

  it("does not touch updated_at when recording the issue number", async () => {
    const { db, env } = setup();
    pending(db, "evt-0000000a", "2027-01-09T09:00:00.000Z", { updated_at: "2027-01-09T09:00:00.000Z" });
    await retryGithubIssues(env, { githubFetch: githubMock().githubFetch, now });
    assert.equal(db.sqlite.prepare("SELECT updated_at FROM events").get().updated_at, "2027-01-09T09:00:00.000Z");
  });

  it("a failed issue-number update stops the run and leaves the NULL marker for the next one", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z");
    pending(db, "evt-00000002", "2027-01-09T10:00:00.000Z");
    db.failNext({ match: "UPDATE events SET github_issue_number" });
    const { githubFetch } = githubMock({ number: 30 });
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), { attempted: 1, created: 0, failed: 1 });
    // A failed record stops the run like a GitHub failure; the next run picks both rows up again.
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM events WHERE github_issue_number IS NULL").get().n, 2);
  });

  it("stops at the first GitHub failure and leaves the rest for the next run", async () => {
    const { db, env } = setup();
    pending(db, "evt-00000001", "2027-01-09T09:00:00.000Z");
    pending(db, "evt-00000002", "2027-01-09T10:00:00.000Z");
    const { githubFetch, issueCalls } = githubMock({ issueStatus: 503 });
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), { attempted: 1, created: 0, failed: 1 });
    assert.equal(issueCalls().length, 1);
  });

  it(`handles at most ${RETRY_BATCH} rows per run`, async () => {
    const { db, env } = setup();
    for (let i = 0; i < RETRY_BATCH + 3; i += 1) {
      pending(db, `evt-${String(i).padStart(8, "0")}`, `2027-01-09T09:${String(i).padStart(2, "0")}:00.000Z`);
    }
    const result = await retryGithubIssues(env, { githubFetch: githubMock().githubFetch, now });
    assert.equal(result.created, RETRY_BATCH);
  });

  it("is a no-op without GitHub (staging), with no D1 query", async () => {
    const { githubFetch, calls } = githubMock();
    const env = { DB: { prepare: () => assert.fail("no query") }, GITHUB_TOKEN: "", GITHUB_OWNER: "", GITHUB_REPO: "" };
    assert.deepEqual(await retryGithubIssues(env, { githubFetch, now }), {
      skipped: "github_not_configured", attempted: 0, created: 0, failed: 0,
    });
    assert.equal(calls.length, 0);
  });

  it("is wired to the Worker's scheduled handler", async () => {
    const waited = [];
    await worker.scheduled({ cron: "17 3 * * *" }, { GITHUB_TOKEN: "" }, { waitUntil: (p) => waited.push(p) });
    assert.equal(waited.length, 1);
    assert.equal((await waited[0]).githubIssueRetry.skipped, "github_not_configured");
  });
});

// P1-QA-2 (#32): round trips through D1 on the shared fake.
//   year-file shape → 0002 import SQL → D1 → GET /api/events: identical, for awkward text too
//   form → POST /api/submissions → D1 → issue JSON and GET /api/events: identical
//   D1 → nightly retry issue: the same JSON as the submit-time issue
//   D1 → R2 year-file export (P1-API-5): byte for byte the frozen public/data/events files
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildImportSql, loadYearFiles } from "../scripts/import-year-files.js";
import { handleEvents } from "../worker/events.js";
import { handleSubmission, retryGithubIssues } from "../worker/submissions.js";
import { normalizeName, normalizeUrl } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { readFileSync, readdirSync } from "node:fs";
import { exportToR2 } from "../worker/nightly.js";
import { useFixedClock } from "./helpers/clock.js";

// New submissions may not be dated in the past; pin "today" so the fixtures never expire.
useFixedClock();

/** Minimal in-memory R2 bucket: put, list (prefix, one page), delete, plus a text() reader. */
function memoryBucket() {
  const objects = new Map();
  return {
    async put(key, value) {
      objects.set(key, String(value));
    },
    async list({ prefix = "" } = {}) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },
    text: (key) => objects.get(key),
    keys: () => [...objects.keys()],
  };
}

const skip = !hasSqlite && "node:sqlite is not available";
const ORIGIN = "https://board.example";
const github = { GITHUB_TOKEN: "test-token", GITHUB_OWNER: "owner", GITHUB_REPO: "repo" };
const ALL = "?from=1900-01-01&to=2999-12-31";

async function apiEvents(env) {
  const res = await handleEvents(new Request(`${ORIGIN}/api/events${ALL}`), env, { now: new Date("2027-01-01T00:00:00Z") });
  assert.equal(res.status, 200);
  return (await res.json()).events;
}

const byId = (a, b) => (a.id < b.id ? -1 : 1);
const withSport = (event) => ({ sport: "cycling", endDate: null, ...event });

/** Year-file events whose text stresses SQL quoting, comments, and Unicode. */
const AWKWARD = [
  {
    id: "evt-qa-quote",
    name: "O'Brien's ''Double'' Crit",
    eventDate: "2027-04-03",
    registrationDeadline: "2027-03-30",
    cost: "$5 -- cash; card",
    category: "Road",
    location: "St. John's, NL",
    registrationUrl: "https://example.com/r?a=1&b='x'&c=--",
    source: "seed",
  },
  {
    id: "evt-qa-comment",
    name: "Ride /* not a comment */ -- still the name",
    eventDate: "2027-04-03",
    registrationDeadline: "2027-04-01",
    cost: "Free",
    category: "Alleycat",
    description: "Line one;\nline two with \"double quotes\" and a backslash \\ and a tab\there.",
    moreInfoUrl: "https://example.com/info#section",
    source: "submission",
  },
  {
    id: "evt-qa-unicode",
    name: "Cafe\u0301 Ride \u2014 \u5317\u4eac \ud83d\udeb2 \u0141\u00f3d\u017a",
    eventDate: "2027-04-04",
    registrationDeadline: "2027-04-02",
    cost: "\u20ac20\u201330",
    category: "Gravel",
    location: "Montr\u00e9al, QC",
    source: "seed",
  },
  {
    id: "evt-qa-max",
    name: "N".repeat(120),
    eventDate: "2027-04-05",
    registrationDeadline: "2027-04-05",
    cost: "C".repeat(40),
    category: "Track",
    location: "L".repeat(80),
    description: "D".repeat(600),
    source: "seed",
  },
];

describe("round trip: year-file events → import SQL → D1 → GET /api/events", { skip }, () => {
  it("awkward text survives quoting, comments, and Unicode unchanged (NFD stays NFD)", async () => {
    const DB = createD1({ schemaOnly: true });
    await DB.exec(buildImportSql(AWKWARD));
    const events = await apiEvents({ DB });
    assert.deepEqual([...events].sort(byId), AWKWARD.map(withSport).sort(byId));
    const nfd = events.find((e) => e.id === "evt-qa-unicode");
    assert.equal(nfd.name, AWKWARD[2].name, "the name is stored as written, not normalized");
  });

  it("stores keys from public/lib for every imported row", async () => {
    const DB = createD1({ schemaOnly: true });
    await DB.exec(buildImportSql(AWKWARD));
    const { results } = await DB.prepare("SELECT id, name, registration_url, name_key, url_key FROM events").all();
    for (const row of results) {
      assert.equal(row.name_key, normalizeName(row.name), row.id);
      assert.equal(row.url_key, normalizeUrl(row.registration_url), row.id);
    }
  });

  it("the real year files: same events and keys after 0002, field for field", async () => {
    const DB = createD1();
    const files = loadYearFiles();
    assert.deepEqual([...(await apiEvents({ DB }))].sort(byId), files.map(withSport).sort(byId));
    const { results } = await DB.prepare("SELECT name, registration_url, name_key, url_key FROM events").all();
    for (const row of results) {
      assert.equal(row.name_key, normalizeName(row.name));
      assert.equal(row.url_key, normalizeUrl(row.registration_url));
    }
  });

  it("D1 → R2 year-file export (P1-API-5) equals public/data/events byte for byte", async () => {
    const DB = createD1();
    const BACKUPS = memoryBucket();
    const result = await exportToR2({ DB, BACKUPS }, { now: new Date("2027-01-02T03:17:00Z") });
    const dir = new URL("../public/data/events/", import.meta.url);
    const names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
    assert.equal(result.files, names.length);
    for (const name of names) {
      const file = readFileSync(new URL(name, dir), "utf8");
      assert.equal(BACKUPS.text(`latest/events/${name}`), file, `latest/events/${name}`);
      assert.equal(BACKUPS.text(`snapshots/2027-01-02/events/${name}`), file, `snapshots/2027-01-02/events/${name}`);
    }
    assert.deepEqual(BACKUPS.keys().filter((key) => key.startsWith("latest/")).sort(), names.map((n) => `latest/events/${n}`));
  });
});

describe("round trip: form → POST /api/submissions → D1 → issue and GET /api/events", { skip }, () => {
  const form = {
    name: "  O'Brien's Cafe\u0301 Crit -- Night  ",
    eventDate: "2027-05-09",
    registrationDeadline: "2027-05-01",
    cost: " $25 ",
    category: "Road",
    location: " St. John's, NL ",
    registrationUrl: " https://example.com/reg?x=1&y=2 ",
    description: " Bring lights;\nhelmets required. ",
    moreInfoUrl: " https://example.com/info ",
  };
  // What the board should show: trimmed, otherwise as written.
  const trimmed = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]));

  async function submitAndPublish() {
    const DB = createD1({ schemaOnly: true });
    const issues = [];
    const githubFetch = async (url, init = {}) => {
      if (url.includes("/search/issues")) return Response.json({ items: [] });
      issues.push(JSON.parse(init.body));
      return Response.json({ number: 500 + issues.length }, { status: 201 });
    };
    const res = await handleSubmission(
      new Request(`${ORIGIN}/api/submissions`, {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, unknownField: "dropped" }),
      }),
      { DB, ALLOWED_ORIGINS: ORIGIN, ...github },
      { githubFetch },
    );
    assert.equal(res.status, 201);
    // Publishing is P1-API-6; flip the row directly to read it back through the public API.
    await DB.prepare(
      "UPDATE events SET status = 'published', published_by = 'admin:qa', published_at = '2027-01-02T00:00:00.000Z'",
    ).run();
    return { DB, issues };
  }

  const issueJson = (issue) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(issue.body)[1]);

  it("GET /api/events shows exactly the trimmed submission, plus id, source and sport", async () => {
    const { DB } = await submitAndPublish();
    const [event] = await apiEvents({ DB });
    const { id, ...rest } = event;
    assert.match(id, /^evt-[0-9a-f]{8}$/);
    assert.deepEqual(rest, { sport: "cycling", endDate: null, ...trimmed, source: "submission" });
  });

  it("the issue's JSON object is the same event the D1 row serves", async () => {
    const { DB, issues } = await submitAndPublish();
    const [event] = await apiEvents({ DB });
    const { sport, endDate, ...served } = event;
    assert.equal(endDate, null, "a one-day event: no endDate in the issue, null from the API");
    assert.equal(sport, "cycling");
    assert.deepEqual(issueJson(issues[0]), served);
  });

  it("the nightly retry opens an issue with the same JSON as the submit-time issue", async () => {
    const DB = createD1({ schemaOnly: true });
    const issues = [];
    const ok = async (url, init = {}) => {
      // The retry may first search for an issue already opened for the row: none here.
      if (url.includes("/search/issues")) return Response.json({ items: [] });
      issues.push(JSON.parse(init.body));
      return Response.json({ number: 900 + issues.length }, { status: 201 });
    };
    const env = { DB, ALLOWED_ORIGINS: ORIGIN, ...github };
    const request = () =>
      new Request(`${ORIGIN}/api/submissions`, {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });

    // First environment: GitHub works at submit time.
    await handleSubmission(request(), env, { githubFetch: ok });
    const direct = issueJson(issues.pop());

    // Second: GitHub is down at submit time, and the retry opens the issue later.
    const DB2 = createD1({ schemaOnly: true });
    const env2 = { ...env, DB: DB2 };
    const down = async () => new Response("down", { status: 502 });
    assert.equal((await handleSubmission(request(), env2, { githubFetch: down })).status, 201);
    // "11 minutes later" from the row's own created_at (SQLite's real clock), not Date.now(), which
    // another test in this file may have fixed: once the real date passed that fixed date, a
    // Date.now()-based cutoff fell before created_at and the retry skipped the row.
    const createdAt = await DB2.prepare("SELECT created_at FROM events").first("created_at");
    const result = await retryGithubIssues(env2, { githubFetch: ok, now: new Date(Date.parse(createdAt) + 11 * 60 * 1000) });
    assert.deepEqual(result, { attempted: 1, created: 1, failed: 0 });
    const retried = issueJson(issues.pop());

    const { id: directId, ...directRest } = direct;
    const { id: retriedId, ...retriedRest } = retried;
    assert.match(directId, /^evt-/);
    assert.match(retriedId, /^evt-/);
    assert.deepEqual(retriedRest, directRest);
    assert.deepEqual(Object.keys(retried), Object.keys(direct), "same key order as the Phase 0 issue");
    assert.equal(await DB2.prepare("SELECT github_issue_number FROM events").first("github_issue_number"), 901);
  });
});

// P1-QA-2 (#32): exact duplicates (409), NFC/NFD and NFKC spellings, and near-match hints
// (201, never 409), through POST /api/submissions on the shared D1 fake. Fixtures:
// test/fixtures/near-matches.js, written from docs/api/phase-1-contract.md section 3.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleSubmission } from "../worker/submissions.js";
import { findNearDuplicates } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { insertEvent } from "./fakes/events.js";
import { DATE, DUPLICATE_CASES } from "./fixtures/near-matches.js";
import { useFixedClock } from "./helpers/clock.js";

// New submissions may not be dated in the past; pin "today" so the fixtures never expire.
useFixedClock();

const skip = !hasSqlite && "node:sqlite is not available";
const ORIGIN = "https://board.example";
const github = { GITHUB_TOKEN: "test-token", GITHUB_OWNER: "owner", GITHUB_REPO: "repo" };

function envFor(DB) {
  return { DB, ALLOWED_ORIGINS: ORIGIN, ...github };
}

function githubMock() {
  const issues = [];
  const githubFetch = async (url, init = {}) => {
    if (url.includes("/search/issues")) return Response.json({ items: [] });
    issues.push(JSON.parse(init.body));
    return Response.json({ number: 1000 + issues.length }, { status: 201 });
  };
  return { issues, githubFetch };
}

function submissionBody(fields) {
  return {
    eventDate: DATE,
    registrationDeadline: "2027-08-01",
    cost: "$40",
    category: "Road",
    ...fields,
  };
}

async function submit(env, fields, githubFetch) {
  const request = new Request(`${ORIGIN}/api/submissions`, {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify(submissionBody(fields)),
  });
  const res = await handleSubmission(request, env, { githubFetch });
  return { status: res.status, body: await res.json() };
}

/** Insert the case's existing row with the given status. */
async function seed(DB, existing, status = "published") {
  return insertEvent(DB, {
    name: existing.name,
    event_date: existing.eventDate ?? DATE,
    registration_deadline: "2027-08-01",
    registration_url: existing.registrationUrl ?? null,
    status,
    source: status === "pending" ? "submission" : "seed",
  });
}

const count = async (DB) => DB.prepare("SELECT count(*) AS n FROM events").first("n");

describe("duplicate fixtures: public/lib findNearDuplicates", () => {
  for (const c of DUPLICATE_CASES) {
    it(`${c.rule} → ${c.expect}`, () => {
      const candidate = { board: "events", eventDate: DATE, ...c.submitted };
      const other = { id: "evt-existing", board: "events", eventDate: c.existing.eventDate ?? DATE, ...c.existing };
      const near = findNearDuplicates(candidate, [other]);
      // Exact matches are a 409 elsewhere and are never also reported as near.
      assert.deepEqual(near.map((m) => m.id), c.expect === "near" ? ["evt-existing"] : []);
      for (const match of near) assert.equal(match.match, "near");
    });
  }
});

for (const status of ["published", "pending"]) {
  describe(`POST /api/submissions against a live ${status} row`, { skip }, () => {
    for (const c of DUPLICATE_CASES) {
      it(`${c.rule} → ${c.expect}`, async () => {
        const DB = createD1({ schemaOnly: true });
        const existing = await seed(DB, c.existing, status);
        const { issues, githubFetch } = githubMock();
        const { status: code, body } = await submit(envFor(DB), c.submitted, githubFetch);

        if (c.expect.startsWith("exact-")) {
          assert.equal(code, 409);
          assert.equal(body.error.code, "duplicate");
          assert.deepEqual(body.error.detail, { match: c.expect.slice("exact-".length) });
          assert.equal(await count(DB), 1, "a 409 stores nothing");
          assert.equal(issues.length, 0, "a 409 opens no issue");
          return;
        }

        assert.equal(code, 201, "a near match is a hint, never a block");
        assert.equal(await count(DB), 2, "the submission is stored");
        assert.equal(issues.length, 1);
        if (c.expect === "near") {
          assert.deepEqual(body, { ok: true, nearMatch: true });
          assert.ok(issues[0].body.includes(`\`${existing.id}\` (${status})`), "the issue names the near match");
        } else {
          assert.deepEqual(body, { ok: true });
          assert.ok(!issues[0].body.includes(existing.id), "no hint without a near match");
        }
        assert.ok(!JSON.stringify(body).includes(existing.id), "the response never names another event");
      });
    }
  });
}

describe("rejected and cancelled rows never block or hint", { skip }, () => {
  for (const status of ["rejected", "cancelled"]) {
    for (const c of DUPLICATE_CASES.filter((x) => x.expect !== "none")) {
      it(`${status}: ${c.rule} → 201 without nearMatch`, async () => {
        const DB = createD1({ schemaOnly: true });
        await seed(DB, c.existing, status);
        const { githubFetch } = githubMock();
        const { status: code, body } = await submit(envFor(DB), c.submitted, githubFetch);
        assert.equal(code, 201);
        assert.deepEqual(body, { ok: true });
      });
    }
  }
});

describe("pending duplicates from the form itself", { skip }, () => {
  it("the second identical submission is 409 while the first is pending", async () => {
    const DB = createD1({ schemaOnly: true });
    const { githubFetch, issues } = githubMock();
    const fields = { name: "Twice Submitted", registrationUrl: "https://twice.example/reg" };
    assert.equal((await submit(envFor(DB), fields, githubFetch)).status, 201);
    const again = await submit(envFor(DB), fields, githubFetch);
    assert.equal(again.status, 409);
    assert.deepEqual(again.body.error.detail, { match: "name" });
    assert.equal(issues.length, 1);
    const row = await DB.prepare("SELECT status, source FROM events").first();
    assert.deepEqual(row, { status: "pending", source: "submission" });
  });

  it("NFD after NFC, and the same URL under another name, are 409 against the pending row", async () => {
    const DB = createD1({ schemaOnly: true });
    const { githubFetch } = githubMock();
    assert.equal((await submit(envFor(DB), { name: "Caf\u00e9 Crit", registrationUrl: "https://crit.example/r" }, githubFetch)).status, 201);
    const nfd = await submit(envFor(DB), { name: "Cafe\u0301 Crit" }, githubFetch);
    assert.equal(nfd.status, 409);
    assert.deepEqual(nfd.body.error.detail, { match: "name" });
    const url = await submit(envFor(DB), { name: "Something Else", registrationUrl: "https://CRIT.example/r/" }, githubFetch);
    assert.equal(url.status, 409);
    assert.deepEqual(url.body.error.detail, { match: "url" });
    assert.equal(await count(DB), 1);
  });

  it("after the pending row is rejected, the same event can be submitted again", async () => {
    const DB = createD1({ schemaOnly: true });
    const { githubFetch } = githubMock();
    assert.equal((await submit(envFor(DB), { name: "Second Chance" }, githubFetch)).status, 201);
    await DB.prepare("UPDATE events SET status = 'rejected'").run();
    assert.equal((await submit(envFor(DB), { name: "second  chance" }, githubFetch)).status, 201);
    assert.equal(await count(DB), 2);
  });

  it("a duplicate of an imported year-file event (0002) is 409", async () => {
    const DB = createD1();
    const seedRow = await DB.prepare("SELECT name, event_date FROM events ORDER BY id LIMIT 1").first();
    const { githubFetch } = githubMock();
    const res = await submit(envFor(DB), { name: ` ${seedRow.name.toUpperCase()} `, eventDate: seedRow.event_date, registrationDeadline: seedRow.event_date }, githubFetch);
    assert.equal(res.status, 409);
  });

  it("the stored name keeps the visitor's spelling; only name_key is normalized", async () => {
    const DB = createD1({ schemaOnly: true });
    const { githubFetch } = githubMock();
    await submit(envFor(DB), { name: "Cafe\u0301 Crit" }, githubFetch);
    const row = await DB.prepare("SELECT name, name_key FROM events").first();
    assert.equal(row.name, "Cafe\u0301 Crit");
    assert.equal(row.name_key, "caf\u00e9 crit");
  });
});

describe("lost race: the unique index answers 409", { skip }, () => {
  // Another request inserts the same event between this request's duplicate read and its write.
  function racingDb(rowFields) {
    const DB = createD1({ schemaOnly: true });
    const prepare = DB.prepare;
    let raced = false;
    DB.prepare = (sql) => {
      if (!raced && sql.startsWith("INSERT INTO events")) {
        raced = true;
        const values = { ...rowFields };
        const keys = Object.keys(values);
        DB.sqlite.prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => values[k]));
      }
      return prepare(sql);
    };
    return DB;
  }
  const racer = {
    id: "evt-racer",
    name: "Race Condition Crit",
    event_date: DATE,
    registration_deadline: "2027-08-01",
    cost_text: "$1",
    category: "Road",
    source: "submission",
    status: "pending",
    name_key: "race condition crit",
    url_key: "racer.example/reg",
  };

  it("on name_key", async () => {
    const DB = racingDb({ ...racer, url_key: null });
    const { githubFetch, issues } = githubMock();
    const res = await submit(envFor(DB), { name: "Race Condition Crit" }, githubFetch);
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.error.detail, { match: "name" });
    assert.equal(issues.length, 0);
    assert.equal(await count(DB), 1);
  });

  it("on url_key", async () => {
    const DB = racingDb({ ...racer, name_key: "other name" });
    const { githubFetch } = githubMock();
    const res = await submit(envFor(DB), { name: "Race Condition Crit", registrationUrl: "https://racer.example/reg" }, githubFetch);
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.error.detail, { match: "url" });
  });
});

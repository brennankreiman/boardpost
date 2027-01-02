// Multi-day events: the optional end date (migration 0004, public/lib/end-date.js), end to end.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { END_DATE_ISSUES, MAX_EVENT_DAYS, addDays, endDateIssues, eventLengthDays, lastEventDay } from "../public/lib/end-date.js";
import { DATE_ISSUES, submissionIssues, submissionRecord } from "../public/lib/validate-submission.js";
import { filterEvents } from "../public/lib/filter-events.js";
import { eventIcs } from "../public/calendar.js";
import { handleEvents } from "../worker/events.js";
import { handleSubmission, retryGithubIssues } from "../worker/submissions.js";
import { handleModeration } from "../worker/moderation/index.js";
import { eventJsonLd, eventMeta } from "../worker/meta.js";
import { buildExport, toYearFileEvent } from "../worker/nightly.js";
import { parseYearFiles } from "../scripts/import-year-files.js";
import { planRestore, restoreSql } from "../scripts/restore-from-r2.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { insertEvent } from "./fakes/events.js";

const skip = !hasSqlite && "node:sqlite is not available";
const ORIGIN = "https://board.example";
const END_BEFORE = "The end date must be on or after the event date.";
const TOO_LONG = "An event can run for at most 14 days.";

describe("end-date rules (public/lib/end-date.js)", () => {
  it("are 14 days at most, with copy the form can map", () => {
    assert.equal(MAX_EVENT_DAYS, 14);
    assert.deepEqual(END_DATE_ISSUES, { endBeforeEvent: END_BEFORE, endTooLong: TOO_LONG });
    assert.equal(DATE_ISSUES.endBeforeEvent, END_BEFORE);
    assert.equal(DATE_ISSUES.endTooLong, TOO_LONG);
  });

  it("an absent, null or blank endDate is a one-day event", () => {
    for (const endDate of [undefined, null, "", "   "]) assert.deepEqual(endDateIssues({ eventDate: "2027-03-01", endDate }), [], String(endDate));
  });

  it("accepts the same day through 13 days later (14 days in all), across months and years", () => {
    for (const [eventDate, endDate] of [
      ["2027-03-01", "2027-03-01"],
      ["2027-03-01", "2027-03-14"],
      ["2027-02-25", "2027-03-10"],
      ["2027-12-25", "2028-01-07"],
      ["2028-02-20", "2028-03-04"], // leap year
    ]) {
      assert.deepEqual(endDateIssues({ eventDate, endDate }), [], `${eventDate}..${endDate}`);
    }
  });

  it("refuses an end before the start, or a 15th day", () => {
    assert.deepEqual(endDateIssues({ eventDate: "2027-03-02", endDate: "2027-03-01" }), [END_BEFORE]);
    assert.deepEqual(endDateIssues({ eventDate: "2027-03-01", endDate: "2027-03-15" }), [TOO_LONG]);
    assert.deepEqual(endDateIssues({ eventDate: "2027-12-25", endDate: "2028-01-08" }), [TOO_LONG]);
  });

  it("refuses a malformed or impossible endDate as a format problem", () => {
    for (const endDate of ["2027-3-5", "2027-02-30", "next week", 20270305, {}, true]) {
      assert.deepEqual(endDateIssues({ eventDate: "2027-03-01", endDate }), ["endDate must be YYYY-MM-DD"], String(endDate));
    }
  });

  it("leaves order and span to a real eventDate (a bad eventDate is reported once, elsewhere)", () => {
    assert.deepEqual(endDateIssues({ eventDate: "nope", endDate: "2027-03-01" }), []);
  });

  it("eventLengthDays, addDays and lastEventDay", () => {
    assert.equal(eventLengthDays("2027-03-01", "2027-03-01"), 1);
    assert.equal(eventLengthDays("2027-03-01", "2027-03-14"), 14);
    assert.equal(eventLengthDays("2027-03-30", "2027-04-02"), 4); // across a DST change in the US
    assert.equal(addDays("2027-03-01", -13), "2027-02-16");
    assert.equal(addDays("2027-12-31", 1), "2028-01-01");
    assert.equal(lastEventDay({ eventDate: "2027-03-01", endDate: "2027-03-03" }), "2027-03-03");
    assert.equal(lastEventDay({ eventDate: "2027-03-01", endDate: null }), "2027-03-01");
    assert.equal(lastEventDay({ eventDate: "2027-03-01" }), "2027-03-01");
    // Invalid ends never stretch an event.
    assert.equal(lastEventDay({ eventDate: "2027-03-01", endDate: "2027-02-01" }), "2027-03-01");
    assert.equal(lastEventDay({ eventDate: "2027-03-01", endDate: "2027-05-01" }), "2027-03-01");
    assert.equal(lastEventDay({ eventDate: "2027-03-01", endDate: "garbage" }), "2027-03-01");
  });
});

describe("submissions with an endDate", () => {
  const valid = { name: "Stage Race", eventDate: "2027-05-01", registrationDeadline: "2027-04-01", cost: "$200", category: "Road" };

  it("submissionIssues applies the rules (so publish and edit re-check them)", () => {
    assert.deepEqual(submissionIssues({ ...valid, endDate: "2027-05-03" }), []);
    assert.deepEqual(submissionIssues({ ...valid, endDate: "2027-04-30" }), [END_BEFORE]);
    assert.deepEqual(submissionIssues({ ...valid, endDate: "2027-05-15" }), [TOO_LONG]);
  });

  it("submissionRecord trims it, and stores null when it is absent or blank", () => {
    assert.equal(submissionRecord({ ...valid, endDate: " 2027-05-03 " }).endDate, "2027-05-03");
    assert.equal(submissionRecord({ ...valid, endDate: "" }).endDate, null);
    assert.equal(submissionRecord(valid).endDate, null);
  });

  const post = (body) =>
    new Request(`${ORIGIN}/api/submissions`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("POST stores end_date, and the review issue JSON carries endDate after eventDate", { skip }, async () => {
    const DB = createD1({ schemaOnly: true });
    const issues = [];
    const githubFetch = async (url, init = {}) => {
      if (url.includes("/search/issues")) return Response.json({ items: [] });
      issues.push(JSON.parse(init.body));
      return Response.json({ number: 7 }, { status: 201 });
    };
    const env = { DB, ALLOWED_ORIGINS: ORIGIN, GITHUB_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_REPO: "r" };
    const res = await handleSubmission(post({ ...valid, endDate: "2027-05-03" }), env, { githubFetch, now: new Date("2027-01-01T12:00:00Z") });
    assert.equal(res.status, 201);
    assert.deepEqual(DB.sqlite.prepare("SELECT event_date, end_date FROM events").all().map((r) => ({ ...r })), [
      { event_date: "2027-05-01", end_date: "2027-05-03" },
    ]);
    const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(issues[0].body)[1]);
    assert.deepEqual(Object.keys(json).slice(0, 3), ["name", "eventDate", "endDate"]);
    assert.equal(json.endDate, "2027-05-03");
  });

  it("POST without endDate stores NULL and the issue JSON keeps the one-day shape", { skip }, async () => {
    const DB = createD1({ schemaOnly: true });
    const issues = [];
    const githubFetch = async (url, init = {}) => {
      if (url.includes("/search/issues")) return Response.json({ items: [] });
      issues.push(JSON.parse(init.body));
      return Response.json({ number: 7 }, { status: 201 });
    };
    const env = { DB, ALLOWED_ORIGINS: ORIGIN, GITHUB_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_REPO: "r" };
    assert.equal((await handleSubmission(post(valid), env, { githubFetch, now: new Date("2027-01-01T12:00:00Z") })).status, 201);
    assert.equal(DB.sqlite.prepare("SELECT end_date FROM events").get().end_date, null);
    assert.ok(!("endDate" in JSON.parse(/```json\n([\s\S]*?)\n```/.exec(issues[0].body)[1])));
  });

  it("POST refuses a bad end date with 400 invalid_submission and the visitor copy, writing nothing", { skip }, async () => {
    const DB = createD1({ schemaOnly: true });
    const env = { DB, ALLOWED_ORIGINS: ORIGIN, GITHUB_TOKEN: "" };
    for (const [endDate, message] of [
      ["2027-05-16", TOO_LONG],
      ["2027-04-30", END_BEFORE],
      ["soon", "endDate must be YYYY-MM-DD"],
    ]) {
      const res = await handleSubmission(post({ ...valid, endDate }), env, { now: new Date("2027-01-01T12:00:00Z") });
      assert.equal(res.status, 400);
      const { error } = await res.json();
      assert.equal(error.code, "invalid_submission");
      assert.equal(error.message, message);
      assert.deepEqual(error.detail.issues, [message]);
    }
    assert.equal(DB.sqlite.prepare("SELECT count(*) AS n FROM events").get().n, 0);
  });
});

describe("migration 0004: events.end_date", { skip }, () => {
  const tryInsert = (db, overrides) => insertEvent(db, { event_date: "2027-05-01", registration_deadline: "2027-04-01", ...overrides });

  it("is nullable and takes a date from the event day to 13 days later", async () => {
    const db = createD1({ schemaOnly: true });
    await tryInsert(db, { end_date: null });
    await tryInsert(db, { name: "B", end_date: "2027-05-01" });
    await tryInsert(db, { name: "C", end_date: "2027-05-14" });
    assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM events").get().n, 3);
  });

  it("CHECK refuses a bad shape, an end before the start, and a 15th day", async () => {
    const db = createD1({ schemaOnly: true });
    for (const end_date of ["2027/05/03", "20270503", "2027-05-3", "2027-04-30", "2027-05-15", "2027-05-99", "2027-13-01", "2027-05-03 12:00", "2027-05-03T12:00"]) {
      await assert.rejects(tryInsert(db, { name: `X ${end_date}`, end_date }), /CHECK constraint failed/, end_date);
    }
  });
});

describe("endDate survives the nightly issue retry and is re-checked at publish", { skip }, () => {
  it("retryGithubIssues puts endDate in the review issue JSON", async () => {
    const DB = createD1({ schemaOnly: true });
    await insertEvent(DB, {
      id: "evt-retry1", name: "Stage Race", status: "pending", source: "submission",
      event_date: "2027-06-01", end_date: "2027-06-04", registration_deadline: "2027-05-01", created_at: "2027-01-09T09:00:00.000Z",
    });
    const bodies = [];
    const githubFetch = async (url, init = {}) => {
      if (url.includes("/search/issues")) return Response.json({ items: [] });
      bodies.push(JSON.parse(init.body));
      return Response.json({ number: 9 }, { status: 201 });
    };
    const env = { DB, GITHUB_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_REPO: "r" };
    const result = await retryGithubIssues(env, { githubFetch, now: new Date("2027-01-10T03:17:00.000Z") });
    assert.equal(result.created, 1);
    assert.equal(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(bodies[0].body)[1]).endDate, "2027-06-04");
  });

  it("publish re-runs the endDate rules on the stored row (422 invalid_submission)", async () => {
    const DB = createD1({ schemaOnly: true });
    // 2027-02-30 passes the SQL backstop (SQLite reads it as March 2) but not the JS date check.
    await insertEvent(DB, { id: "evt-oddend", name: "Odd End", status: "pending", source: "submission", event_date: "2027-02-20", end_date: "2027-02-30", registration_deadline: "2027-02-01" });
    const res = await handleModeration(
      new Request(`${ORIGIN}/api/moderation/evt-oddend/publish`, {
        method: "POST",
        headers: { Authorization: "Bearer admin", "Idempotency-Key": "k1", "Content-Type": "application/json" },
        body: JSON.stringify({ actor: { version: "test@1.0.0" }, decision: "approve", expectedRevision: 1 }),
      }),
      { DB, MODERATION_ADMIN_TOKEN: "admin", MODERATION_TOKEN: "bot", BOT_PUBLISH_ENABLED: "false" }
    );
    assert.equal(res.status, 422);
    const { error } = await res.json();
    assert.equal(error.code, "invalid_submission");
    assert.deepEqual(error.detail.issues, ["endDate must be YYYY-MM-DD"]);
  });
});

describe("GET /api/events and /api/events/:id with end dates", { skip }, () => {
  const now = new Date("2027-03-10T12:00:00Z"); // today (UTC) is 2027-03-10
  const get = async (DB, query = "") => {
    const res = await handleEvents(new Request(`${ORIGIN}/api/events${query}`), { DB }, { now });
    return { status: res.status, body: await res.json() };
  };

  async function seeded() {
    const DB = createD1({ schemaOnly: true });
    await insertEvent(DB, { id: "evt-ended", name: "Ended", event_date: "2027-03-01", end_date: "2027-03-09", registration_deadline: "2027-02-01" });
    await insertEvent(DB, { id: "evt-running", name: "Running", event_date: "2027-02-25", end_date: "2027-03-10", registration_deadline: "2027-02-01" });
    await insertEvent(DB, { id: "evt-oneday-past", name: "Yesterday", event_date: "2027-03-09", registration_deadline: "2027-02-01" });
    await insertEvent(DB, { id: "evt-today", name: "Today", event_date: "2027-03-10", registration_deadline: "2027-02-01" });
    await insertEvent(DB, { id: "evt-later", name: "Later", event_date: "2027-04-01", end_date: "2027-04-03", registration_deadline: "2027-03-01" });
    return DB;
  }

  it("returns endDate on every event: the date, or null", async () => {
    const { body } = await get(await seeded(), "?from=2027-01-01");
    const byId = Object.fromEntries(body.events.map((e) => [e.id, e.endDate]));
    assert.deepEqual(byId, { "evt-running": "2027-03-10", "evt-ended": "2027-03-09", "evt-oneday-past": null, "evt-today": null, "evt-later": "2027-04-03" });
  });

  it("default (upcoming): an event stays on the board through its end date, in start-date order", async () => {
    const { body } = await get(await seeded());
    assert.deepEqual(body.events.map((e) => e.id), ["evt-running", "evt-today", "evt-later"]);
  });

  it("from bounds the last day and to bounds the first day (overlap)", async () => {
    const DB = await seeded();
    assert.deepEqual((await get(DB, "?from=2027-03-09&to=2027-03-09")).body.events.map((e) => e.id), ["evt-running", "evt-ended", "evt-oneday-past"]);
    assert.deepEqual((await get(DB, "?to=2027-02-28")).body.events.map((e) => e.id), ["evt-running"]);
    assert.deepEqual((await get(DB, "?from=2027-04-03")).body.events.map((e) => e.id), ["evt-later"]);
    assert.deepEqual((await get(DB, "?from=2027-04-04")).body.events.map((e) => e.id), []);
  });

  it("the longest event (14 days) is still found on its last day", async () => {
    const DB = createD1({ schemaOnly: true });
    await insertEvent(DB, { id: "evt-long", event_date: "2027-02-25", end_date: "2027-03-10", registration_deadline: "2027-02-01" });
    assert.deepEqual((await get(DB, "?from=2027-03-10")).body.events.map((e) => e.id), ["evt-long"]);
    assert.deepEqual((await get(DB, "?from=2027-03-11")).body.events.map((e) => e.id), []);
  });

  it("keeps reading the order from the index, with no temporary sort", async () => {
    const DB = await seeded();
    const before = DB.queries.length;
    await get(DB);
    const { sql, params } = DB.queries[before];
    const plan = DB.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...params)
      .map((step) => step.detail)
      .join("\n");
    assert.match(plan, /events_board_status_date/, plan);
    assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
    assert.ok(params.includes("2027-02-25"), "lower bound is from minus 13 days");
  });

  it("/api/events/:id returns endDate too", async () => {
    const DB = await seeded();
    const res = await handleEvents(new Request(`${ORIGIN}/api/events/evt-ended`), { DB }, { now });
    assert.equal((await res.json()).event.endDate, "2027-03-09");
    const one = await handleEvents(new Request(`${ORIGIN}/api/events/evt-today`), { DB }, { now });
    assert.equal((await one.json()).event.endDate, null);
  });
});

describe("the board's filterEvents agrees with the API", () => {
  const events = [
    { id: "a", name: "A", eventDate: "2027-03-01", endDate: "2027-03-09", category: "Road" },
    { id: "b", name: "B", eventDate: "2027-02-25", endDate: "2027-03-10", category: "Road" },
    { id: "c", name: "C", eventDate: "2027-03-09", endDate: null, category: "Road" },
    { id: "d", name: "D", eventDate: "2027-03-10", category: "Road" },
    { id: "bad", name: "Bad", eventDate: "2027-03-01", endDate: "2027-06-01", category: "Road" }, // invalid end is ignored
  ];

  it("upcoming keeps running events through their last day", () => {
    assert.deepEqual(filterEvents(events, { today: "2027-03-10" }).map((e) => e.id), ["b", "d"]);
  });

  it("from/to overlap, as on the server", () => {
    assert.deepEqual(filterEvents(events, { from: "2027-03-09", to: "2027-03-09" }).map((e) => e.id), ["b", "a", "c"]);
  });
});

describe("moderation shows endDate on pending rows", { skip }, () => {
  it("GET /api/moderation/pending includes it (null for one day)", async () => {
    const DB = createD1({ schemaOnly: true });
    await insertEvent(DB, { id: "evt-multi", name: "Multi", status: "pending", source: "submission", event_date: "2027-05-01", end_date: "2027-05-03" });
    await insertEvent(DB, { id: "evt-single", name: "Single", status: "pending", source: "submission", event_date: "2027-05-02" });
    const res = await handleModeration(
      new Request(`${ORIGIN}/api/moderation/pending`, { headers: { Authorization: "Bearer admin" } }),
      { DB, MODERATION_ADMIN_TOKEN: "admin", MODERATION_TOKEN: "bot" }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    const items = [...(body.items ?? []), ...(body.flagged ?? []), ...(body.unflagged ?? [])];
    const byId = Object.fromEntries((items.length ? items : body.events ?? []).map((e) => [e.id, e.endDate]));
    assert.deepEqual(byId, { "evt-multi": "2027-05-03", "evt-single": null });
  });
});

describe("share tags and JSON-LD", () => {
  const base = { id: "evt-x", name: "Tour", eventDate: "2027-04-18", registrationDeadline: "2027-04-01", cost: "$50", category: "Road", sport: "cycling" };

  it("JSON-LD endDate is the end date when set, else the event date", () => {
    assert.equal(eventJsonLd({ ...base, endDate: "2027-04-20" }, "https://boardpost.app").endDate, "2027-04-20");
    assert.equal(eventJsonLd({ ...base, endDate: null }, "https://boardpost.app").endDate, "2027-04-18");
    assert.equal(eventJsonLd(base, "https://boardpost.app").endDate, "2027-04-18");
  });

  it("the share description shows the date range for a multi-day event", () => {
    const multi = eventMeta({ ...base, endDate: "2027-04-20" }, "https://boardpost.app").description;
    assert.match(multi, /^Sun, Apr 18\s*[–-]\s*Tue, Apr 20, 2027 · \$50/);
    assert.match(eventMeta(base, "https://boardpost.app").description, /^Sun, Apr 18, 2027 · \$50/);
  });
});

describe(".ics for multi-day events", () => {
  const base = { id: "evt-x", name: "Tour", eventDate: "2027-04-18", registrationDeadline: "2027-04-01", cost: "$50" };
  const ics = (event) => eventIcs(event, { url: "https://boardpost.app/?event=evt-x", now: new Date("2027-01-01T00:00:00Z") });

  it("DTEND is the day after the end date (exclusive), across month and year ends", () => {
    assert.match(ics({ ...base, endDate: "2027-04-20" }), /DTSTART;VALUE=DATE:20270418\r\nDTEND;VALUE=DATE:20270421\r\n/);
    assert.match(ics({ ...base, eventDate: "2027-12-30", endDate: "2027-12-31" }), /DTEND;VALUE=DATE:20280101\r\n/);
  });

  it("one-day events (no endDate, null, or an invalid one) keep DTEND = the next day", () => {
    for (const endDate of [undefined, null, "2027-04-01", "2027-06-01"]) {
      assert.match(ics({ ...base, endDate }), /DTEND;VALUE=DATE:20270419\r\n/, String(endDate));
    }
  });
});

describe("backups carry endDate", { skip }, () => {
  it("the nightly export writes endDate after eventDate, only when set", async () => {
    assert.deepEqual(Object.keys(toYearFileEvent({ id: "evt-1", name: "A", event_date: "2027-05-01", end_date: "2027-05-02", registration_deadline: "2027-04-01", cost_text: "$1", category: "Road", source: "seed" })).slice(0, 4), ["id", "name", "eventDate", "endDate"]);
    assert.ok(!("endDate" in toYearFileEvent({ id: "evt-1", name: "A", event_date: "2027-05-01", end_date: null, source: "seed" })));
    const DB = createD1({ schemaOnly: true });
    await insertEvent(DB, { id: "evt-multi", name: "Multi", event_date: "2027-05-01", end_date: "2027-05-03" });
    const files = await buildExport(DB);
    assert.equal(JSON.parse(files.get("2027.json"))[0].endDate, "2027-05-03");
  });

  it("the repo year files still refuse endDate; an R2 snapshot may carry it, checked by the same rules", () => {
    const one = (extra) => (name) =>
      name === "index.json"
        ? JSON.stringify({ years: [2027] })
        : JSON.stringify([{ id: "evt-1", name: "A", eventDate: "2027-05-01", registrationDeadline: "2027-04-01", cost: "$1", category: "Road", source: "seed", ...extra }]);
    assert.throws(() => parseYearFiles(one({ endDate: "2027-05-02" })), /unknown field endDate/);
    assert.equal(parseYearFiles(one({ endDate: "2027-05-02" }), { allowEndDate: true })[0].endDate, "2027-05-02");
    assert.throws(() => parseYearFiles(one({ endDate: "2027-05-30" }), { allowEndDate: true }), /at most 14 days/);
  });

  it("a restore writes end_date back", async () => {
    const DB = createD1({ schemaOnly: true });
    const event = { id: "evt-r1", name: "Multi", eventDate: "2027-05-01", endDate: "2027-05-03", registrationDeadline: "2027-04-20", cost: "$20", category: "Road", source: "seed" };
    DB.sqlite.exec(restoreSql(planRestore([event], []), { runAt: "2027-03-11T00:00:00.000Z", snapshot: "latest" }));
    assert.equal(DB.sqlite.prepare("SELECT end_date FROM events WHERE id = 'evt-r1'").get().end_date, "2027-05-03");
  });
});

// Date rules for new submissions (board improvements A1): no past event dates, and the
// register-by date on or before the event date. New submissions only: never at publish or import.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DATE_ISSUES, earliestToday, submissionDateIssues, submissionIssues } from "../public/lib/validate-submission.js";
import { handleSubmission } from "../worker/submissions.js";
import { handleModeration } from "../worker/moderation/index.js";
import { normalizeName } from "../public/lib/duplicates.js";
import { buildImportSql, loadYearFiles } from "../scripts/import-year-files.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const skip = !hasSqlite && "node:sqlite is not available";
const valid = { name: "Ride", eventDate: "2027-05-01", registrationDeadline: "2027-04-01", cost: "Free", category: "Road" };
const PAST = "The event date can't be in the past.";
const DEADLINE = "Register by must be on or before the event date.";

describe("date-rule messages", () => {
  it("are the visitor copy the form maps to its fields", () => {
    assert.deepEqual(DATE_ISSUES, {
      eventDatePast: PAST,
      deadlineAfterEvent: DEADLINE,
      endBeforeEvent: "The end date must be on or after the event date.",
      endTooLong: "An event can run for at most 14 days.",
    });
    assert.ok(Object.isFrozen(DATE_ISSUES));
  });
});

describe("earliestToday: the earliest calendar date anywhere (UTC-12)", () => {
  it("is the UTC date 12 hours ago", () => {
    assert.equal(earliestToday(new Date("2027-01-01T11:59:59.999Z")), "2026-12-31");
    assert.equal(earliestToday(new Date("2027-01-01T12:00:00.000Z")), "2027-01-01");
    assert.equal(earliestToday(new Date("2027-03-01T05:00:00.000Z")), "2027-02-28");
  });

  it("never refuses a same-day event from any US time zone, at any time of day", () => {
    const zones = [
      "Pacific/Pago_Pago", // American Samoa, UTC-11
      "Pacific/Honolulu", // UTC-10
      "America/Anchorage",
      "America/Los_Angeles",
      "America/Denver",
      "America/Phoenix",
      "America/Chicago",
      "America/New_York",
      "America/Puerto_Rico",
      "Pacific/Guam", // UTC+10
    ];
    const localDate = (instant, timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);
    // Every quarter hour across two days, one of them in daylight saving time.
    for (const start of [Date.UTC(2027, 0, 10), Date.UTC(2027, 6, 10)]) {
      for (let t = start; t < start + 2 * 86_400_000; t += 15 * 60_000) {
        const now = new Date(t);
        for (const zone of zones) {
          const today = localDate(now, zone);
          const body = { ...valid, eventDate: today, registrationDeadline: today };
          assert.deepEqual(submissionDateIssues(body, { today: earliestToday(now) }), [], `${zone} at ${now.toISOString()}`);
        }
      }
    }
  });
});

describe("submissionDateIssues", () => {
  const today = "2027-03-10";

  it("accepts today, future dates, and a deadline on or before the event", () => {
    assert.deepEqual(submissionDateIssues({ ...valid, eventDate: today, registrationDeadline: today }, { today }), []);
    assert.deepEqual(submissionDateIssues({ ...valid, eventDate: "2027-03-11", registrationDeadline: "2027-03-01" }, { today }), []);
    // A deadline already passed is fine: some events take day-of entries.
    assert.deepEqual(submissionDateIssues({ ...valid, eventDate: "2027-04-01", registrationDeadline: "2026-12-01" }, { today }), []);
  });

  it("refuses an event dated before today, and a deadline after the event", () => {
    assert.deepEqual(submissionDateIssues({ ...valid, eventDate: "2027-03-09", registrationDeadline: "2027-03-01" }, { today }), [PAST]);
    assert.deepEqual(submissionDateIssues({ ...valid, eventDate: "2027-04-01", registrationDeadline: "2027-04-02" }, { today }), [DEADLINE]);
    assert.deepEqual(submissionDateIssues({ ...valid, eventDate: "2027-03-01", registrationDeadline: "2027-03-05" }, { today }), [PAST, DEADLINE]);
  });

  it("leaves missing or malformed dates to submissionIssues, so each problem is reported once", () => {
    for (const body of [
      { ...valid, eventDate: "" },
      { ...valid, eventDate: "2027-02-31", registrationDeadline: "2027-12-31" },
      { ...valid, eventDate: "2027-04-01", registrationDeadline: "soon" },
      { ...valid, eventDate: 20270401 },
      null,
    ]) {
      assert.deepEqual(submissionDateIssues(body, { today }), []);
    }
  });

  it("is not part of submissionIssues, which publish and the import still use", () => {
    assert.deepEqual(submissionIssues({ ...valid, eventDate: "2001-01-01", registrationDeadline: "2001-02-01" }), []);
  });
});

const ORIGIN = "https://board.example";
function post(body) {
  return new Request(`${ORIGIN}/api/submissions`, {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/submissions applies the date rules", { skip }, () => {
  const env = () => ({ DB: createD1({ schemaOnly: true }), ALLOWED_ORIGINS: ORIGIN, GITHUB_TOKEN: "" });

  it("refuses a past event or a late deadline with 400 invalid_submission, and writes nothing", async () => {
    const e = env();
    const now = new Date("2027-03-10T18:00:00.000Z");
    for (const [body, message] of [
      [{ ...valid, eventDate: "2027-03-08", registrationDeadline: "2027-03-01" }, PAST],
      [{ ...valid, eventDate: "2027-04-01", registrationDeadline: "2027-04-02" }, DEADLINE],
    ]) {
      const res = await handleSubmission(post(body), e, { now });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: { code: "invalid_submission", message, detail: { issues: [message] } } });
    }
    assert.equal(e.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get().n, 0);
  });

  it("lists the date problems after the field problems", async () => {
    const res = await handleSubmission(post({ ...valid, name: "", eventDate: "2027-03-08", registrationDeadline: "2027-03-01" }), env(), { now: new Date("2027-03-10T18:00:00.000Z") });
    assert.deepEqual((await res.json()).error.detail.issues, ["name is required", PAST]);
  });

  it("accepts a same-day event late in the evening in Honolulu (already tomorrow in UTC)", async () => {
    const e = env();
    // 23:30 on 2027-03-10 in Honolulu is 09:30 on 2027-03-11 UTC.
    const res = await handleSubmission(post({ ...valid, eventDate: "2027-03-10", registrationDeadline: "2027-03-10" }), e, {
      now: new Date("2027-03-11T09:30:00.000Z"),
    });
    assert.equal(res.status, 201);
    assert.equal(e.DB.sqlite.prepare("SELECT status FROM events").get().status, "pending");
  });
});

describe("the date rules never apply to existing rows", { skip }, () => {
  it("the product owner can still publish a pending event whose date has passed, or whose deadline is after its date", async () => {
    const db = createD1({ schemaOnly: true });
    const rows = [
      { id: "evt-pastdate", name: "Over Already", event_date: "2026-11-01", registration_deadline: "2026-10-01" },
      { id: "evt-latedead", name: "Late Deadline", event_date: "2027-06-01", registration_deadline: "2027-06-05" },
    ];
    for (const row of rows) {
      db.sqlite
        .prepare(
          "INSERT INTO events (id, name, event_date, registration_deadline, cost_text, category, source, status, name_key) VALUES (?, ?, ?, ?, '$5', 'Road', 'submission', 'pending', ?)"
        )
        .run(row.id, row.name, row.event_date, row.registration_deadline, normalizeName(row.name));
    }
    const env = { DB: db, MODERATION_ADMIN_TOKEN: "admin-token", BOT_PUBLISH_ENABLED: "false" };
    for (const row of rows) {
      const res = await handleModeration(
        new Request(`${ORIGIN}/api/moderation/${row.id}/publish`, {
          method: "POST",
          headers: { Authorization: "Bearer admin-token", "Idempotency-Key": row.id, "Content-Type": "application/json" },
          body: JSON.stringify({ actor: { version: "test" }, decision: "approve", expectedRevision: 1 }),
        }),
        env,
        { now: () => new Date("2027-03-10T12:00:00.000Z") }
      );
      assert.equal(res.status, 200, row.id);
    }
    assert.deepEqual(db.sqlite.prepare("SELECT status FROM events ORDER BY id").all().map((r) => r.status), ["published", "published"]);
  });

  it("the year-file import still loads every event, past ones included", () => {
    const events = loadYearFiles();
    assert.ok(events.some((event) => event.eventDate < "2027-01-01"), "the import has past events");
    const db = createD1({ schemaOnly: true });
    db.sqlite.exec(buildImportSql(events));
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM events WHERE status = 'published'").get().n, events.length);
  });
});

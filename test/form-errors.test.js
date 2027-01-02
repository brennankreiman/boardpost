import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DATE_FIELD_COPY, dateFieldErrors, responseIssues } from "../public/form-errors.js";
import { DATE_ISSUES, submissionDateIssues } from "../public/lib/validate-submission.js";
import { endDateIssues } from "../public/lib/end-date.js";
import { readFileSync } from "node:fs";
import { handleSubmission } from "../worker/submissions.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const today = "2026-12-30";

describe("dateFieldErrors", () => {
  it("maps every issue submissionDateIssues can return to a field (guards against wording drift)", () => {
    const past = submissionDateIssues({ eventDate: "2026-12-29", registrationDeadline: "2026-12-01" }, { today });
    const inverted = submissionDateIssues({ eventDate: "2027-02-01", registrationDeadline: "2027-02-02" }, { today });
    assert.equal(past.length, 1);
    assert.equal(inverted.length, 1);
    assert.deepEqual(dateFieldErrors(past), { eventDate: DATE_FIELD_COPY.eventDate });
    assert.deepEqual(dateFieldErrors(inverted), { registrationDeadline: DATE_FIELD_COPY.registrationDeadline });
  });

  it("reports both, in field order", () => {
    const both = submissionDateIssues({ eventDate: "2026-12-01", registrationDeadline: "2026-12-05" }, { today });
    assert.deepEqual(Object.keys(dateFieldErrors([...both].reverse())), ["eventDate", "registrationDeadline"]);
  });

  it("allows an event today, and a deadline on the event day", () => {
    assert.deepEqual(
      dateFieldErrors(submissionDateIssues({ eventDate: today, registrationDeadline: today }, { today })),
      {}
    );
  });

  it("ignores issues that aren't date rules", () => {
    assert.deepEqual(dateFieldErrors(["name is required", 5, null]), {});
    assert.deepEqual(dateFieldErrors(undefined), {});
  });

  it("uses visitor copy, not the validator wording", () => {
    assert.equal(DATE_FIELD_COPY.eventDate, "The event date can't be in the past.");
    assert.equal(DATE_FIELD_COPY.registrationDeadline, "Register by must be on or before the event date.");
  });
});

describe("the End date field", () => {
  it("maps both end-date issues to endDate, with the issue as its message", () => {
    const before = endDateIssues({ eventDate: "2027-04-17", endDate: "2027-04-16" });
    const long = endDateIssues({ eventDate: "2027-04-17", endDate: "2027-05-01" });
    assert.deepEqual(dateFieldErrors(before), { endDate: DATE_ISSUES.endBeforeEvent });
    assert.deepEqual(dateFieldErrors(long), { endDate: DATE_ISSUES.endTooLong });
    assert.equal(DATE_ISSUES.endBeforeEvent, "The end date must be on or after the event date.");
    assert.equal(DATE_ISSUES.endTooLong, "An event can run for at most 14 days.");
  });

  it("is fine blank, on the event day, and 14 days long", () => {
    for (const endDate of ["", "2027-04-17", "2027-04-30"]) {
      assert.deepEqual(dateFieldErrors(endDateIssues({ eventDate: "2027-04-17", endDate })), {}, endDate);
    }
  });

  it("orders the fields as the form does: event date, end date, register by", () => {
    const issues = [DATE_ISSUES.deadlineAfterEvent, DATE_ISSUES.endTooLong, DATE_ISSUES.eventDatePast];
    assert.deepEqual(Object.keys(dateFieldErrors(issues)), ["eventDate", "endDate", "registrationDeadline"]);
  });

  it("is an optional date input with a hint and an error slot, checked on the client and blank-stripped", () => {
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    assert.match(html, /<span>End date <em>\(optional\)<\/em><\/span>\s*<input name="endDate" type="date" aria-describedby="hint-endDate error-endDate" \/>/);
    assert.match(html, /<p class="field-error" id="error-endDate" hidden><\/p>/);
    assert.doesNotMatch(html, /name="endDate"[^>]*required/);
    const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.match(app, /const DATE_FIELDS = \["eventDate", "endDate", "registrationDeadline"\];/);
    assert.match(app, /\.\.\.submissionDateIssues\(data, \{ today: todayISODate\(\) \}\), \.\.\.endDateIssues\(data\)/);
    assert.match(app, /if \(hasNoEndDate\(data\.endDate\)\) delete data\.endDate;/);
  });
});

describe("responseIssues", () => {
  it("reads detail.issues from a 400 body, strings only", () => {
    const payload = {
      error: { code: "invalid_submission", message: "x", detail: { issues: [DATE_ISSUES.eventDatePast, 3] } },
    };
    assert.deepEqual(responseIssues(payload), [DATE_ISSUES.eventDatePast]);
    assert.deepEqual(responseIssues({ error: { code: "duplicate", message: "x" } }), []);
    assert.deepEqual(responseIssues(null), []);
  });
});

describe("the server's date issues land on the form's fields", { skip: !hasSqlite && "node:sqlite is not available" }, () => {
  it("a real 400 from POST /api/submissions maps to both field errors, with the server's own wording", async () => {
    const origin = "https://board.example";
    const res = await handleSubmission(
      new Request(`${origin}/api/submissions`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ride", eventDate: "2027-03-01", registrationDeadline: "2027-03-05", cost: "Free", category: "Road" }),
      }),
      { DB: createD1({ schemaOnly: true }), ALLOWED_ORIGINS: origin, GITHUB_TOKEN: "" },
      { now: new Date("2027-03-10T18:00:00.000Z") }
    );
    assert.equal(res.status, 400);
    const payload = await res.json();
    const fields = dateFieldErrors(responseIssues(payload));
    assert.deepEqual(Object.keys(fields), ["eventDate", "registrationDeadline"], "every server date issue maps to a field");
    assert.equal(fields.eventDate, payload.error.message, "the field shows the same words as the server's message");
    assert.deepEqual(Object.values(fields), payload.error.detail.issues);
  });
});

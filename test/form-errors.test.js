import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DATE_FIELD_COPY, dateFieldErrors, responseIssues } from "../public/form-errors.js";
import { DATE_ISSUES, submissionDateIssues } from "../public/lib/validate-submission.js";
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

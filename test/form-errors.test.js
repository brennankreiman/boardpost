import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DATE_FIELD_COPY, dateFieldErrors, responseIssues } from "../public/form-errors.js";
import { submissionDateIssues } from "../public/lib/validate-submission.js";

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
      error: { code: "invalid_submission", message: "x", detail: { issues: ["eventDate must be today or later", 3] } },
    };
    assert.deepEqual(responseIssues(payload), ["eventDate must be today or later"]);
    assert.deepEqual(responseIssues({ error: { code: "duplicate", message: "x" } }), []);
    assert.deepEqual(responseIssues(null), []);
  });
});

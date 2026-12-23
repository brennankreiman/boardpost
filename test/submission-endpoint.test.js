import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SUBMISSION_URL, submissionErrorMessage } from "../public/submission-endpoint.js";

describe("SUBMISSION_URL (QA-P0-03)", () => {
  it("is the relative, same-origin api/submissions", () => {
    assert.equal(SUBMISSION_URL, "api/submissions");
    assert.ok(!/^[a-z]+:|^\/\//i.test(SUBMISSION_URL), "no host: never a cross-origin Worker");
  });
});

describe("submissionErrorMessage", () => {
  it("reads today's string error", () => {
    assert.equal(submissionErrorMessage({ error: "This event is already on the board." }), "This event is already on the board.");
  });

  it("reads the Phase 1 { code, message } error", () => {
    assert.equal(
      submissionErrorMessage({ error: { code: "duplicate", message: "Already listed." } }),
      "Already listed."
    );
  });

  it("returns an empty string when there is no usable message", () => {
    for (const payload of [undefined, null, {}, { error: "" }, { error: {} }, { error: { message: 5 } }]) {
      assert.equal(submissionErrorMessage(payload), "", JSON.stringify(payload));
    }
  });
});

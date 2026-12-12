import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_SUBMISSION_URL,
  RELATIVE_SUBMISSION_URL,
  submissionErrorMessage,
  submissionUrl,
} from "../public/submission-endpoint.js";

describe("submissionUrl (QA-P0-03)", () => {
  it("is the relative api/submissions on the Worker hosts and locally", () => {
    for (const host of [
      "boardpost-staging.brennankreiman.workers.dev",
      "boardpost-production.brennankreiman.workers.dev",
      "localhost",
      "127.0.0.1",
      "boardpost.example",
    ]) {
      assert.equal(submissionUrl(host), RELATIVE_SUBMISSION_URL, host);
    }
    assert.equal(RELATIVE_SUBMISSION_URL, "api/submissions");
    assert.ok(!RELATIVE_SUBMISSION_URL.startsWith("/"), "stays relative");
  });

  it("keeps the legacy Worker on GitHub Pages until cutover", () => {
    assert.equal(submissionUrl("brennankreiman.github.io"), LEGACY_SUBMISSION_URL);
    assert.equal(submissionUrl("BRENNANKREIMAN.GITHUB.IO"), LEGACY_SUBMISSION_URL);
  });

  it("doesn't treat look-alike hosts as GitHub Pages", () => {
    assert.equal(submissionUrl("github.io.example.com"), RELATIVE_SUBMISSION_URL);
    assert.equal(submissionUrl(""), RELATIVE_SUBMISSION_URL);
    assert.equal(submissionUrl(undefined), RELATIVE_SUBMISSION_URL);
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

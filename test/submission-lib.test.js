// public/lib pieces shipped with P1-API-4 (phase-1-contract.md section 3). QA's near-rule
// fixtures (#32) cover the rule in depth; these pin the contract's own examples.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findNearDuplicates, nearNameKey } from "../public/lib/duplicates.js";
import { submissionIssues, submissionTarget } from "../public/lib/validate-submission.js";

const valid = { name: "Ride", eventDate: "2027-05-01", registrationDeadline: "2027-04-01", cost: "Free", category: "Road" };

describe("submissionIssues: sport and board", () => {
  it("defaults to cycling on the events board", () => {
    assert.deepEqual(submissionIssues(valid), []);
    assert.deepEqual(submissionTarget(valid), { sport: "cycling", board: "events" });
    assert.deepEqual(submissionIssues({ ...valid, sport: "cycling", board: "events" }), []);
  });

  it("refuses an unknown sport without also blaming the category, and refuses other boards", () => {
    assert.deepEqual(submissionIssues({ ...valid, sport: "curling" }), ["sport is not supported"]);
    assert.deepEqual(submissionIssues({ ...valid, sport: 7 }), ["sport is not supported"]);
    assert.deepEqual(submissionIssues({ ...valid, board: "local" }), ["board must be events"]);
    assert.deepEqual(submissionIssues([]), ["Submission must be an object"]);
  });
});

describe("near-match hint", () => {
  it("nearNameKey follows the contract's steps", () => {
    assert.equal(nearNameKey("Cascade Gravel-Grinder 2027"), "cascade gravel grinder");
    assert.equal(nearNameKey("The Cascade Gravel Grinder"), "cascade gravel grinder");
    assert.equal(nearNameKey("12th Annual Tour de la Côte"), "tour cote");
    assert.equal(nearNameKey("Ｒｏａｄ  Race 1999"), "road race");
  });

  const base = { id: "new", eventDate: "2027-05-01" };

  it("N1: equal keys on the same date match; a different date or board never does", () => {
    const others = [
      { id: "a", name: "The Cascade Gravel Grinder", eventDate: "2027-05-01", status: "published" },
      { id: "b", name: "The Cascade Gravel Grinder", eventDate: "2027-05-02" },
      { id: "c", name: "The Cascade Gravel Grinder", eventDate: "2027-05-01", board: "local" },
    ];
    assert.deepEqual(findNearDuplicates({ ...base, name: "Cascade Gravel-Grinder 2027" }, others), [
      { id: "a", match: "near", status: "published" },
    ]);
  });

  it("an exact match is not also reported as near", () => {
    const others = [{ id: "a", name: "cascade  GRAVEL grinder", eventDate: "2027-05-01" }];
    assert.deepEqual(findNearDuplicates({ ...base, name: "Cascade Gravel Grinder" }, others), []);
  });

  it("N2: same host (www. ignored) needs name-token Jaccard >= 0.5", () => {
    const candidate = { ...base, name: "Hills Tour", registrationUrl: "https://www.BikeReg.com/hills" };
    const others = [
      { id: "similar", name: "Tour of the Hills Ride", eventDate: "2027-05-01", registrationUrl: "https://bikereg.com/x" },
      { id: "unrelated", name: "Crit Night", eventDate: "2027-05-01", registrationUrl: "https://bikereg.com/y" },
      { id: "other-host", name: "Tour of the Hills Ride", eventDate: "2027-05-01", registrationUrl: "https://example.com/x" },
    ];
    assert.deepEqual(findNearDuplicates(candidate, others).map((m) => m.id), ["similar"]);
  });
});

describe("submissionIssues: trimming sport and board", () => {
  it("trims them like every other string, and a blank value means the default", () => {
    assert.deepEqual(submissionIssues({ ...valid, sport: " cycling ", board: " events " }), []);
    assert.deepEqual(submissionTarget({ ...valid, sport: " cycling ", board: "  " }), { sport: "cycling", board: "events" });
  });
});

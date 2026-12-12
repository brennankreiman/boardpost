import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DETAIL_STATE_KEY,
  detailTreatment,
  historyActionForClose,
  historyActionForOpen,
  isDetailEntry,
} from "../public/detail-controller.js";

// docs/design/system.md section 6.13

describe("historyActionForOpen", () => {
  it("pushes when no detail is in the URL, so Back closes it", () => {
    assert.equal(historyActionForOpen(null, "evt-1"), "push");
  });

  it("replaces when switching from one open event to another", () => {
    assert.equal(historyActionForOpen("evt-1", "evt-2"), "replace");
  });

  it("does nothing when the URL already names the event", () => {
    assert.equal(historyActionForOpen("evt-1", "evt-1"), "none");
  });
});

describe("historyActionForClose", () => {
  const ours = (id) => ({ [DETAIL_STATE_KEY]: id });

  it("goes back when the current entry is the one this page pushed", () => {
    assert.equal(historyActionForClose("evt-1", ours("evt-1")), "back");
  });

  it("replaces for a deep link (no state), so closing adds no entry", () => {
    assert.equal(historyActionForClose("evt-1", null), "replace");
  });

  it("replaces when the pushed entry names a different event", () => {
    assert.equal(historyActionForClose("evt-1", ours("evt-2")), "replace");
  });

  it("does nothing when the URL has no event", () => {
    assert.equal(historyActionForClose(null, ours("evt-1")), "none");
  });
});

describe("isDetailEntry", () => {
  it("recognizes only entries carrying the detail key", () => {
    assert.equal(isDetailEntry({ [DETAIL_STATE_KEY]: "evt-1" }), true);
    assert.equal(isDetailEntry(null), false);
    assert.equal(isDetailEntry({}), false);
    assert.equal(isDetailEntry("evt-1"), false);
  });
});

describe("detailTreatment", () => {
  const base = { desktop: false, loaded: true, visible: true, viaUrl: false };

  it("shows nothing for an event that isn't loaded", () => {
    assert.equal(detailTreatment({ ...base, loaded: false }), "none");
    assert.equal(detailTreatment({ ...base, loaded: false, desktop: true, viaUrl: true }), "none");
  });

  it("uses the dialog from 768px up, visible or not", () => {
    assert.equal(detailTreatment({ ...base, desktop: true }), "dialog");
    assert.equal(detailTreatment({ ...base, desktop: true, visible: false }), "dialog");
  });

  it("expands the row below 768px when the row is on the board", () => {
    assert.equal(detailTreatment(base), "row");
  });

  it("uses the dialog below 768px for a URL-opened event the filters hide", () => {
    assert.equal(detailTreatment({ ...base, visible: false, viaUrl: true }), "dialog");
  });

  it("closes a row the visitor filtered away instead of popping a dialog", () => {
    assert.equal(detailTreatment({ ...base, visible: false, viaUrl: false }), "none");
  });
});

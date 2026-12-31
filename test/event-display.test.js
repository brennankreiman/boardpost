import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SITE_TITLE,
  documentTitle,
  eventShareUrl,
  groupByMonth,
  monthLabel,
  registrationStatus,
} from "../public/event-display.js";

describe("registrationStatus", () => {
  const today = "2026-12-30";

  it("is closed once the register-by date has passed", () => {
    assert.equal(registrationStatus("2026-12-29", today), "closed");
    assert.equal(registrationStatus("2025-06-01", today), "closed");
  });

  it("stays open on the register-by date itself", () => {
    assert.equal(registrationStatus("2026-12-30", today), "soon");
  });

  it("is soon within 14 days and open after that", () => {
    assert.equal(registrationStatus("2027-01-13", today), "soon");
    assert.equal(registrationStatus("2027-01-14", today), "open");
  });

  it("counts across a DST change and a year end by calendar day", () => {
    assert.equal(registrationStatus("2027-03-15", "2027-03-14"), "soon");
    assert.equal(registrationStatus("2026-12-31", "2027-01-01"), "closed");
  });

  it("treats a missing deadline or today as open", () => {
    assert.equal(registrationStatus("", today), "open");
    assert.equal(registrationStatus("2027-01-01", ""), "open");
  });
});

describe("groupByMonth", () => {
  it("groups consecutive events by event month, in order", () => {
    const events = [
      { id: "a", eventDate: "2027-01-31" },
      { id: "b", eventDate: "2027-02-13" },
      { id: "c", eventDate: "2027-02-28" },
      { id: "d", eventDate: "2028-02-01" },
    ];
    assert.deepEqual(
      groupByMonth(events).map((g) => [g.key, g.label, g.events.map((e) => e.id)]),
      [
        ["2027-01", "January 2027", ["a"]],
        ["2027-02", "February 2027", ["b", "c"]],
        ["2028-02", "February 2028", ["d"]],
      ]
    );
  });

  it("returns no groups for no events", () => {
    assert.deepEqual(groupByMonth([]), []);
    assert.deepEqual(groupByMonth(undefined), []);
  });

  it("labels by the calendar date, not the visitor's time zone", () => {
    assert.equal(monthLabel("2027-03-01"), "March 2027");
    assert.equal(monthLabel("2027-12-31"), "December 2027");
  });
});

describe("sharing and the tab title", () => {
  it("shares this page with only ?event=<id>", () => {
    assert.equal(eventShareUrl("https://boardpost.app", "/", "evt-0fefa948"), "https://boardpost.app/?event=evt-0fefa948");
    assert.equal(eventShareUrl("https://boardpost.app", "/", "a b&c"), "https://boardpost.app/?event=a+b%26c");
  });

  it("names the open event, and falls back to the site title", () => {
    assert.equal(documentTitle("Stupor Bowl"), "Stupor Bowl · boardpost");
    assert.equal(documentTitle(""), SITE_TITLE);
    assert.equal(documentTitle(undefined), SITE_TITLE);
  });
});

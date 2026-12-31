import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SITE_TITLE,
  documentTitle,
  eventShareUrl,
  groupByMonth,
  monthHeadingId,
  monthLabel,
  monthStrip,
  monthSummary,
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

describe("monthStrip", () => {
  const ev = (eventDate) => ({ eventDate, registrationDeadline: eventDate });

  it("covers every month from the first to the last with events, empty months included", () => {
    const cells = monthStrip([ev("2027-01-31"), ev("2027-04-18"), ev("2027-04-25"), ev("2027-06-12")]);
    assert.deepEqual(cells.map((c) => [c.key, c.short, c.year, c.count]), [
      ["2027-01", "Jan", "2027", 1],
      ["2027-02", "Feb", "2027", 0],
      ["2027-03", "Mar", "2027", 0],
      ["2027-04", "Apr", "2027", 2],
      ["2027-05", "May", "2027", 0],
      ["2027-06", "Jun", "2027", 1],
    ]);
    assert.equal(cells[3].label, "April 2027");
  });

  it("crosses a year end, and stops at the cap", () => {
    assert.deepEqual(monthStrip([ev("2027-12-05"), ev("2028-01-10")]).map((c) => c.key), ["2027-12", "2028-01"]);
    assert.equal(monthStrip([ev("2027-01-01"), ev("2029-01-01")]).length, 12);
    assert.equal(monthStrip([ev("2027-01-01"), ev("2029-01-01")], 3).length, 3);
  });

  it("is empty for no events", () => {
    assert.deepEqual(monthStrip([]), []);
  });

  it("gives each month heading a stable id", () => {
    assert.equal(monthHeadingId("2027-04"), "month-2027-04");
  });
});

describe("monthSummary", () => {
  const today = "2026-12-31";

  it("counts the month and names the next register-by date that hasn't passed", () => {
    const events = [
      { registrationDeadline: "2027-04-10" },
      { registrationDeadline: "2027-04-01" },
      { registrationDeadline: "2026-12-29" },
    ];
    assert.equal(monthSummary(events, today), "3 events. Next to close: Apr 1.");
  });

  it("counts today's deadline as still open", () => {
    assert.equal(monthSummary([{ registrationDeadline: today }], today), "1 event. Next to close: Dec 31.");
  });

  it("says so when every deadline has passed", () => {
    assert.equal(monthSummary([{ registrationDeadline: "2026-12-29" }], today), "1 event. Registration has closed.");
  });
});

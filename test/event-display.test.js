import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SITE_TITLE,
  documentTitle,
  eventShareUrl,
  groupByMonth,
  monthHeadingId,
  monthLabel,
  monthStrip,
  monthSummary,
  registerLink,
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

describe("registerLink", () => {
  it("is the Register button while registration is open or closing soon", () => {
    for (const status of ["open", "soon"]) {
      assert.deepEqual(registerLink(status), { label: "Register", className: "btn btn-register" });
    }
  });

  it("becomes a secondary Event page link once registration has closed", () => {
    assert.deepEqual(registerLink("closed"), { label: "Event page", className: "btn btn-ghost btn-event-page" });
  });

  it("is never a disabled button in the row, the inline detail or the dialog", () => {
    const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    assert.doesNotMatch(app, /btn-register"? disabled|disabled>Register/);
    assert.doesNotMatch(html, /detail-register-closed/);
    assert.match(html, /<a class="btn btn-register" id="detail-register" target="_blank" rel="noopener noreferrer"/);
  });

  it("is wired to the event's status in the row, the inline detail and the dialog", () => {
    const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    const body = (name) => {
      const start = app.indexOf(`function ${name}(`);
      assert.ok(start >= 0, `${name} not found`);
      return app.slice(start, app.indexOf("\n}\n", start));
    };
    // Rows and the inline detail both render through registerHtml.
    assert.match(body("registerHtml"), /registerLink\(regStatus\(event\.registrationDeadline\)\)/);
    assert.match(body("registerHtml"), /class="\$\{className\}"[^`]*>\$\{label\}<\/a>/);
    // The dialog is reused, so each open must reset both the label and the class.
    const detail = body("populateDetail");
    assert.match(detail, /const registerAction = registerLink\(status\);/);
    assert.match(detail, /detailRegister\.className = registerAction\.className;/);
    assert.match(detail, /detailRegister\.textContent = registerAction\.label;/);
  });
});

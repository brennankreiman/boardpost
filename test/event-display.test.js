import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATEGORIES } from "../public/lib/categories.js";
import {
  SITE_TITLE,
  categoryKey,
  documentTitle,
  eventShareUrl,
  groupByMonth,
  legendCategories,
  monthHeadingId,
  monthLabel,
  monthStrip,
  monthStripHtml,
  monthSummary,
  monthTimeline,
  registerLink,
  registrationStatus,
  rowEventDate,
  rowShortDate,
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
  const ev = (registrationDeadline, eventDate = "2027-04-25") => ({ eventDate, registrationDeadline });

  it("counts the month and names the next register-by date that hasn't passed", () => {
    const events = [ev("2027-04-10"), ev("2027-04-01"), ev("2026-12-29")];
    assert.equal(monthSummary(events, today), "3 events. Next to close: Apr 1.");
  });

  it("counts today's deadline as still open, and gives the year when it differs from the month's", () => {
    assert.equal(monthSummary([ev(today, "2027-08-28")], today), "1 event. Next to close: Dec 31, 2026.");
    assert.equal(monthSummary([ev(today, "2026-12-31")], today), "1 event. Next to close: Dec 31.");
  });

  it("says so when every deadline has passed", () => {
    assert.equal(monthSummary([ev("2026-12-29")], today), "1 event. Registration has closed.");
  });
});

describe("monthStripHtml", () => {
  const ev = (eventDate) => ({ eventDate, registrationDeadline: eventDate });
  const cells = monthStrip([ev("2027-01-31"), ev("2027-03-22"), ev("2027-03-29")]);
  const buttons = (html) => [...html.matchAll(/<button [^>]*data-month="([^"]+)"[^>]*>/g)];

  it("is hidden with fewer than two months", () => {
    assert.equal(monthStripHtml([]), "");
    assert.equal(monthStripHtml(monthStrip([ev("2027-04-18"), ev("2027-04-25")])), "");
  });

  it("makes months with events buttons and empty months plain text", () => {
    const html = monthStripHtml(cells);
    assert.match(html, /^<nav class="month-strip" aria-label="Jump to a month"><ul>/);
    assert.deepEqual(buttons(html).map((m) => m[1]), ["2027-01", "2027-03"]);
    assert.match(html, /<span class="month-cell is-empty">[^]*?Feb[^]*?none yet/);
    assert.doesNotMatch(html, /data-month="2027-02"/);
    assert.match(html, /aria-label="March 2027, 2 events"/);
    assert.match(html, /aria-label="January 2027, 1 event"/);
  });

  it("marks no month current until one is picked, then only the picked one", () => {
    assert.doesNotMatch(monthStripHtml(cells), /aria-current/);
    const picked = monthStripHtml(cells, "2027-03");
    assert.deepEqual(
      buttons(picked).filter((m) => m[0].includes('aria-current="true"')).map((m) => m[1]),
      ["2027-03"]
    );
    assert.equal(picked.match(/aria-current/g).length, 1);
    const moved = monthStripHtml(cells, "2027-01");
    assert.deepEqual(
      buttons(moved).filter((m) => m[0].includes('aria-current="true"')).map((m) => m[1]),
      ["2027-01"]
    );
  });

  it("never marks an empty month current", () => {
    assert.doesNotMatch(monthStripHtml(cells, "2027-02"), /aria-current/);
  });
});

describe("month strip wiring in app.js", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

  it("renders through monthStripHtml, and a jump redraws it with the picked month", () => {
    assert.match(app, /let selectedMonth = null;/);
    assert.match(app, /return monthStripHtml\(cells, selectedMonth\);/);
    const jump = app.slice(app.indexOf("function jumpToMonth("), app.indexOf("\n}\n", app.indexOf("function jumpToMonth(")));
    assert.match(jump, /selectedMonth = key;/);
    assert.match(jump, /replaceWith\(stripFragment\(stripHtml\(visibleEvents\)\)\)/);
    assert.match(jump, /heading\.focus\(/);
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
    const register = body("registerHtml");
    assert.match(register, /const status = regStatus\(event\.registrationDeadline\);/);
    assert.match(register, /registerLink\(status\)/);
    // Rows use a text link, secondary once closed; the detail uses registerLink's button class.
    assert.match(register, /row \? `row-link\$\{status === "closed" \? " is-secondary" : ""\}` : className/);
    assert.match(register, /class="\$\{cls\}"[^`]*>\$\{label\}<\/a>/);
    // The dialog is reused, so each open must reset both the label and the class.
    const detail = body("populateDetail");
    assert.match(detail, /const registerAction = registerLink\(status\);/);
    assert.match(detail, /detailRegister\.className = registerAction\.className;/);
    assert.match(detail, /detailRegister\.textContent = registerAction\.label;/);
  });
});

describe("schedule rows", () => {
  it("writes the event day with its weekday, and the year only when it differs", () => {
    assert.equal(rowEventDate("2027-04-18"), "Sun, Apr 18");
    assert.equal(rowShortDate("2027-04-01", "2027-04-18"), "Apr 1");
    assert.equal(rowShortDate("2026-12-29", "2027-01-31"), "Dec 29, 2026");
  });

  it("gives each category a CSS-safe colour key, with a fallback", () => {
    assert.equal(categoryKey("Cycle Messenger"), "cycle-messenger");
    assert.equal(categoryKey("MTB"), "mtb");
    assert.equal(categoryKey(""), "other");
    assert.equal(categoryKey(undefined), "other");
    assert.equal(categoryKey('"><script>'), "script");
  });

  it("places the event day, and the register-by tick only when it is in the same month", () => {
    assert.deepEqual(monthTimeline({ eventDate: "2027-04-18", registrationDeadline: "2027-04-01" }), {
      days: 30,
      eventDay: 18,
      deadlineDay: 1,
    });
    assert.deepEqual(monthTimeline({ eventDate: "2027-05-02", registrationDeadline: "2027-04-20" }), {
      days: 31,
      eventDay: 2,
      deadlineDay: null,
    });
    assert.equal(monthTimeline({ eventDate: "2027-02-13", registrationDeadline: "2027-02-13" }).days, 28);
    assert.equal(monthTimeline({ eventDate: "2028-02-10" }).days, 29);
    assert.equal(monthTimeline({ eventDate: "2028-02-10" }).deadlineDay, null);
  });

  it("lists the legend's categories once each, A to Z", () => {
    const events = [{ category: "Road" }, { category: "Gravel" }, { category: "Road" }, { category: "Alleycat" }];
    assert.deepEqual(legendCategories(events), ["Alleycat", "Gravel", "Road"]);
  });

  it("has a colour for every category, each at least 3:1 on the paper and the row hover", () => {
    const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
    const hex = (name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
    const lum = (h) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(h.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const backgrounds = [hex("color-bg"), hex("color-bg-alt")];
    for (const category of CATEGORIES) {
      const colour = hex(`cat-${categoryKey(category)}`);
      assert.ok(colour, `no colour for ${category}`);
      if (categoryKey(category) !== "other") {
        assert.ok(css.includes(`[data-category="${categoryKey(category)}"]`), `no colour rule for ${category}`);
      }
      for (const bg of backgrounds) assert.ok(ratio(colour, bg) >= 3, `${category} ${colour} on ${bg}`);
      // A same-day register-by tick (ink) is drawn over the block, so the block mustn't be ink-dark.
      assert.ok(ratio(colour, hex("color-text")) >= 2, `${category} ${colour} too close to the tick ink`);
    }
  });
});

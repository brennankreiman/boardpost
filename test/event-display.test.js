import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATEGORIES } from "../public/lib/categories.js";
import {
  SITE_TITLE,
  categoryKey,
  documentTitle,
  eventDatesLabel,
  eventDatesText,
  eventShareUrl,
  groupByMonth,
  legendCategories,
  monthHeadingId,
  monthLabel,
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

describe("monthSummary", () => {
  const ev = (registrationDeadline, eventDate = "2027-04-25") => ({ eventDate, registrationDeadline });

  it("is only the month's event count", () => {
    assert.equal(monthSummary([ev("2027-04-10"), ev("2027-04-01"), ev("2026-12-29")]), "3 events.");
    assert.equal(monthSummary([ev("2027-04-10")]), "1 event.");
  });

  it("no longer names a register-by date or says registration has closed", () => {
    const text = monthSummary([ev("2026-12-29")]);
    assert.doesNotMatch(text, /Next to close|Registration has closed/);
    const src = ["app.js", "event-display.js"].map((f) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8")).join("\n");
    assert.doesNotMatch(src, /Next to close|Registration has closed/);
    assert.match(src, /monthSummary\(group\.events\)/);
  });

  it("is smaller than the body text", () => {
    const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
    assert.match(css, /\.month-lede \{[^}]*font-size: var\(--text-xs\);/);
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
      spanDays: 1,
      continues: false,
      deadlineDay: 1,
    });
    assert.deepEqual(monthTimeline({ eventDate: "2027-05-02", registrationDeadline: "2027-04-20" }), {
      days: 31,
      eventDay: 2,
      spanDays: 1,
      continues: false,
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

describe("multi-day events", () => {
  const ev = (eventDate, endDate = null) => ({ eventDate, endDate });

  it('labels a range "Dates" and one day "Event date" (an end the server would refuse counts as one day)', () => {
    assert.equal(eventDatesLabel(ev("2027-04-18")), "Event date");
    assert.equal(eventDatesLabel(ev("2027-04-18", "2027-04-18")), "Event date");
    assert.equal(eventDatesLabel(ev("2027-04-17", "2027-04-18")), "Dates");
    assert.equal(eventDatesLabel(ev("2027-04-18", "2027-04-10")), "Event date");
    assert.equal(eventDatesLabel(ev("2027-04-01", "2027-05-30")), "Event date");
  });

  it("uses the label in the inline detail and the dialog", () => {
    const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    assert.match(app, /<span class="meta-label">\$\{eventDatesLabel\(event\)\}<\/span>/);
    assert.match(app, /detailEventDateLabel\.textContent = eventDatesLabel\(event\)/);
    assert.match(html, /id="detail-event-date-label"/);
  });

  it("writes one day as before, and a range with both weekdays", () => {
    assert.equal(eventDatesText(ev("2027-04-18")), "Sun, Apr 18");
    assert.equal(eventDatesText(ev("2027-04-18"), { year: true }), "Apr 18, 2027");
    assert.equal(eventDatesText(ev("2027-04-17", "2027-04-18")), "Sat–Sun, Apr 17–18");
    assert.equal(eventDatesText(ev("2027-04-17", "2027-04-18"), { year: true }), "Sat–Sun, Apr 17–18, 2027");
    assert.equal(eventDatesText(ev("2027-04-30", "2027-05-02")), "Fri–Sun, Apr 30–May 2");
    assert.equal(eventDatesText(ev("2027-12-30", "2028-01-02")), "Thu–Sun, Dec 30, 2027–Jan 2, 2028");
  });

  it("treats an end date the server would refuse as a one-day event (shared lastEventDay)", () => {
    for (const endDate of ["2027-04-16", "2027-05-30", "2027-4-18", "", undefined]) {
      assert.equal(eventDatesText(ev("2027-04-17", endDate)), "Sat, Apr 17", String(endDate));
    }
    assert.equal(eventDatesText(ev("2027-04-17", "2027-04-30")), "Sat–Fri, Apr 17–30"); // 14 days: the longest allowed
  });

  it("spans the row track to the last day, cut at the month's end", () => {
    assert.equal(monthTimeline(ev("2027-04-17", "2027-04-18")).spanDays, 2);
    assert.equal(monthTimeline(ev("2027-04-29", "2027-05-03")).spanDays, 2);
    assert.equal(monthTimeline(ev("2027-04-29", "2027-05-03")).continues, true);
    assert.equal(monthTimeline(ev("2027-04-29", "2027-04-30")).continues, false);
    assert.equal(monthTimeline(ev("2027-04-17")).spanDays, 1);
    assert.equal(monthTimeline(ev("2027-04-17", "2027-05-30")).spanDays, 1);
  });

  it("shows the range on the row, in the inline detail and in the dialog, and spans the track", () => {
    const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.match(app, /<p class="event-date">\$\{escapeHtml\(eventDatesText\(event\)\)\}<\/p>/);
    assert.match(app, /<div class="meta-value">\$\{escapeHtml\(eventDatesText\(event, \{ year: true \}\)\)\}<\/div>/);
    assert.match(app, /detailEventDate\.textContent = eventDatesText\(event, \{ year: true \}\);/);
    assert.match(app, /data-at="\$\{eventDay\}" data-span="\$\{spanDays\}"/);
    const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
    assert.match(css, /\.timeline-day \{[^}]*width: max\(var\(--span, 1\) \* 100% \/ var\(--days, 31\), 0\.6rem\);/);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_EVENT_DAYS } from "../public/lib/end-date.js";
import {
  MIN_BAR_PX,
  eventSpan,
  overviewCardText,
  overviewInnerHtml,
  overviewLayout,
  overviewMonths,
  overviewWidth,
} from "../public/overview-timeline.js";

const ev = (id, eventDate, extra = {}) => ({ id, name: `Event ${id}`, eventDate, category: "Road", ...extra });

describe("eventSpan", () => {
  it("is one day without an end date", () => {
    assert.deepEqual(eventSpan(ev("a", "2027-04-17")), { start: "2027-04-17", end: "2027-04-17", days: 1 });
  });

  it("runs to the end date, across a month end", () => {
    assert.deepEqual(eventSpan(ev("a", "2027-04-30", { endDate: "2027-05-02" })), { start: "2027-04-30", end: "2027-05-02", days: 3 });
  });

  it("falls back to one day for a bad, earlier, or too-long end date", () => {
    for (const endDate of [null, "", "soon", "2027-04-16", "2027-4-18"]) {
      assert.equal(eventSpan(ev("a", "2027-04-17", { endDate })).days, 1, String(endDate));
    }
    const max = new Date(Date.UTC(2027, 3, 17 + MAX_EVENT_DAYS - 1)).toISOString().slice(0, 10);
    assert.equal(eventSpan(ev("a", "2027-04-17", { endDate: max })).days, MAX_EVENT_DAYS);
    const over = new Date(Date.UTC(2027, 3, 17 + MAX_EVENT_DAYS)).toISOString().slice(0, 10);
    assert.equal(eventSpan(ev("a", "2027-04-17", { endDate: over })).days, 1);
  });
});

describe("overviewMonths", () => {
  it("covers the first to the last month with events, empty months included, counted by event date", () => {
    const months = overviewMonths([ev("a", "2027-01-31"), ev("b", "2027-04-18"), ev("c", "2027-04-25")]);
    assert.deepEqual(months.map((m) => [m.key, m.short, m.count, m.days, m.offset]), [
      ["2027-01", "Jan", 1, 31, 0],
      ["2027-02", "Feb", 0, 28, 31],
      ["2027-03", "Mar", 0, 31, 59],
      ["2027-04", "Apr", 2, 30, 90],
    ]);
    assert.equal(months[3].label, "April 2027");
  });

  it("extends to the month an event ends in, and has no 12-month cap", () => {
    assert.deepEqual(overviewMonths([ev("a", "2027-04-30", { endDate: "2027-05-02" })]).map((m) => [m.key, m.count]), [
      ["2027-04", 1],
      ["2027-05", 0],
    ]);
    assert.equal(overviewMonths([ev("a", "2027-01-01"), ev("b", "2028-12-01")]).length, 24);
  });

  it("is empty for no events", () => {
    assert.deepEqual(overviewMonths([]), []);
  });
});

describe("overviewWidth", () => {
  it("fits the space unless the months would be narrower than the minimum, then scrolls", () => {
    assert.equal(overviewWidth(8, 1178.6, 72), 1178);
    assert.equal(overviewWidth(8, 320, 96), 768);
  });
});

describe("overviewLayout", () => {
  const width = 300; // April 2027: 30 days, 10px a day

  it("puts a one-day bar on its day, at least MIN_BAR_PX wide", () => {
    const { bars, pxPerDay, lanes } = overviewLayout([ev("a", "2027-04-18")], { width });
    assert.equal(pxPerDay, 10);
    assert.equal(lanes, 1);
    assert.deepEqual([bars[0].x, bars[0].w, bars[0].lane], [170, 10, 0]);
    const wide = overviewLayout([ev("a", "2027-01-18"), ev("b", "2027-12-01")], { width });
    assert.equal(wide.bars[0].w, MIN_BAR_PX);
  });

  it("draws a multi-day event from its start to its end", () => {
    const { bars } = overviewLayout([ev("a", "2027-04-17", { endDate: "2027-04-18" })], { width });
    assert.deepEqual([bars[0].x, bars[0].w], [160, 20]);
  });

  it("stacks bars that would touch, and reuses a lane once it's clear", () => {
    const events = [
      ev("a", "2027-04-17"),
      ev("b", "2027-04-18"),
      ev("c", "2027-04-18"),
      ev("d", "2027-04-17", { endDate: "2027-04-19" }),
      ev("e", "2027-04-25"),
    ];
    const { bars, lanes } = overviewLayout(events, { width });
    const lane = Object.fromEntries(bars.map((b) => [b.id, b.lane]));
    assert.equal(lane.a, 0);
    assert.equal(lane.d, 1);
    assert.equal(lane.b, 2);
    assert.equal(lane.c, 3);
    assert.equal(lane.e, 0);
    assert.equal(lanes, 4);
  });

  it("ticks each Monday", () => {
    const { weeks } = overviewLayout([ev("a", "2027-04-18")], { width });
    assert.deepEqual(weeks, [40, 110, 180, 250]); // Apr 5, 12, 19, 26
  });
});

describe("overviewInnerHtml", () => {
  const events = [ev("a", "2027-01-31", { category: "Cycle Messenger" }), ev("b", "2027-03-22"), ev("c", "2027-03-29")];
  const html = overviewInnerHtml(overviewLayout(events, { width: 900 }));

  it("hides the bars from assistive tech and puts nothing focusable among them", () => {
    const bars = html.slice(0, html.indexOf("</div>"));
    assert.match(bars, /^<div class="overview-bars" aria-hidden="true"/);
    assert.doesNotMatch(bars, /<button|<a |tabindex/);
    assert.match(bars, /data-bar-event="a" data-category="cycle-messenger"/);
  });

  it("makes months with events buttons and empty months plain text", () => {
    const buttons = [...html.matchAll(/<button [^>]*data-month="([^"]+)"[^>]*>/g)].map((m) => m[1]);
    assert.deepEqual(buttons, ["2027-01", "2027-03"]);
    assert.match(html, /aria-label="March 2027, 2 events"/);
    assert.match(html, /aria-label="January 2027, 1 event"/);
    assert.match(html, /<span class="overview-month is-empty"><span class="overview-month-name">Feb<\/span><span class="overview-month-count">none yet/);
  });

  it("shows the year on the first month and on Januaries only", () => {
    const years = [...html.matchAll(/overview-month-year">(\d+)/g)].map((m) => m[1]);
    assert.deepEqual(years, ["2027"]);
    const across = overviewInnerHtml(overviewLayout([ev("a", "2027-11-02"), ev("b", "2028-01-09")], { width: 300 }));
    assert.deepEqual([...across.matchAll(/overview-month-year">(\d+)/g)].map((m) => m[1]), ["2027", "2028"]);
  });

  it("uses no style attributes and escapes event ids", () => {
    assert.doesNotMatch(html, /\bstyle\s*=/);
    const odd = overviewInnerHtml(overviewLayout([ev('x"><b>', "2027-01-05")], { width: 300 }));
    assert.match(odd, /data-bar-event="x&quot;&gt;&lt;b&gt;"/);
  });
});

describe("overviewCardText", () => {
  it("gives the name, then the date or range, category and place", () => {
    assert.deepEqual(overviewCardText(ev("a", "2027-04-18", { location: "Monterey, CA" })), {
      name: "Event a",
      detail: "Sun, Apr 18 · Road · Monterey, CA",
    });
    assert.equal(overviewCardText(ev("a", "2027-04-17", { endDate: "2027-04-18" })).detail, "Sat–Sun, Apr 17–18 · Road");
  });
});

describe("overview wiring in app.js", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const body = (name) => {
    const start = app.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} not found`);
    return app.slice(start, app.indexOf("\n}\n", start));
  };

  it("replaces the month strip", () => {
    assert.doesNotMatch(app, /monthStrip|month-strip|month-cell/);
    assert.match(body("renderEvents"), /OVERVIEW_SHELL \+/);
  });

  it("jumps to a month from a label, and to a row from a bar", () => {
    assert.match(app, /closest\("\.overview-month\[data-month\]"\)[^]*?jumpToMonth\(monthLabel\.dataset\.month\)/);
    assert.match(app, /closest\("\[data-bar-event\]"\)[^]*?jumpToEvent\(overviewBar\.dataset\.barEvent\)/);
  });

  it("highlights the row, focuses its name, and respects reduced motion", () => {
    const jump = body("jumpToEvent");
    assert.match(jump, /prefers-reduced-motion: reduce/);
    assert.match(jump, /behavior: smooth \? "smooth" : "auto"/);
    assert.match(jump, /nameButton\(id\)\?\.focus\(\{ preventScroll: true \}\)/);
    assert.match(jump, /classList\.add\("is-target"\)/);
  });

  it("shows the hover card for a mouse only", () => {
    assert.match(app, /if \(bar && event\.pointerType === "mouse"\) showOverviewCard\(bar\);/);
    assert.match(app, /<div class="overview-card" aria-hidden="true" hidden><\/div>/);
  });

  it("scrolls a focused month label into view, clear of the fade, and drops the fade at the end", () => {
    assert.match(app, /addEventListener\("focusin"[^]*?closest\("\.overview-month"\)[^]*?scrollIntoView\(\{ inline: "nearest", block: "nearest" \}\)/);
    const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
    assert.match(css, /\.overview-scroll \{[^}]*scroll-padding-inline: 0 2rem;/);
    assert.match(css, /\.overview\.is-scrollable:not\(\.is-at-end\)::after/);
    assert.match(body("updateOverviewFade"), /classList\.toggle\("is-at-end"/);
  });

  it("clears the row highlight after two seconds", () => {
    assert.match(body("jumpToEvent"), /targetTimer = setTimeout\(\(\) => row\.classList\.remove\("is-target"\), 2000\);/);
  });

  it("draws Track outlined in the bar, the row track and the legend", () => {
    const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
    assert.match(
      css,
      /\.overview-bar\[data-category="track"\],\s*\.timeline-day\[data-category="track"\],\s*\.legend-swatch\[data-category="track"\] \{\s*background: var\(--color-bg\);\s*box-shadow: inset 0 0 0 2\.5px var\(--cat\);/
    );
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { escapeText, eventIcs, foldLine, icsFileName, monthIcs, monthIcsFileName } from "../public/calendar.js";

const event = {
  id: "evt-18b91e01",
  name: "Stupor Bowl",
  eventDate: "2027-02-13",
  registrationDeadline: "2027-02-13",
  cost: "$25",
  category: "Alleycat",
  location: "Minneapolis, MN",
  registrationUrl: "https://example.com/register",
};
const url = "https://boardpost.app/?event=evt-18b91e01";
const now = new Date("2026-12-30T22:15:00.123Z");

function unfold(ics) {
  return ics.replace(/\r\n /g, "");
}

describe("eventIcs", () => {
  it("is an all-day VEVENT with an exclusive end date, CRLF line endings", () => {
    const ics = eventIcs(event, { url, now });
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
    assert.ok(ics.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n"));
    assert.ok(!/[^\r]\n/.test(ics), "every newline is CRLF");
    const lines = unfold(ics).split("\r\n");
    assert.ok(lines.includes("DTSTART;VALUE=DATE:20270213"));
    assert.ok(lines.includes("DTEND;VALUE=DATE:20270214"));
    assert.ok(lines.includes("DTSTAMP:20261230T221500Z"));
    assert.ok(lines.includes("UID:evt-18b91e01@boardpost.app"));
    assert.ok(lines.includes("SUMMARY:Stupor Bowl"));
    assert.ok(lines.includes("LOCATION:Minneapolis\\, MN"));
    assert.ok(lines.includes(`URL:${url}`));
  });

  it("ends on the next day across a month and a year", () => {
    const ics = unfold(eventIcs({ ...event, eventDate: "2027-12-31" }, { url, now }));
    assert.match(ics, /DTEND;VALUE=DATE:20280101/);
  });

  it("puts the description, deadline, cost and links in DESCRIPTION", () => {
    const ics = unfold(eventIcs({ ...event, description: "Bring lights; it's dark." }, { url, now }));
    const line = ics.split("\r\n").find((l) => l.startsWith("DESCRIPTION:"));
    assert.equal(
      line,
      "DESCRIPTION:Bring lights\\; it's dark.\\n\\nRegister by Feb 13\\, 2027.\\n\\nCost: $25\\n\\n" +
        "Register: https://example.com/register\\n\\nOn boardpost: " + url
    );
  });

  it("leaves LOCATION out when the event has none", () => {
    const { location, ...noLocation } = event;
    assert.doesNotMatch(eventIcs(noLocation, { url, now }), /LOCATION:/);
  });

  it("keeps every line within 75 octets", () => {
    const long = { ...event, name: "Ünïcödé ".repeat(20), description: "x".repeat(600) };
    for (const line of eventIcs(long, { url, now }).split("\r\n")) {
      assert.ok(new TextEncoder().encode(line).length <= 75, line);
    }
  });
});

describe("escapeText and foldLine", () => {
  it("escapes backslash, semicolon, comma and newlines", () => {
    assert.equal(escapeText("a\\b;c,d\ne\r\nf"), "a\\\\b\\;c\\,d\\ne\\nf");
  });

  it("folds at 75 octets without splitting a character", () => {
    const folded = foldLine("SUMMARY:" + "é".repeat(60));
    const parts = folded.split("\r\n");
    assert.ok(parts.length > 1);
    for (const part of parts) assert.ok(new TextEncoder().encode(part).length <= 75);
    assert.equal(folded.replace(/\r\n /g, ""), "SUMMARY:" + "é".repeat(60));
  });
});

describe("icsFileName", () => {
  it("is a lowercase slug plus the date", () => {
    assert.equal(icsFileName(event), "stupor-bowl-2027-02-13.ics");
    assert.equal(
      icsFileName({ name: "AIDS/LifeCycle Training Ride — Golden Gate", eventDate: "2027-03-22" }),
      "aids-lifecycle-training-ride-golden-gate-2027-03-22.ics"
    );
    assert.equal(icsFileName({ name: "Café Crème", eventDate: "2027-01-01" }), "cafe-creme-2027-01-01.ics");
    assert.equal(icsFileName({ name: "!!!", eventDate: "2027-01-01" }), "event-2027-01-01.ics");
  });
});

describe("monthIcs", () => {
  const second = {
    id: "evt-001",
    name: "Sea Otter Classic, Gran Fondo",
    eventDate: "2027-02-28",
    registrationDeadline: "2027-02-01",
    cost: "$95",
    registrationUrl: "https://example.com/otter",
  };
  const urlFor = (e) => `https://boardpost.app/?event=${e.id}`;

  it("is one VCALENDAR with one all-day VEVENT per event, each with its own UID and link", () => {
    const ics = monthIcs([event, second], { urlFor, now });
    const lines = unfold(ics).split("\r\n");
    assert.equal(lines.filter((l) => l === "BEGIN:VCALENDAR").length, 1);
    assert.equal(lines.filter((l) => l === "END:VCALENDAR").length, 1);
    assert.equal(lines.filter((l) => l === "BEGIN:VEVENT").length, 2);
    assert.deepEqual(lines.filter((l) => l.startsWith("UID:")), ["UID:evt-18b91e01@boardpost.app", "UID:evt-001@boardpost.app"]);
    assert.deepEqual(lines.filter((l) => l.startsWith("URL:")), [`URL:${url}`, "URL:https://boardpost.app/?event=evt-001"]);
    assert.ok(lines.includes("DTSTART;VALUE=DATE:20270228"));
    assert.ok(lines.includes("DTEND;VALUE=DATE:20270301"));
    assert.ok(lines.includes("SUMMARY:Sea Otter Classic\\, Gran Fondo"));
    assert.ok(!/[^\r]\n/.test(ics), "every newline is CRLF");
    for (const line of ics.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75);
  });

  it("writes each event exactly as the single-event file does", () => {
    const single = (e) => eventIcs(e, { url: urlFor(e), now });
    const vevent = (ics) => ics.slice(ics.indexOf("BEGIN:VEVENT"), ics.indexOf("END:VCALENDAR"));
    assert.equal(vevent(monthIcs([event, second], { urlFor, now })), vevent(single(event)) + vevent(single(second)));
  });

  it("names the file after the month", () => {
    assert.equal(monthIcsFileName("2027-04"), "boardpost-2027-04.ics");
    assert.equal(monthIcsFileName("../x"), "boardpost-events.ics");
  });

  it("downloads the month's events as the board shows them (filters applied)", () => {
    const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.match(app, /visibleEvents\.filter\(\(event\) => event\.eventDate\.slice\(0, 7\) === key\)/);
    assert.match(app, /monthIcs\(events, \{ urlFor: \(event\) => boardEventUrl\(event\.id\), now: new Date\(\) \}\)/);
    assert.match(app, /data-calendar-month="\$\{escapeHtml\(group\.key\)\}">Add \$\{escapeHtml\(month\)\} to my calendar</);
  });
});

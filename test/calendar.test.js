import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { escapeText, eventIcs, foldLine, icsFileName } from "../public/calendar.js";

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

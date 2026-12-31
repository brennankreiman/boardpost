/**
 * "Add to calendar" (B4): an all-day iCalendar (RFC 5545) file for one event, built in the
 * browser. Pure: no DOM or clock, so it is unit-tested with node:test. app.js downloads it.
 */

const CRLF = "\r\n";
const PRODID = "-//boardpost//events board//EN";

/** YYYY-MM-DD to the iCalendar DATE form YYYYMMDD. */
function icsDate(iso) {
  return String(iso).replaceAll("-", "");
}

/** The day after `iso`: DTEND of an all-day event is exclusive. */
function nextDay(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** UTC timestamp in the iCalendar form 20261230T221500Z. */
function icsStamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** TEXT escaping (RFC 5545 3.3.11): backslash, semicolon, comma, and newlines. */
export function escapeText(value) {
  return String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Fold a content line at 75 octets (UTF-8), never inside a character (RFC 5545 3.1). */
export function foldLine(line) {
  const encoder = new TextEncoder();
  const parts = [];
  let current = "";
  let bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    const limit = parts.length === 0 ? 75 : 74; // continuation lines start with a space
    if (bytes + size > limit) {
      parts.push(current);
      current = "";
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

function formatDeadline(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d))
  );
}

/** The VEVENT lines for one event. */
function veventLines(event, url, now) {
  const notes = [];
  if (event.description) notes.push(event.description);
  if (event.registrationDeadline) notes.push(`Register by ${formatDeadline(event.registrationDeadline)}.`);
  if (event.cost) notes.push(`Cost: ${event.cost}`);
  if (event.registrationUrl) notes.push(`Register: ${event.registrationUrl}`);
  if (event.moreInfoUrl) notes.push(`More info: ${event.moreInfoUrl}`);
  notes.push(`On boardpost: ${url}`);

  const lines = [
    "BEGIN:VEVENT",
    `UID:${escapeText(event.id)}@boardpost.app`,
    `DTSTAMP:${icsStamp(now)}`,
    `DTSTART;VALUE=DATE:${icsDate(event.eventDate)}`,
    `DTEND;VALUE=DATE:${icsDate(nextDay(event.eventDate))}`,
    `SUMMARY:${escapeText(event.name)}`,
  ];
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  lines.push(`DESCRIPTION:${escapeText(notes.join("\n\n"))}`, `URL:${url}`, "TRANSP:TRANSPARENT", "END:VEVENT");
  return lines;
}

/** A VCALENDAR holding one VEVENT per event, folded, with CRLF line endings. */
function calendarIcs(events, urlFor, now) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...events.flatMap((event) => veventLines(event, urlFor(event), now)),
    "END:VCALENDAR",
  ];
  return lines.map(foldLine).join(CRLF) + CRLF;
}

/**
 * The .ics text for an event.
 * @param {object} event Board event (id, name, eventDate, registrationDeadline, cost, ...).
 * @param {{ url: string, now: Date }} options `url` is the event's board link.
 */
export function eventIcs(event, { url, now }) {
  return calendarIcs([event], () => url, now);
}

/**
 * "Add this month to my calendar" (schedule look, step d): one .ics file with every event in a
 * month, each the same all-day VEVENT as eventIcs, with its own UID so re-importing updates it.
 * @param {object[]} events The month's events, in board order.
 * @param {{ urlFor: (event: object) => string, now: Date }} options `urlFor` gives each board link.
 */
export function monthIcs(events, { urlFor, now }) {
  return calendarIcs(events, urlFor, now);
}

/** The download name for a month's file: "boardpost-2027-04.ics". */
export function monthIcsFileName(monthKey) {
  return /^\d{4}-\d{2}$/.test(monthKey) ? `boardpost-${monthKey}.ics` : "boardpost-events.ics";
}

/** A safe download name: "stupor-bowl-2027-02-13.ics". */
export function icsFileName(event) {
  const slug = String(event.name)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${slug || "event"}-${event.eventDate}.ics`;
}

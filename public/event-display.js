/**
 * Display rules for one event and for the list (registration state, month groups, sharing).
 *
 * UI state only, so it lives outside public/lib. Pure: no DOM, clock, or browser APIs, so
 * every rule here is unit-tested with node:test. app.js passes in today's local date.
 */

import { lastEventDay } from "./lib/end-date.js";

export const CLOSES_SOON_DAYS = 14;
export const SITE_TITLE = "boardpost: upcoming events, posted in one place";

const DAY_MS = 86400000;

function utcDay(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/**
 * "closed" once the register-by date has passed (the deadline day itself is still open),
 * "soon" within CLOSES_SOON_DAYS, otherwise "open". `today` is the visitor's local YYYY-MM-DD.
 */
export function registrationStatus(deadline, today, soonDays = CLOSES_SOON_DAYS) {
  if (!deadline || !today) return "open";
  const days = Math.round((utcDay(deadline) - utcDay(today)) / DAY_MS);
  if (days < 0) return "closed";
  if (days <= soonDays) return "soon";
  return "open";
}

/**
 * The outbound link for an event's signup URL. Once registration has closed it stays a real link,
 * but says "Event page" in a secondary style, so it doesn't promise signup.
 * @param {"open"|"soon"|"closed"} status from registrationStatus
 */
export function registerLink(status) {
  return status === "closed"
    ? { label: "Event page", className: "btn btn-ghost btn-event-page" }
    : { label: "Register", className: "btn btn-register" };
}

const monthFmt = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** "February 2027" for an ISO date. */
export function monthLabel(iso) {
  return monthFmt.format(new Date(utcDay(iso)));
}

/**
 * Consecutive events in the same month, in the order given (the list is already sorted).
 * @returns {{ key: string, label: string, events: object[] }[]}
 */
export function groupByMonth(events) {
  const groups = [];
  for (const event of Array.isArray(events) ? events : []) {
    const key = String(event.eventDate).slice(0, 7);
    const last = groups.at(-1);
    if (last && last.key === key) last.events.push(event);
    else groups.push({ key, label: monthLabel(event.eventDate), events: [event] });
  }
  return groups;
}

const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * The line under a month heading: "2 events. Next to close: Apr 1." The next deadline is the
 * earliest register-by date that hasn't passed (today, local, still counts). It gets its year
 * when that differs from the month's ("Next to close: Dec 31, 2026." under August 2027).
 */
export function monthSummary(events, today) {
  const count = `${events.length} ${events.length === 1 ? "event" : "events"}.`;
  const open = events
    .map((event) => event.registrationDeadline)
    .filter((deadline) => deadline && deadline >= today)
    .sort();
  if (open.length) return `${count} Next to close: ${rowShortDate(open[0], events[0].eventDate)}.`;
  return `${count} Registration has closed.`;
}

/** The id of a month's heading, for the strip's jump links. */
export function monthHeadingId(key) {
  return `month-${key}`;
}

const weekdayFmt = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const dayYearFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** "Sun, Apr 18": the event day on a row (the month heading above it carries the year). */
export function rowEventDate(iso) {
  return weekdayFmt.format(new Date(utcDay(iso)));
}

const weekdayOnlyFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const monthDayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * An event's dates as one phrase. One day: "Sun, Apr 18" on a row, "Apr 18, 2027" in the detail
 * (as before). Several days (a valid endDate, via lastEventDay): "Sat–Sun, Apr 17–18",
 * "Fri–Sun, Apr 30–May 2", and with the year in the detail ("Sat–Sun, Apr 17–18, 2027"). A range
 * across a year end always names both years.
 * @param {{ eventDate: string, endDate?: string|null }} event
 * @param {{ year?: boolean }} options `year: true` for the detail, false for rows and the timeline card.
 */
/** The label over an event's dates: "Dates" when it runs over several days, else "Event date". */
export function eventDatesLabel(event) {
  return lastEventDay(event) === event.eventDate ? "Event date" : "Dates";
}

export function eventDatesText(event, { year = false } = {}) {
  const start = event.eventDate;
  const end = lastEventDay(event);
  const startDate = new Date(utcDay(start));
  if (end === start) return year ? dayYearFmt.format(startDate) : weekdayFmt.format(startDate);
  const endDate = new Date(utcDay(end));
  const weekdays = `${weekdayOnlyFmt.format(startDate)}–${weekdayOnlyFmt.format(endDate)}`;
  if (start.slice(0, 4) !== end.slice(0, 4)) {
    return `${weekdays}, ${dayYearFmt.format(startDate)}–${dayYearFmt.format(endDate)}`;
  }
  const days =
    start.slice(0, 7) === end.slice(0, 7)
      ? `${monthDayFmt.format(startDate)}–${Number(end.slice(8, 10))}`
      : `${monthDayFmt.format(startDate)}–${monthDayFmt.format(endDate)}`;
  return `${weekdays}, ${days}${year ? `, ${start.slice(0, 4)}` : ""}`;
}

/** "Apr 1", or "Dec 29, 2026" when the date falls in a different year from `refIso`. */
export function rowShortDate(iso, refIso) {
  const date = new Date(utcDay(iso));
  return String(iso).slice(0, 4) === String(refIso).slice(0, 4) ? dayFmt.format(date) : dayYearFmt.format(date);
}

/** A CSS-safe key for a category ("Cycle Messenger" -> "cycle-messenger"), for its colour. */
export function categoryKey(category) {
  return (
    String(category ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "other"
  );
}

/**
 * Where an event sits on its month's timeline (rows are grouped by event month): the days in
 * that month, the event day, how many days it spans in this month (1 for a one-day event),
 * whether it runs on into the next month, and the register-by day if it falls in the same month
 * (else null).
 */
export function monthTimeline(event) {
  const [y, m, d] = event.eventDate.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const deadline = event.registrationDeadline;
  const deadlineDay = deadline && deadline.slice(0, 7) === event.eventDate.slice(0, 7) ? Number(deadline.slice(8, 10)) : null;
  // A multi-day event spans to its last day, cut at the end of the row's month.
  const last = lastEventDay(event);
  const lastDay = last.slice(0, 7) === event.eventDate.slice(0, 7) ? Number(last.slice(8, 10)) : days;
  return { days, eventDay: d, spanDays: lastDay - d + 1, continues: last > `${event.eventDate.slice(0, 7)}-${days}`, deadlineDay };
}

/** The categories in a list, A to Z, for the timeline legend. */
export function legendCategories(events) {
  return [...new Set(events.map((event) => event.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/** The link to share for an event: this page with only `?event=<id>`. */
export function eventShareUrl(origin, pathname, id) {
  return `${origin}${pathname}?${new URLSearchParams({ event: id })}`;
}

/** Tab title while an event's detail is open, and the site title otherwise. */
export function documentTitle(eventName) {
  return eventName ? `${eventName} · boardpost` : SITE_TITLE;
}

/**
 * Display rules for one event and for the list (registration state, month groups, sharing).
 *
 * UI state only, so it lives outside public/lib. Pure: no DOM, clock, or browser APIs, so
 * every rule here is unit-tested with node:test. app.js passes in today's local date.
 */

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

const monthShortFmt = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export const MONTH_STRIP_MAX = 12;

/**
 * Cells for the month strip: every month from the first to the last month that has events,
 * including empty months in between, capped at MONTH_STRIP_MAX.
 * @returns {{ key: string, short: string, year: string, label: string, count: number }[]}
 */
export function monthStrip(events, max = MONTH_STRIP_MAX) {
  const groups = groupByMonth(events);
  if (!groups.length) return [];
  const counts = new Map(groups.map((g) => [g.key, g.events.length]));
  const [y0, m0] = groups[0].key.split("-").map(Number);
  const last = groups.at(-1).key;
  const cells = [];
  for (let i = 0; cells.length < max; i++) {
    const date = new Date(Date.UTC(y0, m0 - 1 + i, 1));
    const key = date.toISOString().slice(0, 7);
    if (key > last) break;
    cells.push({
      key,
      short: monthShortFmt.format(date),
      year: String(date.getUTCFullYear()),
      label: monthFmt.format(date),
      count: counts.get(key) ?? 0,
    });
  }
  return cells;
}

/**
 * The month strip's markup. Hidden (empty string) with fewer than two months. Months with events
 * are buttons that jump to their heading; empty months are plain text. Only the `selected` month
 * carries aria-current, and none does until the visitor picks one.
 */
export function monthStripHtml(cells, selected = null) {
  if (cells.length < 2) return "";
  const items = cells
    .map((cell) => {
      const count = cell.count ? `${cell.count} ${cell.count === 1 ? "event" : "events"}` : "none yet";
      const inner = `<span class="month-cell-year">${cell.year}</span><span class="month-cell-name">${cell.short}</span><span class="month-cell-count">${count}</span>`;
      if (!cell.count) return `<li><span class="month-cell is-empty">${inner}</span></li>`;
      const current = cell.key === selected ? ` aria-current="true"` : "";
      return `<li><button type="button" class="month-cell" data-month="${cell.key}" aria-label="${cell.label}, ${count}"${current}>${inner}</button></li>`;
    })
    .join("");
  return `<nav class="month-strip" aria-label="Jump to a month"><ul>${items}</ul></nav>`;
}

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
 * that month, the event day, and the register-by day if it falls in the same month (else null).
 */
export function monthTimeline(event) {
  const [y, m, d] = event.eventDate.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const deadline = event.registrationDeadline;
  const deadlineDay = deadline && deadline.slice(0, 7) === event.eventDate.slice(0, 7) ? Number(deadline.slice(8, 10)) : null;
  return { days, eventDay: d, deadlineDay };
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

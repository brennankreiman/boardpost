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

/** The link to share for an event: this page with only `?event=<id>`. */
export function eventShareUrl(origin, pathname, id) {
  return `${origin}${pathname}?${new URLSearchParams({ event: id })}`;
}

/** Tab title while an event's detail is open, and the site title otherwise. */
export function documentTitle(eventName) {
  return eventName ? `${eventName} · boardpost` : SITE_TITLE;
}

/**
 * The header overview timeline (replaces the month strip): one line from the first to the last
 * month with events, a bar per event in its category colour, stacked where bars would touch,
 * and month labels that jump to each month.
 *
 * Pure: no DOM or clock, so the layout and markup are unit-tested with node:test. app.js measures
 * the space, calls overviewLayout, inserts overviewInnerHtml, and sets the positions through the
 * CSSOM (data-x, data-w, data-lane), so no style attributes are needed under the CSP.
 */

import { categoryKey } from "./event-display.js";

/** The longest event a bar spans (matches the API's end_date rule). */
export const MAX_SPAN_DAYS = 14;
/** Narrowest bar, so a one-day event is still visible and tappable-ish on a long range. */
export const MIN_BAR_PX = 9;
/** Bars closer than this stack into the next lane. */
export const BAR_GAP_PX = 2;
/** Narrowest month: below this the line scrolls sideways instead of squeezing the labels. */
export const MIN_MONTH_PX = { wide: 72, narrow: 96 };

const DAY_MS = 86400000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const shortFmt = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const longFmt = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const dayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

function utcDay(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function escapeAttr(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * An event's dates on the line. `endDate` is optional; a missing, malformed, earlier, or
 * longer-than-MAX_SPAN_DAYS end date falls back to a one-day event.
 * @returns {{ start: string, end: string, days: number }}
 */
export function eventSpan(event) {
  const start = event.eventDate;
  const end = event.endDate;
  if (typeof end === "string" && ISO_DATE.test(end) && end >= start) {
    const days = Math.round((utcDay(end) - utcDay(start)) / DAY_MS) + 1;
    if (days <= MAX_SPAN_DAYS) return { start, end, days };
  }
  return { start, end: start, days: 1 };
}

/**
 * Every month from the first event's month to the month the last event ends in, empty months
 * included. `offset` is the month's first day, in days from the start of the line.
 * @returns {{ key: string, short: string, year: string, label: string, days: number, offset: number, count: number }[]}
 */
export function overviewMonths(events) {
  if (!events.length) return [];
  const spans = events.map(eventSpan);
  const first = spans.reduce((min, s) => (s.start < min ? s.start : min), spans[0].start).slice(0, 7);
  const last = spans.reduce((max, s) => (s.end > max ? s.end : max), spans[0].end).slice(0, 7);
  const counts = new Map();
  for (const event of events) {
    const key = event.eventDate.slice(0, 7);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [y0, m0] = first.split("-").map(Number);
  const months = [];
  let offset = 0;
  for (let i = 0; ; i++) {
    const date = new Date(Date.UTC(y0, m0 - 1 + i, 1));
    const key = date.toISOString().slice(0, 7);
    if (key > last) break;
    const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    months.push({
      key,
      short: shortFmt.format(date),
      year: String(date.getUTCFullYear()),
      label: longFmt.format(date),
      days,
      offset,
      count: counts.get(key) ?? 0,
    });
    offset += days;
  }
  return months;
}

/** The line's width: the available space, or wider (so it scrolls) when months would be too narrow. */
export function overviewWidth(monthCount, available, minMonthPx) {
  return Math.max(Math.floor(available), monthCount * minMonthPx);
}

/**
 * Positions for everything on the line, in px. A bar takes the lowest lane where it doesn't touch
 * the bar before it, so clashes and busy weekends read as taller columns.
 * @param {object[]} events In board order (sorted by date).
 * @param {{ width: number, minBarPx?: number, gapPx?: number }} options
 */
export function overviewLayout(events, { width, minBarPx = MIN_BAR_PX, gapPx = BAR_GAP_PX }) {
  const months = overviewMonths(events);
  if (!months.length) return { months, bars: [], lanes: 0, totalDays: 0, pxPerDay: 0, weeks: [], width };
  const totalDays = months.at(-1).offset + months.at(-1).days;
  const pxPerDay = width / totalDays;
  const origin = utcDay(`${months[0].key}-01`);
  const dayIndex = (iso) => Math.round((utcDay(iso) - origin) / DAY_MS);

  const laneEnds = [];
  const bars = events
    .map((event) => ({ event, span: eventSpan(event) }))
    .sort((a, b) => a.span.start.localeCompare(b.span.start))
    .map(({ event, span }) => {
      const x = dayIndex(span.start) * pxPerDay;
      const w = Math.max(span.days * pxPerDay, minBarPx);
      let lane = laneEnds.findIndex((end) => end + gapPx <= x);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(0);
      }
      laneEnds[lane] = x + w;
      return { id: event.id, category: event.category, x, w, lane, span };
    });

  // Monday ticks, so weekends can be found on the line.
  const weeks = [];
  for (let day = 0; day < totalDays; day++) {
    if (new Date(origin + day * DAY_MS).getUTCDay() === 1) weeks.push(day * pxPerDay);
  }

  return { months, bars, lanes: laneEnds.length, totalDays, pxPerDay, weeks, width };
}

const round = (n) => Math.round(n * 10) / 10;

/**
 * The line's markup. Bars, rules and ticks are aria-hidden and not focusable (pointer and touch
 * only; each row carries the same facts). Month labels with events are buttons that jump to the
 * month; empty months are plain text.
 */
export function overviewInnerHtml(layout) {
  const marks = [
    ...layout.months.map((m) => `<span class="overview-rule" data-x="${round(m.offset * layout.pxPerDay)}"></span>`),
    ...layout.weeks.map((x) => `<span class="overview-week" data-x="${round(x)}"></span>`),
    ...layout.bars.map(
      (bar) =>
        `<span class="overview-bar" data-bar-event="${escapeAttr(bar.id)}" data-category="${categoryKey(bar.category)}" data-x="${round(bar.x)}" data-w="${round(bar.w)}" data-lane="${bar.lane}"></span>`
    ),
  ].join("");
  const labels = layout.months
    .map((m, i) => {
      const count = m.count ? `${m.count} ${m.count === 1 ? "event" : "events"}` : "none yet";
      // The year shows on the first month and on each January; every label's accessible name has it.
      const year = i === 0 || m.key.endsWith("-01") ? ` <span class="overview-month-year">${m.year}</span>` : "";
      const inner = `<span class="overview-month-name">${m.short}</span>${year}<span class="overview-month-count">${count}</span>`;
      const pos = `data-x="${round(m.offset * layout.pxPerDay)}" data-w="${round(m.days * layout.pxPerDay)}"`;
      if (!m.count) return `<li ${pos}><span class="overview-month is-empty">${inner}</span></li>`;
      return `<li ${pos}><button type="button" class="overview-month" data-month="${m.key}" aria-label="${m.label}, ${count}">${inner}</button></li>`;
    })
    .join("");
  return `<div class="overview-bars" aria-hidden="true" data-lanes="${Math.max(layout.lanes, 2)}">${marks}</div><ul class="overview-months">${labels}</ul>`;
}

/** The hover card's text for a bar: name, date or date range, category and place. */
export function overviewCardText(event) {
  const span = eventSpan(event);
  const when =
    span.days === 1 ? dayFmt.format(new Date(utcDay(span.start))) : `${dayFmt.format(new Date(utcDay(span.start)))} – ${dayFmt.format(new Date(utcDay(span.end)))}`;
  return { name: event.name, detail: [when, event.category, event.location].filter(Boolean).join(" · ") };
}

/**
 * Board data decisions for GET /api/events (docs/design/phase-1/board-states.md).
 *
 * UI state only, so it lives outside public/lib. Pure: no DOM, fetch, or timers, so every rule
 * here is unit-tested with node:test. app.js does the fetching and rendering.
 */

export const EVENTS_URL = "api/events";
export const SKELETON_DELAY_MS = 300;
export const REQUEST_TIMEOUT_MS = 10000;
export const DATE_DEBOUNCE_MS = 180;
export const SEARCH_DEBOUNCE_MS = 180;

/** Copy for each state, board-states.md section 4 (events board). */
export const COPY = Object.freeze({
  loading: "Loading events…",
  refreshing: "Updating…",
  emptyFilteredCount: "No events match these filters.",
  emptyFilteredText: "Nothing matches your search and dates.",
  emptyBoardCount: "No upcoming events yet.",
  emptyBoardText: "Know an event? Post it here.",
  errorCount: "Could not load events.",
  errorText: "We couldn't reach the board. Check your connection and try again.",
  offlineCount: "You're offline.",
  offlineText: "The board will load when you're back online.",
  timeoutText: "The board is taking too long to load. Try again in a moment.",
  refreshErrorText: "Couldn't update for these dates.",
  rangeError: "End date must be on or after the start date.",
  deepLinkMissing: "That event isn't on the board. It may have been removed.",
  deepLinkError: "Couldn't load that event. Try the link again in a moment.",
  truncated: "Showing the first 1,000 events. Narrow the dates to see the rest.",
});

/**
 * Query string for GET /api/events, or null when From is after To (no request goes out).
 *
 * The board always sends its own `from` for the default view: the API's default is today in
 * UTC, and the visitor's local today differs from it around midnight. Only `to` set means no
 * lower bound (past events included), matching filterEvents.
 */
export function eventsQuery({ from = "", to = "", today }) {
  if (from && to && from > to) return null;
  const params = new URLSearchParams({ board: "events" });
  if (from) params.set("from", from);
  else if (!to) params.set("from", today);
  if (to) params.set("to", to);
  return `?${params}`;
}

/** The date range a query covers, as filterEvents takes it. */
export function queryRange({ from = "", to = "", today }) {
  if (from || to) return { from, to };
  return { from: today, to: "" };
}

export class BoardLoadError extends Error {
  /** @param {"http" | "bad_request" | "bad_body"} reason */
  constructor(reason, message, status = 0) {
    super(message);
    this.name = "BoardLoadError";
    this.reason = reason;
    this.status = status;
  }
}

/**
 * Turn a response into `{ events, truncated }`, or throw BoardLoadError.
 * A 400 means the board built a bad request; the server message is logged, never shown.
 */
export function readEventsResponse(status, body) {
  if (status === 400) {
    const message = body?.error?.message ?? "Bad request";
    throw new BoardLoadError("bad_request", `GET ${EVENTS_URL}: ${message}`, status);
  }
  if (status < 200 || status >= 300) {
    throw new BoardLoadError("http", `GET ${EVENTS_URL}: HTTP ${status}`, status);
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.events)) {
    throw new BoardLoadError("bad_body", `GET ${EVENTS_URL}: unexpected body`, status);
  }
  return { events: body.events, truncated: body.truncated === true };
}

/** GET /api/events/:id for a deep link outside the fetched range (past events included). */
export function eventUrl(id) {
  return `${EVENTS_URL}/${encodeURIComponent(id)}`;
}

/**
 * The event from a GET /api/events/:id response, null for 404 (not published, or unknown),
 * or a thrown BoardLoadError for anything else.
 */
export function readEventResponse(status, body) {
  if (status === 404) return null;
  if (status < 200 || status >= 300) {
    throw new BoardLoadError("http", `GET ${EVENTS_URL}/:id: HTTP ${status}`, status);
  }
  const event = body?.event;
  if (!event || typeof event !== "object" || typeof event.id !== "string") {
    throw new BoardLoadError("bad_body", `GET ${EVENTS_URL}/:id: unexpected body`, status);
  }
  return event;
}

/** Which ERROR copy to show. Offline wins over timeout. */
export function errorKind({ online = true, timedOut = false } = {}) {
  if (!online) return "offline";
  if (timedOut) return "timeout";
  return "error";
}

/** `#result-count` and panel text for an error kind. */
export function errorCopy(kind) {
  if (kind === "offline") return { count: COPY.offlineCount, text: COPY.offlineText };
  if (kind === "timeout") return { count: COPY.errorCount, text: COPY.timeoutText };
  return { count: COPY.errorCount, text: COPY.errorText };
}

/**
 * True when the visitor has narrowed anything: a search, a category, or dates that differ from
 * the default range (board-states.md section 3.4).
 */
export function filtersSet({ q = "", category = "All", from = "", to = "" }, defaults) {
  return (
    q.trim() !== "" ||
    (category !== "" && category !== "All") ||
    from !== defaults.from ||
    to !== defaults.to
  );
}

/** EMPTY_BOARD only when the API returned nothing and no filter is set; else EMPTY_FILTERED. */
export function emptyKind({ fetchedCount, filtered }) {
  return fetchedCount === 0 && !filtered ? "board" : "filtered";
}

export function resultCountText(count) {
  return `${count} event${count === 1 ? "" : "s"}`;
}

function isoParts(iso) {
  return String(iso).split("-").map(Number);
}

function isoFromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** `iso` plus `days` calendar days. */
export function addDays(iso, days) {
  const [y, m, d] = isoParts(iso);
  return isoFromUtc(Date.UTC(y, m - 1, d + days));
}

/** `iso` plus `months`, clamped to the last day of a shorter month (Jan 31 + 1 = Feb 28). */
export function addMonths(iso, months) {
  const [y, m, d] = isoParts(iso);
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return isoFromUtc(Date.UTC(y, m - 1 + months, Math.min(d, lastDay)));
}

/**
 * Date preset chips (B6). "All upcoming" is the board's default range: today to two years out,
 * the same range the board opens with, so choosing it is the same as clearing the dates.
 */
export const DATE_PRESETS = Object.freeze([
  { id: "30d", label: "Next 30 days" },
  { id: "3m", label: "Next 3 months" },
  { id: "all", label: "All upcoming" },
]);

export const DEFAULT_RANGE_MONTHS = 24;

/** The From/To a preset sets, from the visitor's local today. */
export function presetRange(id, today) {
  if (id === "30d") return { from: today, to: addDays(today, 30) };
  if (id === "3m") return { from: today, to: addMonths(today, 3) };
  return { from: today, to: addMonths(today, DEFAULT_RANGE_MONTHS) };
}

/** The preset the current dates match, or null for custom dates. */
export function matchPreset({ from = "", to = "" }, today) {
  for (const preset of DATE_PRESETS) {
    const range = presetRange(preset.id, today);
    if (range.from === from && range.to === to) return preset.id;
  }
  return null;
}

/** How many filters inside the collapsed mobile panel are set: Category, and non-default dates. */
export function panelFilterCount({ category = "All", from = "", to = "" }, defaults) {
  let count = 0;
  if (category !== "" && category !== "All") count += 1;
  if (from !== defaults.from || to !== defaults.to) count += 1;
  return count;
}

/**
 * Event detail decisions shared by the boards (docs/design/system.md section 6.13).
 *
 * UI state only, so it lives outside public/lib. Pure: no DOM or history access, so every
 * rule here is unit-tested with node:test. app.js does the DOM and history calls.
 */

/** Key in history.state marking an entry this page pushed for an open detail. */
export const DETAIL_STATE_KEY = "boardpostEventId";

/** True when the history entry was pushed by this page for an open detail. */
export function isDetailEntry(state) {
  return Boolean(state && typeof state === "object" && state[DETAIL_STATE_KEY]);
}

/**
 * History call when a detail opens.
 * - "push" when no detail is in the URL, so Back closes it.
 * - "replace" when switching from one open event to another, so detail views don't stack.
 * - "none" when the URL already names this event (deep link, Back/Forward).
 */
export function historyActionForOpen(urlEventId, nextId) {
  if (urlEventId === nextId) return "none";
  return urlEventId ? "replace" : "push";
}

/**
 * History call when the visitor closes a detail. Closing never adds an entry.
 * - "back" when the current entry is the one this page pushed for that event.
 * - "replace" to drop `event` from a deep-linked URL.
 * - "none" when the URL has no event.
 */
export function historyActionForClose(urlEventId, state) {
  if (!urlEventId) return "none";
  return isDetailEntry(state) && state[DETAIL_STATE_KEY] === urlEventId ? "back" : "replace";
}

/**
 * How an open event is shown.
 * - "dialog" from 768px up.
 * - "row" below 768px when the event has a row on the board.
 * - "dialog" below 768px when it came from a URL but the filters hide its row.
 * - "none" otherwise: not loaded, or hidden by a filter change the visitor made.
 */
export function detailTreatment({ desktop, loaded, visible, viaUrl }) {
  if (!loaded) return "none";
  if (desktop) return "dialog";
  if (visible) return "row";
  return viaUrl ? "dialog" : "none";
}

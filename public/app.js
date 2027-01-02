import { filterEvents, todayISODate } from "./lib/filter-events.js";
import { listCategories } from "./lib/categories.js";
import { eventIdFromSearch, searchWithEventId, usesDesktopDetail } from "./lib/event-detail.js";
import { SUBMISSION_URL, submissionErrorMessage } from "./submission-endpoint.js";
import { submissionDateIssues } from "./lib/validate-submission.js";
import { endDateIssues, hasNoEndDate } from "./lib/end-date.js";
import { dateFieldErrors, responseIssues } from "./form-errors.js";
import { eventIcs, icsFileName } from "./calendar.js";
import {
  MIN_MONTH_PX,
  overviewCardText,
  overviewInnerHtml,
  overviewLayout,
  overviewMonths,
  overviewWidth,
} from "./overview-timeline.js";
import {
  categoryKey,
  documentTitle,
  eventDatesLabel,
  eventDatesText,
  eventShareUrl,
  groupByMonth,
  legendCategories,
  monthHeadingId,
  monthSummary,
  monthTimeline,
  registerLink,
  registrationStatus,
  rowShortDate,
} from "./event-display.js";
import {
  COPY,
  DATE_DEBOUNCE_MS,
  DATE_PRESETS,
  EVENTS_URL,
  REQUEST_TIMEOUT_MS,
  SEARCH_DEBOUNCE_MS,
  SKELETON_DELAY_MS,
  emptyKind,
  errorCopy,
  errorKind,
  eventUrl,
  eventsQuery,
  filtersSet,
  matchPreset,
  panelFilterCount,
  presetRange,
  queryRange,
  readEventResponse,
  readEventsResponse,
  resultCountText,
} from "./board-data.js";
import {
  DETAIL_STATE_KEY,
  detailTreatment,
  historyActionForClose,
  historyActionForOpen,
  isDetailEntry,
} from "./detail-controller.js";

const board = document.getElementById("board");
const resultCount = document.getElementById("result-count");
const filterQ = document.getElementById("filter-q");
const filterCategory = document.getElementById("filter-category");
const filterFrom = document.getElementById("filter-from");
const filterTo = document.getElementById("filter-to");
const filtersSection = document.querySelector(".filters");
const filtersToggle = document.getElementById("filters-toggle");
const filtersCount = document.getElementById("filters-count");
const datePresets = document.getElementById("date-presets");
const rangeError = document.getElementById("filter-range-error");
const refreshNotice = document.getElementById("refresh-notice");
const statusNotice = document.getElementById("status-notice");
const openFormBtn = document.getElementById("open-form");
const dialog = document.getElementById("event-dialog");
const form = document.getElementById("event-form");
const formCategory = document.getElementById("form-category");
const formNote = document.getElementById("form-note");
const submitBtn = form.querySelector("[type=submit]");
const detailDialog = document.getElementById("detail-dialog");
const detailClose = document.getElementById("detail-close");
const detailCategory = document.getElementById("detail-category");
const detailTitle = document.getElementById("detail-title");
const detailLocation = document.getElementById("detail-location");
const detailEventDate = document.getElementById("detail-event-date");
const detailEventDateLabel = document.getElementById("detail-event-date-label");
const detailDeadlineWrap = document.getElementById("detail-deadline-wrap");
const detailDeadline = document.getElementById("detail-deadline");
const detailClosesSoon = document.getElementById("detail-closes-soon");
const detailCost = document.getElementById("detail-cost");
const detailDescription = document.getElementById("detail-description");
const detailMore = document.getElementById("detail-more");
const detailRegister = document.getElementById("detail-register");
const detailClosed = document.getElementById("detail-closed");
const detailShare = document.getElementById("detail-share");
const detailCalendar = document.getElementById("detail-calendar");
const detailShareStatus = document.getElementById("detail-share-status");

const dateFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

let fetchedEvents = [];
let visibleEvents = [];
// Board data state (board-states.md section 3). dataRange is the range of the rows on screen,
// null until the first successful load. loadError is the ERROR kind while there is no data.
let dataRange = null;
let truncated = false;
let loadError = null;
let refreshFailed = false;
// Deep-link notice (section 3.7): "missing" (404) or "error" (the lookup failed), else null.
let deepLinkNotice = null;
// Events fetched one by one for a deep link outside the board's range (past events included).
const linkedEvents = new Map();
let lookupTicket = 0;
let lookupPendingId = null;
let defaultRange = { from: "", to: "" };
let requestTicket = 0;
let activeRequest = null;
let busyTimer = null;
let focusCountOnLoad = false;
let openEventId = eventIdFromSearch(window.location.search);
// True while the open detail came from the URL (deep link, Back/Forward), not a click.
let openedViaUrl = Boolean(openEventId);
let detailDesktop = usesDesktopDetail(window.innerWidth);
// One-shot: set before a close() the code makes itself, consumed by the async "close" event
// (QA-P0-02). A synchronous flag has already reset by the time that event fires.
let programmaticClose = false;
let formOpener = null;

function formatDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  return dateFmt.format(new Date(Date.UTC(y, m - 1, d)));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function httpUrl(value) {
  if (typeof value !== "string") return "";
  const url = value.trim();
  return /^https?:\/\//i.test(url) ? url : "";
}

function loadCategories() {
  for (const category of listCategories()) {
    const option = `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`;
    filterCategory.insertAdjacentHTML("beforeend", option);
    formCategory.insertAdjacentHTML("beforeend", option);
  }
}

function findFetchedEvent(id) {
  return fetchedEvents.find((event) => event.id === id) ?? linkedEvents.get(id) ?? null;
}

function regStatus(iso) {
  return registrationStatus(iso, todayISODate());
}

function deadlineClass(iso) {
  const status = regStatus(iso);
  if (status === "soon") return "deadline warn";
  if (status === "closed") return "deadline closed";
  return "deadline";
}

// D31: the state is text as well as color (WCAG 1.4.1).
function deadlineBadge(iso) {
  const status = regStatus(iso);
  if (status === "soon") return `<span class="badge-warn">Closes soon</span>`;
  if (status === "closed") return `<span class="badge-closed">Registration closed</span>`;
  return "";
}

/**
 * Register link; once the register-by date has passed, an "Event page" link to the same URL.
 * The detail uses buttons; list rows use a quieter ink text link (`row: true`).
 */
function registerHtml(event, { row = false } = {}) {
  const href = httpUrl(event.registrationUrl);
  if (!href) return "";
  const status = regStatus(event.registrationDeadline);
  const { label, className } = registerLink(status);
  const cls = row ? `row-link${status === "closed" ? " is-secondary" : ""}` : className;
  return `<a class="${cls}" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

/**
 * The event's month as a strip of day cells: a block on the event day, coloured by category,
 * and a thin tick on the register-by day when it falls in the same month (drawn on top, so a
 * same-day deadline still shows). Decorative: the same facts are written out in the row, so
 * screen readers skip it.
 */
function timelineHtml(event) {
  const { days, eventDay, spanDays, continues, deadlineDay } = monthTimeline(event);
  const tick = deadlineDay ? `<span class="timeline-deadline" data-at="${deadlineDay}"></span>` : "";
  return `<div class="timeline" data-days="${days}" aria-hidden="true"><span class="timeline-day" data-category="${categoryKey(event.category)}" data-at="${eventDay}" data-span="${spanDays}"${continues ? " data-continues" : ""}></span>${tick}</div>`;
}

/** Day labels over a month's timelines (1, 8, 15, 22, 29), in the timeline column. Wide screens only. */
function monthAxisHtml(group) {
  const { days } = monthTimeline(group.events[0]);
  const labels = [1, 8, 15, 22, 29]
    .filter((day) => day <= days)
    .map((day) => {
      const iso = `${group.key}-${String(day).padStart(2, "0")}`;
      return `<span data-at="${day}">${escapeHtml(rowShortDate(iso, iso))}</span>`;
    })
    .join("");
  return `<div class="month-axis" aria-hidden="true"><span></span><div class="month-axis-days" data-days="${days}">${labels}</div></div>`;
}

/** Colour key for the timelines. Decorative like them: each row names its category in text. */
function legendHtml(events) {
  const items = legendCategories(events)
    .map(
      (category) =>
        `<li><span class="legend-swatch" data-category="${categoryKey(category)}"></span>${escapeHtml(category)}</li>`
    )
    .join("");
  return `<ul class="timeline-legend" aria-hidden="true">${items}<li><span class="legend-tick"></span>Register-by date</li></ul>`;
}

function shareButtonHtml(id) {
  return `<button type="button" class="btn btn-ghost" data-share-event="${escapeHtml(id)}">Share</button>
        <span class="share-status" role="status"></span>`;
}

function linkHtml(url, className, label) {
  const href = httpUrl(url);
  if (!href) return "";
  return `<a class="${className}" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

function detailPanelId(id) {
  return `detail-${id}`;
}

function detailBlock(event) {
  const location = event.location
    ? `<p class="detail-location">${escapeHtml(event.location)}</p>`
    : "";
  const description = event.description
    ? `<p class="detail-copy">${escapeHtml(event.description)}</p>`
    : "";
  const more = linkHtml(event.moreInfoUrl, "btn btn-ghost", "More info");
  const register = registerHtml(event);

  return `
    <div class="event-detail" id="${escapeHtml(detailPanelId(event.id))}">
      ${location}
      <div class="detail-facts">
        <div>
          <span class="meta-label">${eventDatesLabel(event)}</span>
          <div class="meta-value">${escapeHtml(eventDatesText(event, { year: true }))}</div>
        </div>
        <div class="${deadlineClass(event.registrationDeadline)}">
          <span class="meta-label">Register by</span>
          <div class="meta-value">${formatDate(event.registrationDeadline)}</div>
          ${deadlineBadge(event.registrationDeadline)}
        </div>
        <div>
          <span class="meta-label">Cost</span>
          <div class="meta-value">${escapeHtml(event.cost)}</div>
        </div>
      </div>
      ${description}
      <div class="detail-actions">
        ${more}
        ${register}
        <button type="button" class="btn btn-ghost" data-calendar-event="${escapeHtml(event.id)}">Add to calendar</button>
        ${shareButtonHtml(event.id)}
        <button type="button" class="btn btn-ghost detail-dismiss">Close</button>
      </div>
    </div>
  `;
}

function currentTreatment() {
  if (!openEventId) return "none";
  return detailTreatment({
    desktop: usesDesktopDetail(window.innerWidth),
    loaded: Boolean(findFetchedEvent(openEventId)),
    visible: visibleEvents.some((event) => event.id === openEventId),
    viaUrl: openedViaUrl,
  });
}

function nameButton(id) {
  return board.querySelector(`.event-name-btn[data-event-id="${CSS.escape(id)}"]`);
}

function currentFilters() {
  return {
    q: filterQ.value,
    category: filterCategory.value,
    from: filterFrom.value,
    to: filterTo.value,
  };
}

function renderEmpty() {
  const kind = emptyKind({
    fetchedCount: fetchedEvents.length,
    filtered: filtersSet(currentFilters(), defaultRange),
  });
  if (kind === "board") {
    resultCount.textContent = COPY.emptyBoardCount;
    board.innerHTML = `
      <div class="empty">
        <p>${COPY.emptyBoardText}</p>
        <button type="button" class="btn btn-primary" data-open-event-form>Submit an event</button>
      </div>`;
    return;
  }
  resultCount.textContent = COPY.emptyFilteredCount;
  board.innerHTML = `
    <div class="empty">
      <p>${COPY.emptyFilteredText}</p>
      <p class="empty-actions">
        <button type="button" class="btn btn-ghost" data-clear-filters>Clear filters</button>
        <span>or</span>
        <button type="button" class="text-btn" data-open-event-form>add an event</button>
      </p>
    </div>`;
}

function renderError(kind) {
  const copy = errorCopy(kind);
  const retryHadFocus = document.activeElement?.matches?.("[data-retry]");
  resultCount.textContent = copy.count;
  board.innerHTML = `
    <div class="error-state">
      <p>${copy.text}</p>
      <button type="button" class="btn btn-ghost" data-retry>Try again</button>
    </div>`;
  // On a failed retry, focus stays on Try again (section 3.5).
  if (retryHadFocus) board.querySelector("[data-retry]")?.focus();
}

function renderSkeleton() {
  const row = `
    <div class="event-row is-skeleton" aria-hidden="true">
      <div class="event-main"><span class="skeleton-bar is-wide"></span><span class="skeleton-bar"></span></div>
      <div class="timeline"></div>
      <div class="event-when"><span class="skeleton-bar"></span></div>
      <div class="event-actions"></div>
    </div>`;
  board.innerHTML = row.repeat(3);
}

function renderEvents(events) {
  visibleEvents = events;
  if (!events.length) {
    renderEmpty();
    return;
  }

  resultCount.textContent = resultCountText(events.length);
  const desktop = usesDesktopDetail(window.innerWidth);
  const rowOpen = currentTreatment() === "row";

  const rowHtml = (event) => {
      const expanded = rowOpen && event.id === openEventId;
      // The name button is the keyboard path into the detail. A row click is a mouse shortcut.
      const nameAttrs = desktop
        ? ` aria-haspopup="dialog"`
        : ` aria-expanded="${expanded ? "true" : "false"}"${
            expanded ? ` aria-controls="${escapeHtml(detailPanelId(event.id))}"` : ""
          }`;

      const status = regStatus(event.registrationDeadline);
      const sub = [event.category, event.location].filter(Boolean).map(escapeHtml).join(" · ");
      const deadline = event.registrationDeadline
        ? `Register by <span class="event-deadline-date">${escapeHtml(rowShortDate(event.registrationDeadline, event.eventDate))}</span> · `
        : "";

      return `
        <article class="event-row${expanded ? " is-expanded" : ""}" data-event-id="${escapeHtml(event.id)}">
          <div class="event-main">
            <p class="event-name"><button type="button" class="event-name-btn" data-event-id="${escapeHtml(event.id)}"${nameAttrs}>${escapeHtml(event.name)}</button></p>
            <p class="event-sub">${sub}</p>
          </div>
          ${timelineHtml(event)}
          <div class="event-when">
            <p class="event-date">${escapeHtml(eventDatesText(event))}</p>
            <p class="event-terms ${deadlineClass(event.registrationDeadline)}">${deadline}<span class="event-cost">${escapeHtml(event.cost)}</span></p>
            ${status === "open" ? "" : deadlineBadge(event.registrationDeadline)}
          </div>
          <div class="event-actions">
            ${registerHtml(event, { row: true })}
          </div>
          ${expanded ? detailBlock(event) : ""}
        </article>
      `;
  };

  // Overview timeline, then a serif heading and a one-line summary per month (the list is sorted).
  board.innerHTML =
    OVERVIEW_SHELL +
    legendHtml(events) +
    groupByMonth(events)
      .map(
        (group) => `
          <h2 class="month-heading" id="${monthHeadingId(group.key)}" tabindex="-1">${escapeHtml(group.label)}</h2>
          <p class="month-lede">${escapeHtml(monthSummary(group.events))}</p>
          ${monthAxisHtml(group)}
          ${group.events.map(rowHtml).join("")}`
      )
      .join("");
  placeTimelines(board);
  watchOverview();
}

/**
 * Timeline marks are positioned by --days and --at. They're set through the CSSOM, not style
 * attributes, so the markup stays within a CSP without 'unsafe-inline' styles.
 */
function placeTimelines(root) {
  for (const el of root.querySelectorAll("[data-days]")) el.style.setProperty("--days", el.dataset.days);
  for (const el of root.querySelectorAll("[data-at]")) el.style.setProperty("--at", el.dataset.at);
  for (const el of root.querySelectorAll("[data-span]")) el.style.setProperty("--span", el.dataset.span);
}

// The header overview timeline (replaces the month strip). The shell goes in with the board;
// drawOverview fills it once the space can be measured, and again when that space changes.
const OVERVIEW_SHELL = `
  <nav class="overview" aria-label="Events by month">
    <div class="overview-scroll"><div class="overview-canvas"></div></div>
    <div class="overview-card" aria-hidden="true" hidden></div>
  </nav>`;

const overviewObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => drawOverview()) : null;

function watchOverview() {
  overviewObserver?.disconnect();
  const nav = board.querySelector(".overview");
  if (nav && overviewObserver) overviewObserver.observe(nav);
  else drawOverview();
}

/** Lay out the overview for the width it has, then position its marks through the CSSOM. */
function drawOverview() {
  const nav = board.querySelector(".overview");
  if (!nav) return;
  const scroller = nav.querySelector(".overview-scroll");
  const canvas = nav.querySelector(".overview-canvas");
  const narrow = window.matchMedia("(max-width: 640px)").matches;
  const minMonth = narrow ? MIN_MONTH_PX.narrow : MIN_MONTH_PX.wide;
  const width = overviewWidth(overviewMonths(visibleEvents).length, scroller.clientWidth, minMonth);
  const layout = overviewLayout(visibleEvents, { width });
  canvas.innerHTML = overviewInnerHtml(layout);
  canvas.style.setProperty("--width", `${layout.width}px`);
  for (const el of canvas.querySelectorAll("[data-x]")) el.style.setProperty("--x", `${el.dataset.x}px`);
  for (const el of canvas.querySelectorAll("[data-w]")) el.style.setProperty("--w", `${el.dataset.w}px`);
  for (const el of canvas.querySelectorAll("[data-lane]")) el.style.setProperty("--lane", el.dataset.lane);
  for (const el of canvas.querySelectorAll("[data-lanes]")) el.style.setProperty("--lanes", el.dataset.lanes);
  nav.classList.toggle("is-scrollable", layout.width > scroller.clientWidth + 1);
  scroller.onscroll = () => updateOverviewFade(nav, scroller);
  updateOverviewFade(nav, scroller);
  hideOverviewCard();
}

/** The right-edge fade means "more this way", so it goes once the line is scrolled to the end. */
function updateOverviewFade(nav, scroller) {
  nav.classList.toggle("is-at-end", scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 1);
}

/** A tap or click on a bar: scroll to the event's row, focus its name, and highlight it briefly. */
let targetTimer = 0;
function jumpToEvent(id) {
  const row = [...board.querySelectorAll(".event-row[data-event-id]")].find((el) => el.dataset.eventId === id);
  if (!row) return;
  hideOverviewCard();
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  nameButton(id)?.focus({ preventScroll: true });
  for (const el of board.querySelectorAll(".event-row.is-target")) el.classList.remove("is-target");
  row.classList.add("is-target");
  clearTimeout(targetTimer);
  targetTimer = setTimeout(() => row.classList.remove("is-target"), 2000);
}

/** Desktop hover card for a bar (mouse only; a tap jumps straight to the row). Decorative. */
function showOverviewCard(bar) {
  const nav = bar.closest(".overview");
  const event = findFetchedEvent(bar.dataset.barEvent);
  if (!nav || !event) return;
  const card = nav.querySelector(".overview-card");
  const { name, detail } = overviewCardText(event);
  card.replaceChildren(Object.assign(document.createElement("strong"), { textContent: name }), document.createTextNode(detail));
  card.hidden = false;
  const navBox = nav.getBoundingClientRect();
  const barBox = bar.getBoundingClientRect();
  const center = barBox.left + barBox.width / 2 - navBox.left;
  const left = Math.min(Math.max(center - card.offsetWidth / 2, 0), navBox.width - card.offsetWidth);
  card.style.setProperty("--card-x", `${left}px`);
  card.style.setProperty("--card-y", `${barBox.bottom - navBox.top + 8}px`);
  card.style.setProperty("--arrow-x", `${center - left}px`);
}

function hideOverviewCard() {
  const card = board.querySelector(".overview-card");
  if (card) card.hidden = true;
}

/** Scroll to a month's heading and move focus there, so keyboard and screen-reader users land too. */
function jumpToMonth(key) {
  const heading = document.getElementById(monthHeadingId(key));
  if (!heading) return;
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  heading.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
  heading.focus({ preventScroll: true });
}

/** Re-render the board. If focus was on an event's name button, put it back there. */
function rerenderBoard(focusId = null) {
  const active = document.activeElement;
  const focusedId = board.contains(active) ? active.closest("[data-event-id]")?.dataset.eventId : null;
  renderEvents(visibleEvents);
  const id = focusId ?? focusedId;
  if (id) nameButton(id)?.focus();
}

function setExternalLink(anchor, url) {
  const href = httpUrl(url);
  if (!href) {
    anchor.hidden = true;
    anchor.removeAttribute("href");
    return;
  }
  anchor.hidden = false;
  anchor.href = href;
}

function populateDetail(event) {
  detailDialog.dataset.eventId = event.id;
  detailCategory.textContent = event.category;
  detailTitle.textContent = event.name;
  detailLocation.hidden = !event.location;
  detailLocation.textContent = event.location || "";
  detailEventDateLabel.textContent = eventDatesLabel(event);
  detailEventDate.textContent = eventDatesText(event, { year: true });
  detailDeadline.textContent = formatDate(event.registrationDeadline);
  detailDeadlineWrap.className = deadlineClass(event.registrationDeadline);
  const status = regStatus(event.registrationDeadline);
  detailClosesSoon.hidden = status !== "soon";
  detailClosed.hidden = status !== "closed";
  detailCost.textContent = event.cost;
  detailDescription.hidden = !event.description;
  detailDescription.textContent = event.description || "";
  setExternalLink(detailMore, event.moreInfoUrl);
  setExternalLink(detailRegister, event.registrationUrl);
  // Past the register-by date the link stays, as "Event page" in a secondary style.
  const registerAction = registerLink(status);
  detailRegister.className = registerAction.className;
  detailRegister.textContent = registerAction.label;
  detailShare.dataset.shareEvent = event.id;
  detailShareStatus.textContent = "";
  detailCalendar.dataset.calendarEvent = event.id;
}

/** Download an all-day .ics for the event (B4). Calendars on phones open it directly. */
function downloadCalendar(id) {
  const event = findFetchedEvent(id);
  if (!event) return;
  const url = eventShareUrl(window.location.origin, window.location.pathname, id);
  const blob = new Blob([eventIcs(event, { url, now: new Date() })], { type: "text/calendar;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = icsFileName(event);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** The tab names the open event (deep links, Back/Forward and clicks alike). */
function syncTitle() {
  const event = openEventId ? findFetchedEvent(openEventId) : null;
  document.title = documentTitle(event?.name);
}

/** Share sheet where the browser has one; otherwise copy the link and say so. */
async function shareEvent(id, statusEl) {
  const event = findFetchedEvent(id);
  if (!event) return;
  const url = eventShareUrl(window.location.origin, window.location.pathname, id);
  statusEl.textContent = "";
  if (navigator.share) {
    try {
      await navigator.share({ title: event.name, url });
      return;
    } catch (err) {
      if (err?.name === "AbortError") return; // the visitor closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    statusEl.textContent = "Link copied.";
  } catch {
    statusEl.textContent = `Copy this link: ${url}`;
  }
}

function urlEventId() {
  return eventIdFromSearch(window.location.search);
}

function writeEventUrl(id, action) {
  if (action === "none") return;
  const url = `${window.location.pathname}${searchWithEventId(window.location.search, id)}${window.location.hash}`;
  if (action === "push") {
    history.pushState({ [DETAIL_STATE_KEY]: id }, "", url);
    return;
  }
  // replace: an entry this page pushed stays marked as ours, so Back still closes the detail.
  const state = id && isDetailEntry(history.state) ? { [DETAIL_STATE_KEY]: id } : null;
  history.replaceState(state, "", url);
}

function revealExpandedRow() {
  if (usesDesktopDetail(window.innerWidth)) return;
  board.querySelector(".event-row.is-expanded")?.scrollIntoView({ block: "nearest" });
}

function closeDialogQuietly() {
  if (!detailDialog.open) return;
  programmaticClose = true;
  detailDialog.close();
}

function syncDetailTreatment() {
  syncTitle();
  const event = openEventId ? findFetchedEvent(openEventId) : null;
  if (event && currentTreatment() === "dialog") {
    populateDetail(event);
    if (!detailDialog.open) {
      programmaticClose = false;
      detailDialog.showModal();
    }
    return;
  }
  closeDialogQuietly();
}

/** Drop an open detail that can't be shown: unknown id, or a row the visitor filtered away. */
function reconcileDetail() {
  if (!openEventId || currentTreatment() !== "none") return;
  // A deep link to an event that isn't in the response: look it up on its own (section 3.7).
  if (openedViaUrl && !findFetchedEvent(openEventId)) {
    lookUpLinkedEvent(openEventId);
    return;
  }
  openEventId = null;
  openedViaUrl = false;
  writeEventUrl(null, urlEventId() ? "replace" : "none");
}

/**
 * GET /api/events/:id for a deep link the board's range doesn't cover, such as a past event.
 * Found: it opens in the dialog at every width. 404 or a failure: the notice, and the URL
 * drops `event`.
 */
async function lookUpLinkedEvent(id) {
  if (lookupPendingId === id) return; // already asking for it
  lookupPendingId = id;
  const ticket = ++lookupTicket;
  let event = null;
  let failed = false;
  try {
    const res = await fetch(eventUrl(id), { headers: { Accept: "application/json" } });
    const body = await res.json().catch(() => null);
    event = readEventResponse(res.status, body);
  } catch (err) {
    console.error(err);
    failed = true;
  }
  if (ticket === lookupTicket) lookupPendingId = null;
  // Superseded by another lookup, or the visitor has moved on.
  if (ticket !== lookupTicket || openEventId !== id) return;
  if (event) {
    linkedEvents.set(id, event);
    syncDetailTreatment();
    return;
  }
  deepLinkNotice = failed ? "error" : "missing";
  openEventId = null;
  openedViaUrl = false;
  writeEventUrl(null, urlEventId() ? "replace" : "none");
  renderNotices();
}

/** Focus the event's name button, or the result count when that row isn't on the board. */
function returnFocus(id) {
  const button = id ? nameButton(id) : null;
  if (button) button.focus();
  else resultCount.focus();
}

function openDetail(id, { viaUrl = false, writeHistory = true } = {}) {
  if (!id) return;
  if (id === openEventId) {
    // Second activation of the opener toggles (section 6.13). A URL change to the same id is a no-op.
    if (!viaUrl) closeDetail();
    return;
  }
  if (!findFetchedEvent(id)) return;
  const action = historyActionForOpen(urlEventId(), id);
  openEventId = id;
  openedViaUrl = viaUrl;
  if (writeHistory) writeEventUrl(id, action);
  rerenderBoard(currentTreatment() === "row" ? id : null);
  syncDetailTreatment();
  revealExpandedRow();
}

function closeDetail({ writeHistory = true } = {}) {
  const id = openEventId;
  if (!id) {
    closeDialogQuietly();
    return;
  }
  openEventId = null;
  openedViaUrl = false;
  delete detailDialog.dataset.eventId;
  closeDialogQuietly();
  syncTitle();
  renderEvents(visibleEvents);
  if (writeHistory) {
    const action = historyActionForClose(urlEventId(), history.state);
    if (action === "back") history.back();
    else writeEventUrl(null, action);
  }
  returnFocus(id);
}

function rangeText({ from, to }) {
  if (from && to) return `${formatDate(from)} – ${formatDate(to)}`;
  if (from) return `${formatDate(from)} onward`;
  return `up to ${formatDate(to)}`;
}

function renderNotices() {
  const retryHadFocus = refreshNotice.contains(document.activeElement);
  // Both regions stay in the page and empty (hidden by :empty), so filling one is announced.
  refreshNotice.innerHTML =
    refreshFailed && dataRange
      ? `<p class="board-notice" data-kind="error">
          <span><span class="notice-icon" aria-hidden="true">!</span> ${COPY.refreshErrorText} Showing results for ${escapeHtml(rangeText(dataRange))}.</span>
          <button type="button" class="btn btn-ghost btn-compact" data-retry>Try again</button></p>`
      : "";
  const status = [];
  if (deepLinkNotice) {
    const text = deepLinkNotice === "error" ? COPY.deepLinkError : COPY.deepLinkMissing;
    status.push(`<p class="board-notice"><span>${text}</span>
      <button type="button" class="btn btn-ghost btn-compact" data-dismiss-notice>Dismiss</button></p>`);
  }
  if (truncated && dataRange) status.push(`<p class="board-notice"><span>${COPY.truncated}</span></p>`);
  statusNotice.innerHTML = status.join("");
  // A failed retry keeps focus on Try again; a cleared notice hands focus to the result count.
  if (retryHadFocus) (refreshNotice.querySelector("[data-retry]") ?? resultCount).focus();
}

/** Client-side filters (Search, Category) on the last response. Never fetches. */
function applyFilters({ userChange = false } = {}) {
  if (!dataRange) return; // nothing loaded yet: the inputs apply when data arrives
  visibleEvents = filterEvents(fetchedEvents, {
    category: filterCategory.value,
    q: filterQ.value.trim(),
    from: dataRange.from,
    to: dataRange.to,
    today: todayISODate(),
  });
  // A filter change the visitor made can hide an open row; that closes it, never pops a dialog.
  if (userChange) openedViaUrl = false;
  reconcileDetail();
  rerenderBoard();
  syncDetailTreatment();
  renderNotices();
}

function setRangeError(invalid) {
  for (const input of [filterFrom, filterTo]) {
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
  rangeError.hidden = !invalid;
}

function startBusy() {
  clearTimeout(busyTimer);
  board.setAttribute("aria-busy", "true");
  if (!dataRange) resultCount.textContent = COPY.loading;
  // Nothing visible changes for a fast (or cached) response, so it doesn't flash.
  busyTimer = setTimeout(() => {
    if (dataRange) {
      board.classList.add("is-refreshing");
      resultCount.textContent = COPY.refreshing;
    } else if (!loadError) {
      renderSkeleton();
    }
  }, SKELETON_DELAY_MS);
}

function endBusy() {
  clearTimeout(busyTimer);
  board.removeAttribute("aria-busy");
  board.classList.remove("is-refreshing");
}

/** Fetch the board for the current From and To (server-side params). */
async function loadBoard({ userChange = false } = {}) {
  clearTimeout(dateTimer);
  const today = todayISODate();
  const dates = { from: filterFrom.value, to: filterTo.value, today };
  const query = eventsQuery(dates);
  setRangeError(query === null);
  if (query === null) {
    // From after To never reaches the API; the board stays as it was. A pending date change is
    // dropped. With no data yet, an in-flight first load (for the earlier, valid dates) is left
    // to finish, so the board doesn't sit on "Loading events…" until the dates are fixed.
    focusCountOnLoad = false;
    if (dataRange || !activeRequest) {
      activeRequest?.abort();
      ++requestTicket;
      endBusy();
      if (dataRange) rerenderBoard();
      else if (loadError) renderError(loadError); // re-enables Try again
    }
    return;
  }
  activeRequest?.abort();
  const ticket = ++requestTicket;

  const controller = new AbortController();
  activeRequest = controller;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  startBusy();

  try {
    const res = await fetch(`${EVENTS_URL}${query}`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    const body = await res.json().catch(() => null);
    const data = readEventsResponse(res.status, body);
    if (ticket !== requestTicket) return;
    fetchedEvents = data.events;
    truncated = data.truncated;
    dataRange = queryRange(dates);
    loadError = null;
    refreshFailed = false;
    endBusy();
    applyFilters({ userChange });
    if (focusCountOnLoad) resultCount.focus();
  } catch (err) {
    if (ticket !== requestTicket) return; // superseded by a newer request
    endBusy();
    console.error(err);
    if (dataRange) {
      // REFRESH_ERROR: keep the stale rows and say which range they cover.
      refreshFailed = true;
      rerenderBoard();
      renderNotices();
    } else {
      loadError = errorKind({ online: navigator.onLine, timedOut });
      renderError(loadError);
    }
  } finally {
    clearTimeout(timeout);
    if (activeRequest === controller) activeRequest = null;
    focusCountOnLoad = false;
  }
}

function retryLoad(button) {
  if (button.getAttribute("aria-disabled") === "true") return;
  // aria-disabled, not disabled: a disabled button drops focus, and focus must stay on it.
  button.setAttribute("aria-disabled", "true");
  if (!dataRange) resultCount.textContent = COPY.loading;
  focusCountOnLoad = true;
  loadBoard();
}

let dateTimer;
function scheduleLoad() {
  clearTimeout(dateTimer);
  dateTimer = setTimeout(() => loadBoard({ userChange: true }), DATE_DEBOUNCE_MS);
}

let searchTimer;
function scheduleFilter() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => applyFilters({ userChange: true }), SEARCH_DEBOUNCE_MS);
}

function applyDefaultDateRange() {
  defaultRange = presetRange("all", todayISODate());
  filterFrom.value = defaultRange.from;
  filterTo.value = defaultRange.to;
  syncFilterControls();
}

function renderDatePresets() {
  datePresets.innerHTML = DATE_PRESETS.map(
    (preset) =>
      `<button type="button" class="btn btn-ghost chip" data-preset="${preset.id}" aria-pressed="false">${preset.label}</button>`
  ).join("");
}

/** Pressed state of the date chips, and the count on the phone Filters button. */
function syncFilterControls() {
  const active = matchPreset({ from: filterFrom.value, to: filterTo.value }, todayISODate());
  for (const chip of datePresets.querySelectorAll("[data-preset]")) {
    chip.setAttribute("aria-pressed", String(chip.dataset.preset === active));
  }
  const count = panelFilterCount(
    { category: filterCategory.value, from: filterFrom.value, to: filterTo.value },
    defaultRange
  );
  filtersCount.textContent = count ? String(count) : "";
}

datePresets.addEventListener("click", (event) => {
  const chip = event.target instanceof Element ? event.target.closest("[data-preset]") : null;
  if (!chip) return;
  const range = presetRange(chip.dataset.preset, todayISODate());
  filterFrom.value = range.from;
  filterTo.value = range.to;
  syncFilterControls();
  loadBoard({ userChange: true });
});

filtersToggle.addEventListener("click", () => {
  const open = !filtersSection.classList.contains("is-open");
  filtersSection.classList.toggle("is-open", open);
  filtersToggle.setAttribute("aria-expanded", String(open));
});

function clearFilters() {
  clearTimeout(searchTimer);
  const datesChanged = filterFrom.value !== defaultRange.from || filterTo.value !== defaultRange.to;
  filterQ.value = "";
  filterCategory.value = "All";
  applyDefaultDateRange();
  // Only a date change needs a request; Search and Category are client-side.
  if (datesChanged || !dataRange || refreshFailed) loadBoard({ userChange: true });
  else applyFilters({ userChange: true });
}

document.getElementById("clear-filters").addEventListener("click", clearFilters);

function onNoticeClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  const retry = target?.closest("[data-retry]");
  if (retry) {
    retryLoad(retry);
    return;
  }
  if (target?.closest("[data-dismiss-notice]")) {
    deepLinkNotice = null;
    renderNotices();
    resultCount.focus();
  }
}
refreshNotice.addEventListener("click", onNoticeClick);
statusNotice.addEventListener("click", onNoticeClick);

// Back online after an offline (or any) failure: retry once, automatically.
window.addEventListener("online", () => {
  if (loadError || refreshFailed) loadBoard();
});

function setFormNote(message, kind) {
  if (!message) {
    formNote.hidden = true;
    formNote.textContent = "";
    formNote.removeAttribute("role");
    delete formNote.dataset.kind;
    return;
  }
  // Announce it: errors interrupt, success waits its turn.
  formNote.setAttribute("role", kind === "error" ? "alert" : "status");
  formNote.hidden = false;
  formNote.dataset.kind = kind;
  formNote.textContent = message;
}

const DATE_FIELDS = ["eventDate", "endDate", "registrationDeadline"];

/** Show these field errors (and clear the other date fields). Returns the first invalid input. */
function setDateFieldErrors(errors) {
  let first = null;
  for (const field of DATE_FIELDS) {
    const input = form.elements[field];
    const message = document.getElementById(`error-${field}`);
    if (errors[field]) {
      input.setAttribute("aria-invalid", "true");
      message.textContent = errors[field];
      message.hidden = false;
      first ??= input;
    } else {
      input.removeAttribute("aria-invalid");
      message.textContent = "";
      message.hidden = true;
    }
  }
  return first;
}

/** The form's values, without a blank End date (blank means a one-day event). */
function formData() {
  const data = Object.fromEntries(new FormData(form).entries());
  if (hasNoEndDate(data.endDate)) delete data.endDate;
  return data;
}

/** The date rules from public/lib (the end-date rules too), against the visitor's local today. */
function formDateErrors() {
  const data = formData();
  return dateFieldErrors([...submissionDateIssues(data, { today: todayISODate() }), ...endDateIssues(data)]);
}

// Once a date error shows, re-check as the visitor edits either date, so it clears when fixed.
for (const field of DATE_FIELDS) {
  form.elements[field].addEventListener("change", () => {
    if (DATE_FIELDS.some((name) => form.elements[name].hasAttribute("aria-invalid"))) {
      setDateFieldErrors(formDateErrors());
    }
  });
}

function openEventForm() {
  formOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  form.reset();
  submitBtn.disabled = false;
  setFormNote("");
  setDateFieldErrors({});
  dialog.showModal();
}

function closeEventForm() {
  dialog.close();
}

// Covers Cancel, the close button, and Esc. The empty-state opener is re-rendered, so fall back.
dialog.addEventListener("close", () => {
  const target = formOpener?.isConnected ? formOpener : openFormBtn;
  formOpener = null;
  target.focus();
});

// A month label reached with Tab may be half off the scrolled line: bring it fully into view
// (scroll-padding keeps it clear of the fade).
board.addEventListener("focusin", (event) => {
  const label = event.target instanceof Element ? event.target.closest(".overview-month") : null;
  if (label) label.scrollIntoView({ inline: "nearest", block: "nearest" });
});

board.addEventListener("pointerover", (event) => {
  const bar = event.target instanceof Element ? event.target.closest("[data-bar-event]") : null;
  if (bar && event.pointerType === "mouse") showOverviewCard(bar);
});
board.addEventListener("pointerout", (event) => {
  if (event.target instanceof Element && event.target.closest("[data-bar-event]")) hideOverviewCard();
});

openFormBtn.addEventListener("click", openEventForm);
document.getElementById("close-form").addEventListener("click", closeEventForm);
document.getElementById("cancel-form").addEventListener("click", closeEventForm);
board.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : event.target.parentElement;
  if (!target) return;
  if (target.closest("[data-open-event-form]")) {
    openEventForm();
    return;
  }
  const monthLabel = target.closest(".overview-month[data-month]");
  if (monthLabel) {
    jumpToMonth(monthLabel.dataset.month);
    return;
  }
  const overviewBar = target.closest("[data-bar-event]");
  if (overviewBar) {
    jumpToEvent(overviewBar.dataset.barEvent);
    return;
  }
  if (target.closest("[data-clear-filters]")) {
    clearFilters();
    // The button is gone after the re-render, so focus moves to the result count.
    resultCount.focus();
    return;
  }
  const retry = target.closest("[data-retry]");
  if (retry) {
    retryLoad(retry);
    return;
  }
  if (target.closest(".detail-dismiss")) {
    closeDetail();
    return;
  }
  const calendar = target.closest("[data-calendar-event]");
  if (calendar) {
    downloadCalendar(calendar.dataset.calendarEvent);
    return;
  }
  const share = target.closest("[data-share-event]");
  if (share) {
    shareEvent(share.dataset.shareEvent, share.nextElementSibling);
    return;
  }
  const nameBtn = target.closest(".event-name-btn");
  if (nameBtn) {
    openDetail(nameBtn.dataset.eventId);
    return;
  }
  // Mouse shortcut: a click elsewhere on a closed row opens it. Clicks inside the open detail,
  // and on other links or buttons, do nothing here.
  if (target.closest(".event-detail, a, button")) return;
  const row = target.closest(".event-row");
  if (!row || row.dataset.eventId === openEventId) return;
  openDetail(row.dataset.eventId);
});

detailClose.addEventListener("click", () => closeDetail());
detailCalendar.addEventListener("click", () => downloadCalendar(detailCalendar.dataset.calendarEvent));
detailShare.addEventListener("click", () => shareEvent(detailShare.dataset.shareEvent, detailShareStatus));

// A click on the backdrop lands on the dialog element itself; the sheet covers everything else.
detailDialog.addEventListener("click", (event) => {
  if (event.target === detailDialog) closeDetail();
});

detailDialog.addEventListener("close", () => {
  if (programmaticClose) {
    programmaticClose = false;
    return;
  }
  // A late event from a close the code made before reopening the dialog.
  if (detailDialog.open) return;
  closeDetail(); // the visitor pressed Esc
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !openEventId) return;
  if (detailDialog.open || dialog.open) return;
  if (event.target.closest("input, textarea, select")) return;
  event.preventDefault();
  closeDetail();
});

window.addEventListener("popstate", () => {
  const id = urlEventId();
  if (id === openEventId) return;
  if (!id) {
    closeDetail({ writeHistory: false });
    return;
  }
  if (dataRange && !findFetchedEvent(id)) {
    closeDetail({ writeHistory: false });
    openEventId = id;
    openedViaUrl = true;
    lookUpLinkedEvent(id);
    return;
  }
  openDetail(id, { viaUrl: true, writeHistory: false });
  reconcileDetail();
});

let viewportTicket = 0;
function onViewportChange() {
  const ticket = ++viewportTicket;
  requestAnimationFrame(() => {
    if (ticket !== viewportTicket) return;
    const desktop = usesDesktopDetail(window.innerWidth);
    if (desktop === detailDesktop) return;
    detailDesktop = desktop;
    const focusWasInDetail = detailDialog.contains(document.activeElement);
    // The detail stays open and changes treatment; the URL doesn't change (section 6.13).
    rerenderBoard(focusWasInDetail && currentTreatment() === "row" ? openEventId : null);
    syncDetailTreatment();
    if (!desktop) revealExpandedRow();
  });
}

window.matchMedia("(min-width: 768px)").addEventListener("change", onViewportChange);
window.addEventListener("resize", onViewportChange);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setFormNote("");

  const data = formData();
  // Same date rules as the Worker, checked first so the visitor sees them at the field.
  const invalid = setDateFieldErrors(formDateErrors());
  if (invalid) {
    invalid.focus();
    return;
  }
  submitBtn.disabled = true;
  try {
    const res = await fetch(SUBMISSION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      // The server's date rule (earliest "today" on Earth) can still refuse what passed here.
      const dateErrors = dateFieldErrors(responseIssues(payload));
      const first = setDateFieldErrors(dateErrors);
      const others = responseIssues(payload).length > Object.keys(dateErrors).length;
      if (first && !others) {
        first.focus();
        return;
      }
      setFormNote(submissionErrorMessage(payload) || "Could not submit the event. Try again.", "error");
      return;
    }
    form.reset();
    setDateFieldErrors({});
    setFormNote("Submitted for review. It will show on the board after it's approved.", "ok");
  } catch (err) {
    console.error(err);
    setFormNote("Could not submit the event. Try again.", "error");
  } finally {
    submitBtn.disabled = false;
  }
});

filterQ.addEventListener("input", scheduleFilter);
filterCategory.addEventListener("change", () => {
  syncFilterControls();
  applyFilters({ userChange: true });
});
for (const el of [filterFrom, filterTo]) {
  el.addEventListener("input", syncFilterControls);
  el.addEventListener("input", scheduleLoad);
  el.addEventListener("change", scheduleLoad);
}

// Copyright year: the current year (PO decision). The HTML carries a static fallback.
const footerYear = document.getElementById("footer-year");
if (footerYear) footerYear.textContent = String(new Date().getFullYear());

loadCategories();
renderDatePresets();
applyDefaultDateRange();
await loadBoard();
revealExpandedRow();

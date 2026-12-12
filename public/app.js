import { filterEvents, todayISODate } from "./lib/filter-events.js";
import { listCategories } from "./lib/categories.js";
import { selectYears } from "./lib/select-years.js";
import { eventIdFromSearch, searchWithEventId, usesDesktopDetail } from "./lib/event-detail.js";
import { submissionErrorMessage, submissionUrl } from "./submission-endpoint.js";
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
const detailDeadlineWrap = document.getElementById("detail-deadline-wrap");
const detailDeadline = document.getElementById("detail-deadline");
const detailClosesSoon = document.getElementById("detail-closes-soon");
const detailCost = document.getElementById("detail-cost");
const detailDescription = document.getElementById("detail-description");
const detailMore = document.getElementById("detail-more");
const detailRegister = document.getElementById("detail-register");

const SUBMISSION_URL = submissionUrl(window.location.hostname);
const CLOSES_SOON_DAYS = 14;

const dateFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

let fetchedEvents = [];
let visibleEvents = [];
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

function daysUntil(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const target = Date.UTC(y, m - 1, d);
  const today = new Date();
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - start) / 86400000);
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

async function loadEvents() {
  const indexRes = await fetch("data/events/index.json");
  if (!indexRes.ok) throw new Error("Failed to load event index");
  const index = await indexRes.json();
  const years = selectYears(index.years, {
    from: filterFrom.value,
    to: filterTo.value,
    today: todayISODate(),
  });

  const groups = await Promise.all(
    years.map(async (year) => {
      const res = await fetch(`data/events/${year}.json`);
      if (!res.ok) throw new Error(`Failed to load ${year} events`);
      return res.json();
    })
  );

  return groups.flat();
}

function findFetchedEvent(id) {
  return fetchedEvents.find((event) => event.id === id) ?? null;
}

function closesSoon(iso) {
  const days = daysUntil(iso);
  return days >= 0 && days <= CLOSES_SOON_DAYS;
}

function deadlineClass(iso) {
  return closesSoon(iso) ? "deadline warn" : "deadline";
}

// D31: the warning is text as well as color (WCAG 1.4.1).
function closesSoonBadge(iso) {
  return closesSoon(iso) ? `<span class="badge-warn">Closes soon</span>` : "";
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
  const register = linkHtml(event.registrationUrl, "btn btn-register", "Register");

  return `
    <div class="event-detail" id="${escapeHtml(detailPanelId(event.id))}">
      ${location}
      <div class="detail-facts">
        <div>
          <span class="meta-label">Event date</span>
          <div class="meta-value">${formatDate(event.eventDate)}</div>
        </div>
        <div class="${deadlineClass(event.registrationDeadline)}">
          <span class="meta-label">Register by</span>
          <div class="meta-value">${formatDate(event.registrationDeadline)}</div>
          ${closesSoonBadge(event.registrationDeadline)}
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

function renderEvents(events) {
  visibleEvents = events;
  if (!events.length) {
    resultCount.textContent = "No events match these filters.";
    board.innerHTML = `<div class="empty">Try clearing filters, or <button type="button" data-open-event-form>add an event</button>.</div>`;
    return;
  }

  resultCount.textContent = `${events.length} event${events.length === 1 ? "" : "s"}`;
  const desktop = usesDesktopDetail(window.innerWidth);
  const rowOpen = currentTreatment() === "row";

  board.innerHTML = events
    .map((event) => {
      const location = event.location
        ? `<p class="event-location">${escapeHtml(event.location)}</p>`
        : "";
      const registerBtn = event.registrationUrl
        ? `<a class="btn btn-register" href="${escapeHtml(event.registrationUrl)}" target="_blank" rel="noopener noreferrer">Register</a>`
        : "";
      const expanded = rowOpen && event.id === openEventId;
      // The name button is the keyboard path into the detail. A row click is a mouse shortcut.
      const nameAttrs = desktop
        ? ` aria-haspopup="dialog"`
        : ` aria-expanded="${expanded ? "true" : "false"}"${
            expanded ? ` aria-controls="${escapeHtml(detailPanelId(event.id))}"` : ""
          }`;

      return `
        <article class="event-row${expanded ? " is-expanded" : ""}" data-event-id="${escapeHtml(event.id)}">
          <div class="event-main">
            <p class="event-name"><button type="button" class="event-name-btn" data-event-id="${escapeHtml(event.id)}"${nameAttrs}>${escapeHtml(event.name)}</button></p>
            ${location}
            <span class="category-pill">${escapeHtml(event.category)}</span>
          </div>
          <div>
            <span class="meta-label">Event date</span>
            <div class="meta-value">${formatDate(event.eventDate)}</div>
          </div>
          <div class="${deadlineClass(event.registrationDeadline)}">
            <span class="meta-label">Register by</span>
            <div class="meta-value">${formatDate(event.registrationDeadline)}</div>
            ${closesSoonBadge(event.registrationDeadline)}
          </div>
          <div>
            <span class="meta-label">Cost</span>
            <div class="meta-value">${escapeHtml(event.cost)}</div>
          </div>
          <div class="event-actions">
            ${registerBtn}
          </div>
          ${expanded ? detailBlock(event) : ""}
        </article>
      `;
    })
    .join("");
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
  detailEventDate.textContent = formatDate(event.eventDate);
  detailDeadline.textContent = formatDate(event.registrationDeadline);
  detailDeadlineWrap.className = deadlineClass(event.registrationDeadline);
  detailClosesSoon.hidden = !closesSoon(event.registrationDeadline);
  detailCost.textContent = event.cost;
  detailDescription.hidden = !event.description;
  detailDescription.textContent = event.description || "";
  setExternalLink(detailMore, event.moreInfoUrl);
  setExternalLink(detailRegister, event.registrationUrl);
  detailMore.parentElement.hidden = detailMore.hidden && detailRegister.hidden;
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
  openEventId = null;
  openedViaUrl = false;
  writeEventUrl(null, urlEventId() ? "replace" : "none");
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
  renderEvents(visibleEvents);
  if (writeHistory) {
    const action = historyActionForClose(urlEventId(), history.state);
    if (action === "back") history.back();
    else writeEventUrl(null, action);
  }
  returnFocus(id);
}

async function refreshBoard({ userChange = false } = {}) {
  try {
    fetchedEvents = await loadEvents();
    const events = filterEvents(fetchedEvents, {
      category: filterCategory.value,
      q: filterQ.value.trim(),
      from: filterFrom.value,
      to: filterTo.value,
      today: todayISODate(),
    });
    // A filter change the visitor made can hide an open row; that closes it, never pops a dialog.
    if (userChange) openedViaUrl = false;
    visibleEvents = events;
    reconcileDetail();
    rerenderBoard();
    syncDetailTreatment();
  } catch (err) {
    console.error(err);
    resultCount.textContent = "Could not load events.";
    board.innerHTML = `<div class="error-state">Something went wrong loading the board.</div>`;
  }
}

let debounceTimer;
function scheduleRefresh() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => refreshBoard({ userChange: true }), 180);
}

function defaultToDate(now = new Date()) {
  const twoYearsOut = new Date(now.getFullYear() + 2, now.getMonth(), now.getDate());
  return todayISODate(twoYearsOut);
}

function applyDefaultDateRange() {
  filterFrom.value = todayISODate();
  filterTo.value = defaultToDate();
}

function clearFilters() {
  clearTimeout(debounceTimer);
  filterQ.value = "";
  filterCategory.value = "All";
  applyDefaultDateRange();
  refreshBoard({ userChange: true });
}

document.getElementById("clear-filters").addEventListener("click", clearFilters);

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

function openEventForm() {
  formOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  form.reset();
  submitBtn.disabled = false;
  setFormNote("");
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
  if (target.closest(".detail-dismiss")) {
    closeDetail();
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

  const data = Object.fromEntries(new FormData(form).entries());
  submitBtn.disabled = true;
  try {
    const res = await fetch(SUBMISSION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      setFormNote(submissionErrorMessage(payload) || "Could not submit the event. Try again.", "error");
      return;
    }
    form.reset();
    setFormNote("Submitted for review. It will show on the board after it's approved.", "ok");
  } catch (err) {
    console.error(err);
    setFormNote("Could not submit the event. Try again.", "error");
  } finally {
    submitBtn.disabled = false;
  }
});

for (const el of [filterQ, filterCategory, filterFrom, filterTo]) {
  el.addEventListener("input", scheduleRefresh);
  el.addEventListener("change", scheduleRefresh);
}

loadCategories();
applyDefaultDateRange();
await refreshBoard();
revealExpandedRow();

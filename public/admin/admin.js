/**
 * The admin queue page (/admin): Pending, Published and History tabs over the admin API.
 * Rules and markup live in ./admin-view.js; calls in ./admin-api.js. No browser dialogs: every
 * confirmation is an inline panel, and results are announced in the polite toast region.
 */

import { SIGN_OUT_URL, api, createKeyStore, isRetryable } from "./admin-api.js";
import {
  actionErrorText,
  defaultSummary,
  editFormHtml,
  editIssues,
  editPatch,
  emptyHtml,
  escapeHtml,
  formValues,
  historyRowHtml,
  issueFieldErrors,
  localToday,
  messageHtml,
  pageStateHtml,
  pendingCardHtml,
  publishedRowHtml,
  rejectProblems,
  rejectSummary,
  unpublishProblem,
  FIELD_LABELS,
  EDIT_FIELDS,
} from "./admin-view.js";

const TABS = ["pending", "published", "history"];
const TOAST_MS = 8000;
const SEARCH_DELAY_MS = 350;

const main = document.getElementById("main");
const tabsNav = document.getElementById("tabs");
const toastRegion = document.getElementById("toast");
const pendingCount = document.getElementById("pending-count");

const keys = createKeyStore();
const state = {
  codes: [],
  tab: "pending",
  pending: { items: [], nextCursor: null, loaded: false, loading: false, error: null },
  published: { items: [], nextCursor: null, loaded: false, loading: false, error: null, q: "" },
  history: { items: [], nextCursor: null, loaded: false, loading: false, error: null, includeAll: false },
  cards: new Map(),
  rows: new Map(),
};
let toastTimer = null;
let searchTimer = null;

if (window.location.hostname === "staging.boardpost.app") document.getElementById("env-tag").hidden = false;

// ---------------------------------------------------------------------------------------------
// Start

async function start() {
  main.innerHTML = `<p class="loading" role="status">Loading…</p>`;
  const me = await api.whoami();
  if (!me.ok) return showPageState(me);
  document.getElementById("who-email").textContent = me.data?.email ?? "";
  document.getElementById("who").hidden = false;
  tabsNav.hidden = false;
  state.codes = Array.isArray(me.data?.rejectReasonCodes) ? me.data.rejectReasonCodes : [];
  route({ focus: false });
  // Load the queue for the count, whichever tab opened first.
  if (state.tab !== "pending") loadPending();
}

function showPageState(result) {
  tabsNav.hidden = true;
  main.innerHTML = pageStateHtml(result, { signOutUrl: SIGN_OUT_URL });
  main.querySelector("#state-title")?.focus();
}

/**
 * A sign-in or availability failure while loading a list replaces the page. During an action
 * it doesn't: the card shows the message, so nothing typed is lost.
 */
function isPageFailure(result) {
  const code = result.error?.code;
  return result.status === 401 || code === "signed_out" || code === "forbidden" || code === "admin_unconfigured" || code === "admin_unavailable";
}

function route({ focus = true } = {}) {
  const wanted = window.location.hash.replace(/^#/, "");
  state.tab = TABS.includes(wanted) ? wanted : "pending";
  for (const link of tabsNav.querySelectorAll("[data-tab]")) {
    if (link.dataset.tab === state.tab) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = `${state.tab.charAt(0).toUpperCase()}${state.tab.slice(1)} · Admin · boardpost`;
  renderTab();
  if (focus) main.querySelector("#page-title")?.focus();
  const section = state[state.tab];
  if (!section.loaded && !section.loading) load(state.tab);
}

function load(tab, opts) {
  if (tab === "pending") return loadPending(opts);
  if (tab === "published") return loadPublished(opts);
  return loadHistory(opts);
}

async function loadList(tab, call, { more = false } = {}) {
  const section = state[tab];
  section.loading = true;
  section.error = null;
  if (!more && state.tab === tab) renderTab({ keepFocus: true });
  const result = await call(more ? section.nextCursor : null);
  section.loading = false;
  if (!result.ok) {
    if (isPageFailure(result)) return showPageState(result);
    section.error = actionErrorText("load the list", result);
  } else {
    const items = Array.isArray(result.data?.items) ? result.data.items : [];
    section.items = more ? [...section.items, ...items.filter((item) => !section.items.some((old) => old.id === item.id))] : items;
    section.nextCursor = result.data?.nextCursor ?? null;
    section.loaded = true;
  }
  if (tab === "pending") updateCount();
  if (state.tab !== tab) return;
  const before = more ? section.items.length - (result.ok ? result.data?.items?.length ?? 0 : 0) : 0;
  renderTab({ keepFocus: true });
  // After "Load more", focus moves to the first new item (the button itself is gone).
  if (more && result.ok) {
    const first = main.querySelectorAll("[data-event-id], .hist tbody tr")[before];
    const target = first?.querySelector(".ev-name, .prow-name") ?? first;
    if (target) {
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus();
    }
  }
}

const loadPending = (opts) => loadList("pending", (cursor) => api.pending({ cursor }), opts);
const loadPublished = (opts) => loadList("published", (cursor) => api.published({ q: state.published.q, from: localToday(), cursor }), opts);
const loadHistory = (opts) => loadList("history", (cursor) => api.history({ includeAll: state.history.includeAll, cursor }), opts);

function updateCount() {
  const { items, nextCursor, loaded } = state.pending;
  pendingCount.hidden = !loaded;
  pendingCount.textContent = `${items.length}${nextCursor ? "+" : ""}`;
  pendingCount.dataset.zero = items.length === 0 ? "true" : "false";
}

// ---------------------------------------------------------------------------------------------
// Render

function listFooter(section) {
  if (section.loading && section.loaded) return `<p class="loading" role="status">Loading more…</p>`;
  return section.nextCursor ? `<div class="more"><button type="button" class="btn" data-action="load-more">Load more</button></div>` : "";
}

function listBody(section, build) {
  if (section.error) return messageHtml({ kind: "error", text: section.error, action: { name: "reload-list", label: "Try again" } });
  if (!section.loaded) return `<p class="loading" role="status">Loading…</p>`;
  return build();
}

function renderTab({ keepFocus = false } = {}) {
  const active = document.activeElement;
  const activeId = active && main.contains(active) ? active.id : null;
  if (state.tab === "pending") main.innerHTML = pendingTabHtml();
  else if (state.tab === "published") main.innerHTML = publishedTabHtml();
  else main.innerHTML = historyTabHtml();
  // A re-draw keeps focus on the same control (the heading, the search box, the toggle) when
  // it still exists, else on the heading; focus outside the tab content is left alone.
  if (keepFocus && activeId) (document.getElementById(activeId) ?? main.querySelector("#page-title"))?.focus();
}

function pendingTabHtml() {
  const section = state.pending;
  const n = section.items.length;
  const sub = section.loaded ? `<p>${n === 0 ? "Nothing waiting" : `${n}${section.nextCursor ? "+" : ""} ${n === 1 ? "submission" : "submissions"}, oldest first`}</p>` : "";
  return `<div class="head"><h1 id="page-title" tabindex="-1">Pending</h1>${sub}<span class="right"><button type="button" class="btn quiet" data-action="reload-list">Refresh</button></span></div>
    ${listBody(section, () =>
      n === 0
        ? emptyHtml("Nothing to review", "New submissions show up here. This page doesn't refresh by itself.", { name: "reload-list", label: "Check again" })
        : `<div class="cards">${section.items.map(cardHtml).join("")}</div>${listFooter(section)}`
    )}`;
}

function cardHtml(event) {
  const ui = state.cards.get(event.id) ?? {};
  if (ui.mode === "edit") return editFormHtml(event, ui.edit ?? {});
  return pendingCardHtml(event, { today: localToday(), codes: state.codes, ui });
}

function publishedTabHtml() {
  const section = state.published;
  const n = section.items.length;
  const sub = section.loaded ? `<p>${n}${section.nextCursor ? "+" : ""} upcoming ${n === 1 ? "event" : "events"}${section.q ? ` matching “${escapeHtml(section.q)}”` : ""}</p>` : "";
  return `<div class="head"><h1 id="page-title" tabindex="-1">Published</h1>${sub}</div>
    <form class="search" role="search" data-panel="search">
      <label class="vh" for="published-q">Search published events by name, place or id</label>
      <input id="published-q" type="search" name="q" value="${escapeHtml(section.q)}" placeholder="Search name or place" autocomplete="off">
      <button type="submit" class="btn">Search</button>
    </form>
    ${listBody(section, () =>
      n === 0
        ? emptyHtml(section.q ? "No published events match" : "No upcoming events", section.q ? "Try a different name or place." : "Published events still running today or later are listed here.")
        : `<ul class="plist">${section.items.map((event) => publishedRowHtml(event, { ui: state.rows.get(event.id) ?? {} })).join("")}</ul>${listFooter(section)}`
    )}`;
}

function historyTabHtml() {
  const section = state.history;
  return `<div class="head"><h1 id="page-title" tabindex="-1">History</h1><p>The last 50 changes, newest first</p>
      <span class="right"><label class="toggle"><input type="checkbox" id="include-all"${section.includeAll ? " checked" : ""}> Show refused calls</label></span></div>
    ${listBody(section, () =>
      section.items.length === 0
        ? emptyHtml("Nothing yet", "Approvals, rejections, edits and unpublishes show up here.")
        : `<table class="hist"><caption class="vh">Moderation history, newest first</caption>
            <thead><tr><th scope="col">When</th><th scope="col">Action</th><th scope="col">Event</th><th scope="col">Reason</th><th scope="col">Who</th></tr></thead>
            <tbody>${section.items.map((item) => historyRowHtml(item)).join("")}</tbody></table>${listFooter(section)}`
    )}`;
}

/** Re-draws one card or row in place and returns the new element. */
function redraw(id) {
  const old = main.querySelector(`[data-event-id="${CSS.escape(id)}"]`);
  if (!old) return null;
  const pendingEvent = state.pending.items.find((event) => event.id === id);
  const publishedEvent = state.published.items.find((event) => event.id === id);
  const html = old.matches(".prow") && publishedEvent
    ? publishedRowHtml(publishedEvent, { ui: state.rows.get(id) ?? {} })
    : pendingEvent ? cardHtml(pendingEvent) : null;
  if (!html) return null;
  old.insertAdjacentHTML("afterend", html);
  old.remove();
  return main.querySelector(`[data-event-id="${CSS.escape(id)}"]`);
}

/** Removes a card or row, then moves focus to the next one (or the page heading). */
function removeItem(tab, id) {
  const section = state[tab];
  section.items = section.items.filter((item) => item.id !== id);
  (tab === "pending" ? state.cards : state.rows).delete(id);
  const el = main.querySelector(`[data-event-id="${CSS.escape(id)}"]`);
  const next = el?.nextElementSibling?.matches("[data-event-id]") ? el.nextElementSibling : el?.previousElementSibling;
  if (tab === "pending") updateCount();
  if (section.items.length === 0 || !el) {
    renderTab();
    main.querySelector("#page-title")?.focus();
    return;
  }
  el.remove();
  const sub = main.querySelector(".head p");
  if (sub && tab === "pending") sub.textContent = `${section.items.length}${section.nextCursor ? "+" : ""} ${section.items.length === 1 ? "submission" : "submissions"}, oldest first`;
  (next?.querySelector(".ev-name, .prow-name") ?? main.querySelector("#page-title"))?.focus();
}

function toast(text, link) {
  clearTimeout(toastTimer);
  const linkHtml = link ? ` <a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>` : "";
  toastRegion.innerHTML = `<div class="toast"><p>${escapeHtml(text)}${linkHtml}</p><button type="button" class="toast-close" data-action="dismiss-toast" aria-label="Dismiss">×</button></div>`;
  toastTimer = setTimeout(() => {
    toastRegion.innerHTML = "";
  }, TOAST_MS);
}

// ---------------------------------------------------------------------------------------------
// Actions

function ui(id) {
  if (!state.cards.has(id)) state.cards.set(id, { mode: "view" });
  return state.cards.get(id);
}

function rowUi(id) {
  if (!state.rows.has(id)) state.rows.set(id, { mode: "view" });
  return state.rows.get(id);
}

const pendingEvent = (id) => state.pending.items.find((event) => event.id === id);

/** POST with the action's idempotency key; the key is kept only when the call may be retried. */
async function post(id, action, body) {
  const key = keys.keyFor(`${id}/${action}`, body);
  const result = await api.post(id, action, body, key);
  if (!isRetryable(result)) keys.settle(`${id}/${action}`, body);
  return result;
}

/**
 * After a failed action: the message's own button ("Try again", "Reload it") when it has one,
 * else the action's button. (One selector list would match in document order, so the action
 * button above the message would win.)
 */
function focusRetry(el, fallback) {
  (el?.querySelector(".msg button") ?? el?.querySelector(fallback))?.focus();
}

function failureMessage(verb, result, retryName) {
  const code = result.error?.code;
  let action = null;
  if (isRetryable(result)) action = { name: retryName, label: "Try again" };
  else if (code === "revision_mismatch" || code === "not_pending" || code === "not_editable") action = { name: "reload-card", label: "Reload it" };
  else if (code === "invalid_submission") action = { name: "edit", label: "Edit" };
  return { kind: "error", text: actionErrorText(verb, result), action };
}

async function approve(id) {
  const event = pendingEvent(id);
  if (!event) return;
  const card = ui(id);
  card.busy = true;
  card.message = null;
  redraw(id);
  const result = await post(id, "publish", { expectedRevision: event.revision });
  card.busy = false;
  if (result.ok) {
    removeItem("pending", id);
    toast(`Approved “${event.name}”. It's on the board.`, { href: `/?event=${encodeURIComponent(id)}`, label: "View" });
    state.published.loaded = false;
    state.history.loaded = false;
    return;
  }
  card.message = failureMessage("approve", result, "approve");
  focusRetry(redraw(id), "[data-action='approve']");
}

function openReject(id, code = null) {
  const event = pendingEvent(id);
  const card = ui(id);
  card.mode = "reject";
  card.message = null;
  card.reject = { code, summary: code ? defaultSummary(code, event) : "", note: "", touched: false, problems: {} };
  const el = redraw(id);
  if (code) el?.querySelector("[data-panel='reject'] button[type='submit']")?.focus();
  else el?.querySelector("[data-panel='reject'] input[type='radio']")?.focus();
}

function readReject(form) {
  return {
    code: form.querySelector("input[type='radio']:checked")?.value ?? null,
    summary: form.elements.summary.value,
    note: form.elements.note.value,
  };
}

async function submitReject(id, form) {
  const event = pendingEvent(id);
  const card = ui(id);
  const values = readReject(form);
  const problems = rejectProblems(values);
  card.reject = { ...card.reject, ...values, problems };
  if (Object.keys(problems).length) {
    const el = redraw(id);
    (problems.code ? el?.querySelector("input[type='radio']") : el?.querySelector("input[name='summary']"))?.focus();
    return;
  }
  card.busy = true;
  redraw(id);
  const result = await post(id, "reject", {
    expectedRevision: event.revision,
    reasonCodes: [values.code],
    publicSummary: rejectSummary(values.summary, values.note),
  });
  card.busy = false;
  if (result.ok) {
    removeItem("pending", id);
    toast(`Rejected “${event.name}”.`);
    state.history.loaded = false;
    return;
  }
  card.message = failureMessage("reject", result, "retry-reject");
  focusRetry(redraw(id), "[data-panel='reject'] button[type='submit']");
}

function openEdit(id) {
  const event = pendingEvent(id);
  const card = ui(id);
  card.mode = "edit";
  card.message = null;
  card.edit = { values: formValues(event) };
  redraw(id)?.querySelector("input[name='name']")?.focus();
}

function closePanel(id, focusAction) {
  const card = ui(id);
  card.mode = "view";
  card.edit = null;
  card.reject = null;
  redraw(id)?.querySelector(`[data-action='${focusAction}']`)?.focus();
}

function readEdit(form) {
  const values = {};
  for (const field of EDIT_FIELDS) values[field] = form.elements[field]?.value ?? "";
  return { values, reason: form.elements.reason?.value ?? "" };
}

// After a failed save: the first invalid field, else Reload on a conflict, else the banner.
function focusFirstInvalid(el) {
  (el?.querySelector("[aria-invalid='true']") ?? el?.querySelector("[data-action='reload']") ?? el?.querySelector(".banner"))?.focus();
}

async function submitEdit(id, form, andApprove) {
  const event = pendingEvent(id);
  const card = ui(id);
  const { values, reason } = readEdit(form);
  const issues = editIssues(values, event);
  if (issues.length) {
    const { fields, other } = issueFieldErrors(issues);
    const count = Object.keys(fields).length;
    card.edit = { values, reason, errors: fields, banner: { kind: "error", text: [count ? `${count === 1 ? "1 field needs" : `${count} fields need`} a fix.` : "", ...other].filter(Boolean).join(" ") } };
    focusFirstInvalid(redraw(id));
    return;
  }
  const patch = editPatch(values, event);
  if (Object.keys(patch).length === 0) {
    if (andApprove) {
      card.mode = "view";
      card.edit = null;
      return approve(id);
    }
    card.mode = "view";
    card.edit = null;
    card.message = { kind: "info", text: "Nothing changed." };
    redraw(id)?.querySelector(".ev-name")?.focus();
    return;
  }
  card.edit = { values, reason, busy: true };
  redraw(id);
  const body = { expectedRevision: event.revision, fields: patch };
  if (reason.trim()) body.reason = reason.trim();
  const result = await post(id, "edit", body);
  if (!result.ok) {
      card.edit = { values, reason, ...editFailure(result) };
    focusFirstInvalid(redraw(id));
    return;
  }
  const updated = result.data?.event ?? event;
  state.pending.items = state.pending.items.map((item) => (item.id === id ? updated : item));
  state.history.loaded = false;
  card.mode = "view";
  card.edit = null;
  const changed = (result.data?.changed ?? Object.keys(patch)).map((field) => FIELD_LABELS[field] ?? field);
  if (andApprove && updated.status === "pending") return approve(id);
  card.message = { kind: "info", text: changed.length ? `Saved: ${changed.join(", ")}. Still pending.` : "Nothing changed." };
  redraw(id)?.querySelector(".ev-name")?.focus();
}

function editFailure(result) {
  const code = result.error?.code;
  if (code === "revision_mismatch") return { conflict: true };
  if (code === "invalid_submission") {
    const issues = Array.isArray(result.error?.detail?.issues) ? result.error.detail.issues : [result.error?.message];
    const { fields, other } = issueFieldErrors(issues);
    return { errors: fields, banner: { kind: "error", text: [Object.keys(fields).length ? "Fix the marked fields." : "", ...other].filter(Boolean).join(" ") || "The server refused the edit." } };
  }
  if (code === "duplicate") {
    const names = (result.error?.detail?.duplicates ?? []).map((dup) => dup.name ?? dup.id).filter(Boolean);
    return { banner: { kind: "error", text: `Not saved: another live event has the same date and name or registration link${names.length ? ` (${names.join(", ")})` : ""}.` } };
  }
  return { banner: { kind: "error", text: actionErrorText("save", result) } };
}

/** Re-reads one event after a conflict or a stale action; drops it if it's no longer pending. */
async function reloadCard(id, { keepEditing = false } = {}) {
  const result = await api.event(id);
  if (!result.ok) {
    const card = ui(id);
    card.message = { kind: "error", text: actionErrorText("reload it", result), action: { name: "reload-card", label: "Try again" } };
    if (card.mode === "edit") card.edit = { ...card.edit, banner: { kind: "error", text: card.message.text } };
    redraw(id);
    return;
  }
  const event = result.data?.event;
  if (!event || event.status !== "pending") {
    removeItem("pending", id);
    toast(`“${event?.name ?? id}” was already handled${event?.status ? ` (now ${event.status})` : ""}.`);
    return;
  }
  state.pending.items = state.pending.items.map((item) => (item.id === id ? event : item));
  const card = ui(id);
  card.message = null;
  if (keepEditing) {
    card.edit = { values: formValues(event), banner: { kind: "info", text: `Reloaded (revision ${event.revision}). Make your edits again.` } };
    redraw(id)?.querySelector("input[name='name']")?.focus();
  } else {
    card.mode = "view";
    card.message = { kind: "info", text: `Reloaded (revision ${event.revision}).` };
    redraw(id)?.querySelector(".ev-name")?.focus();
  }
}

function openUnpublish(id) {
  const row = rowUi(id);
  row.mode = "confirm";
  row.problem = null;
  row.message = null;
  redraw(id)?.querySelector("input[name='reason']")?.focus();
}

async function submitUnpublish(id, form) {
  const event = state.published.items.find((item) => item.id === id);
  const row = rowUi(id);
  row.reason = form.elements.reason.value;
  row.problem = unpublishProblem(row.reason);
  if (row.problem) {
    redraw(id)?.querySelector("input[name='reason']")?.focus();
    return;
  }
  row.busy = true;
  redraw(id);
  const result = await post(id, "unpublish", { expectedRevision: event.revision, publicSummary: row.reason.trim() });
  row.busy = false;
  if (result.ok) {
    removeItem("published", id);
    toast(`Unpublished “${event.name}”. It's off the board.`);
    state.history.loaded = false;
    return;
  }
  const code = result.error?.code;
  row.message = {
    kind: "error",
    text: code === "not_pending" ? `Couldn't unpublish: it's no longer published. Search again to refresh.` : actionErrorText("unpublish", result),
    action: isRetryable(result) ? { name: "retry-unpublish", label: "Try again" } : null,
  };
  focusRetry(redraw(id), "button[type='submit']");
}

// ---------------------------------------------------------------------------------------------
// Events

main.addEventListener("click", (e) => {
  const button = e.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const item = button.closest("[data-event-id]");
  const id = item?.dataset.eventId;
  const action = button.dataset.action;
  if (action === "retry-page") return start();
  if (action === "reload-list") return load(state.tab);
  if (action === "load-more") return load(state.tab, { more: true });
  if (!id) return;
  if (item.matches(".prow")) {
    if (action === "unpublish") return openUnpublish(id);
    if (action === "cancel") {
      rowUi(id).mode = "view";
      return redraw(id)?.querySelector("[data-action='unpublish']")?.focus();
    }
    if (action === "retry-unpublish") return submitUnpublish(id, item.querySelector("form[data-panel='unpublish']") ?? fakeForm(rowUi(id).reason));
    return;
  }
  if (action === "approve") return approve(id);
  if (action === "edit") return openEdit(id);
  if (action === "reject") return openReject(id);
  if (action === "reject-duplicate") return openReject(id, "duplicate");
  if (action === "retry-reject") return submitReject(id, item.querySelector("form[data-panel='reject']"));
  if (action === "reload") return reloadCard(id, { keepEditing: true });
  if (action === "reload-card") return reloadCard(id);
  if (action === "cancel") return closePanel(id, ui(id).mode === "edit" ? "edit" : "reject");
});

// A retry after the confirm panel closed re-sends the same reason (and so the same key).
function fakeForm(reason) {
  return { elements: { reason: { value: reason ?? "" } } };
}

main.addEventListener("submit", (e) => {
  const form = e.target;
  e.preventDefault();
  const id = form.closest("[data-event-id]")?.dataset.eventId;
  const panel = form.dataset.panel;
  if (panel === "search") {
    clearTimeout(searchTimer);
    state.published.q = form.elements.q.value.trim();
    state.rows.clear();
    return loadPublished();
  }
  if (!id) return;
  if (panel === "reject") return submitReject(id, form);
  if (panel === "edit") return submitEdit(id, form, e.submitter?.dataset.submit === "approve");
  if (panel === "unpublish") return submitUnpublish(id, form);
});

main.addEventListener("change", (e) => {
  const input = e.target;
  if (input.id === "include-all") {
    state.history.includeAll = input.checked;
    state.history.loaded = false;
    loadHistory().then(() => document.getElementById("include-all")?.focus());
    return;
  }
  const form = input.closest("form[data-panel='reject']");
  if (form && input.type === "radio") {
    const id = form.closest("[data-event-id]").dataset.eventId;
    const card = ui(id);
    card.reject.code = input.value;
    if (!card.reject.touched) form.elements.summary.value = defaultSummary(input.value, pendingEvent(id));
  }
});

main.addEventListener("input", (e) => {
  const input = e.target;
  if (input.name === "summary" && input.closest("form[data-panel='reject']")) {
    ui(input.closest("[data-event-id]").dataset.eventId).reject.touched = true;
  }
  if (input.id === "published-q") {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = input.value.trim();
      if (q === state.published.q) return;
      state.published.q = q;
      state.rows.clear();
      loadPublished({ more: false }).then(() => {
        const box = document.getElementById("published-q");
        if (box) {
          box.focus();
          box.setSelectionRange(box.value.length, box.value.length);
        }
      });
    }, SEARCH_DELAY_MS);
  }
});

main.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const form = e.target.closest?.("form[data-panel]");
  if (!form || form.dataset.panel === "search") return;
  form.querySelector("[data-action='cancel']:not([disabled])")?.click();
});

toastRegion.addEventListener("click", (e) => {
  if (e.target.closest("[data-action='dismiss-toast']")) {
    clearTimeout(toastTimer);
    toastRegion.innerHTML = "";
  }
});

window.addEventListener("hashchange", () => route());

start();

/**
 * The admin queue page (/admin): rules and markup, no DOM. public/admin/admin.js wires it up.
 * Shapes are the admin API's (docs/api/openapi.yaml): PendingEvent for the queue, the Published
 * tab and edit results; history items from GET /api/admin/history.
 *
 * Pure, so it is unit-tested with node:test (test/admin-page.test.js).
 */

import { categoryKey, eventDatesText } from "../event-display.js";
import { dateFieldErrors } from "../form-errors.js";
import { CATEGORIES } from "../lib/categories.js";
import { hasNoEndDate } from "../lib/end-date.js";
import { DATE_ISSUES, submissionIssues } from "../lib/validate-submission.js";

/** The editable fields, in the public form's order (the edit endpoint takes the same names). */
export const EDIT_FIELDS = Object.freeze([
  "name",
  "eventDate",
  "endDate",
  "registrationDeadline",
  "cost",
  "category",
  "location",
  "registrationUrl",
  "moreInfoUrl",
  "description",
]);

export const FIELD_LABELS = Object.freeze({
  name: "Event name",
  eventDate: "Event date",
  endDate: "End date",
  registrationDeadline: "Register by",
  cost: "Cost",
  category: "Category",
  location: "Location",
  registrationUrl: "Registration link",
  moreInfoUrl: "More info link",
  description: "Description",
});

const OPTIONAL_FIELDS = new Set(["endDate", "location", "registrationUrl", "moreInfoUrl", "description"]);
const DATE_FIELDS = new Set(["eventDate", "endDate", "registrationDeadline"]);
const MAX_LENGTH = { name: 120, cost: 40, location: 80, description: 600 };

/** Reject summaries are 1 to 280 characters (publicSummary); so are unpublish reasons. */
export const MAX_SUMMARY_CHARS = 280;
export const MAX_EDIT_REASON_CHARS = 280;

/** Reason-code labels. Codes come from GET /api/admin/whoami; an unknown one is shown as is. */
const REASON_LABELS = Object.freeze({
  spam: "Spam",
  off_topic: "Off topic",
  inappropriate: "Inappropriate",
  profanity: "Profanity",
  duplicate: "Duplicate",
  other: "Other",
});

// The pre-filled summary for each code; the moderator can change it before rejecting.
const REASON_SUMMARIES = Object.freeze({
  spam: "Spam, not an event.",
  off_topic: "Not an event for this board.",
  inappropriate: "Inappropriate content.",
  profanity: "Contains profanity.",
  duplicate: "Already on the board.",
  other: "Not posted.",
});

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const shortFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const longFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "Apr 1" for a YYYY-MM-DD date. */
export function shortDate(iso) {
  return shortFmt.format(new Date(`${iso}T00:00:00Z`));
}

/** "Sat, Dec 12, 2026" for a YYYY-MM-DD date. */
export function longDate(iso) {
  return longFmt.format(new Date(`${iso}T00:00:00Z`));
}

/** "Jan 1, 10:48 AM" for an ISO timestamp, in the viewer's time zone unless one is given. */
export function stamp(isoTime, { timeZone } = {}) {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone });
}

/** The viewer's local date as YYYY-MM-DD. */
export function localToday(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function reasonLabel(code) {
  if (REASON_LABELS[code]) return REASON_LABELS[code];
  const text = String(code).replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The codes to offer in the reject picker, in the API's order. `not_cycling` is a deprecated
 * alias of `off_topic` (stored as off_topic), so it is left out when off_topic is offered.
 */
export function pickerCodes(codes) {
  const list = Array.isArray(codes) ? codes.filter((code) => typeof code === "string" && code) : [];
  const unique = [...new Set(list)];
  return unique.includes("off_topic") ? unique.filter((code) => code !== "not_cycling") : unique;
}

/** The pre-filled summary for a reject code. For a duplicate it names the event already live. */
export function defaultSummary(code, event) {
  if (code === "duplicate") {
    const other = (event?.duplicates ?? [])[0];
    if (other?.name) return `Already on the board as “${other.name}”.`;
  }
  return REASON_SUMMARIES[code] ?? `${reasonLabel(code)}.`;
}

/** The publicSummary sent with a reject: the summary, then the note if there is one. */
export function rejectSummary(summary, note) {
  return [summary, note].map((part) => (typeof part === "string" ? part.trim() : "")).filter(Boolean).join(" ");
}

/** Problems with a reject before it is sent, as { field: message }. */
export function rejectProblems({ code, summary, note }) {
  const problems = {};
  if (!code) problems.code = "Choose a reason.";
  const text = rejectSummary(summary, note);
  if (!text) problems.summary = "Write a short summary.";
  else if (text.length > MAX_SUMMARY_CHARS) problems.summary = `The summary and note together must be ${MAX_SUMMARY_CHARS} characters or fewer (now ${text.length}).`;
  return problems;
}

/** Problems with an unpublish reason before it is sent. */
export function unpublishProblem(reason) {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (!text) return "Give a short reason.";
  if (text.length > MAX_SUMMARY_CHARS) return `The reason must be ${MAX_SUMMARY_CHARS} characters or fewer.`;
  return null;
}

/** Exact duplicates (same date and name or registration link): the server refuses to publish. */
export function exactDuplicates(event) {
  return (event?.duplicates ?? []).filter((dup) => dup.match === "name" || dup.match === "url");
}

/**
 * Notes shown above a card's event, most important first: exact duplicates, near duplicates,
 * date problems, then the review bot's outcome (only when the event was flagged).
 * @returns {{ kind: "dup" | "near" | "date" | "bot", text: string }[]}
 */
export function cardNotes(event, today) {
  const notes = [];
  for (const dup of event.duplicates ?? []) {
    const what = dup.match === "name" ? "the same name" : dup.match === "url" ? "the same registration link" : "a similar name";
    const other = dup.name ? `“${dup.name}”` : dup.id;
    const status = dup.status === "published" ? "on the board" : "also pending";
    const blocked = dup.match === "near" ? "" : " Approve is blocked until one is rejected or edited.";
    notes.push({ kind: dup.match === "near" ? "near" : "dup", text: `Same date and ${what} as ${other} (${status}).${blocked}` });
  }
  if (typeof event.eventDate === "string" && event.eventDate < today) {
    notes.push({ kind: "date", text: `The event date (${longDate(event.eventDate)}) is in the past.` });
  }
  if (event.registrationDeadline && event.eventDate && event.registrationDeadline > event.eventDate) {
    notes.push({ kind: "date", text: `Register by (${shortDate(event.registrationDeadline)}) is after the event date.` });
  }
  if (event.flag) {
    const summary = botSummary(event.flag);
    const lead = event.flag.decision === "would_auto_post" ? "The review bot would post it." : "The review bot wants a human to look.";
    notes.push({ kind: "bot", text: summary ? `${lead} ${summary}` : lead });
  }
  return notes;
}

function botSummary(flag) {
  const payload = flag?.payload;
  if (!payload || typeof payload !== "object") return "";
  for (const key of ["summary", "publicSummary", "reason"]) {
    if (typeof payload[key] === "string" && payload[key].trim()) return payload[key].trim().slice(0, 280);
  }
  return "";
}

// ---------------------------------------------------------------------------------------------
// Edit

/** The form's starting values for an event: every field as a string. */
export function formValues(event) {
  const values = {};
  for (const field of EDIT_FIELDS) values[field] = event?.[field] == null ? "" : String(event[field]);
  return values;
}

const same = (a, b) => (a == null ? "" : String(a).trim()) === (b == null ? "" : String(b).trim());

/**
 * The edit patch: only the fields that changed, trimmed. A cleared optional field is null.
 * @returns {Record<string, string | null>}
 */
export function editPatch(values, event) {
  const patch = {};
  for (const field of EDIT_FIELDS) {
    if (!(field in values) || same(values[field], event?.[field])) continue;
    const text = String(values[field] ?? "").trim();
    patch[field] = text === "" && OPTIONAL_FIELDS.has(field) ? null : text;
  }
  return patch;
}

/**
 * The problems the server would report for the edited event, as the server words them:
 * submissionIssues on the merged event, plus register-by on or before the event date when
 * either date changed (worker/admin/edit.js). The past-date rule is for new submissions only.
 */
export function editIssues(values, event) {
  const merged = { ...event };
  for (const field of EDIT_FIELDS) {
    if (!(field in values)) continue;
    const text = String(values[field] ?? "").trim();
    merged[field] = text === "" && OPTIONAL_FIELDS.has(field) ? null : text;
  }
  if (hasNoEndDate(merged.endDate)) merged.endDate = null;
  const issues = submissionIssues(merged);
  const datesChanged = !same(merged.eventDate, event?.eventDate) || !same(merged.registrationDeadline, event?.registrationDeadline);
  if (datesChanged && merged.registrationDeadline > merged.eventDate && !issues.some((i) => /YYYY-MM-DD/.test(i))) {
    issues.push(DATE_ISSUES.deadlineAfterEvent);
  }
  return issues;
}

/**
 * Issues (client-side or the server's 422 detail.issues) mapped to fields. The date rules keep
 * their own wording; the generic ones ("name is required") name the field's label instead.
 * @returns {{ fields: Record<string, string>, other: string[] }}
 */
export function issueFieldErrors(issues) {
  const list = Array.isArray(issues) ? issues.filter((issue) => typeof issue === "string") : [];
  const fields = { ...dateFieldErrors(list) };
  const other = [];
  const known = new Set(Object.values(DATE_ISSUES));
  for (const issue of list) {
    if (known.has(issue)) continue;
    const field = EDIT_FIELDS.find((name) => issue.startsWith(`${name} `));
    if (!field) {
      other.push(issue);
      continue;
    }
    if (fields[field]) continue;
    const rest = issue.slice(field.length + 1);
    fields[field] = `${FIELD_LABELS[field]} ${rest.replace(/^must be YYYY-MM-DD$/, "must be a date")}.`.replace(/\.\.$/, ".");
  }
  return { fields, other };
}

// ---------------------------------------------------------------------------------------------
// Markup

const vh = (text) => `<span class="vh">${escapeHtml(text)}</span>`;
const domId = (prefix, id) => `${prefix}-${String(id).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
export { domId };

function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function linkHtml(url, label, name) {
  if (!url) return "";
  return `<a href="${escapeHtml(url)}" rel="noopener noreferrer nofollow" target="_blank">${label}${vh(`: ${name}`)}</a> <span class="host">${escapeHtml(hostOf(url))}</span>`;
}

export function categoryHtml(category) {
  return `<span class="cat"><span class="swatch" data-category="${escapeHtml(categoryKey(category))}" aria-hidden="true"></span>${escapeHtml(category)}</span>`;
}

/** The event drawn like its board row: dates, register-by, name, category, place, cost, description, links. */
export function eventRowHtml(event, { headingId } = {}) {
  const links = [linkHtml(event.registrationUrl, "Register", event.name), linkHtml(event.moreInfoUrl, "More info", event.name)].filter(Boolean);
  const place = event.location ? escapeHtml(event.location) : `<span class="none">No place given</span>`;
  return `<div class="ev">
    <p class="ev-when">${escapeHtml(eventDatesText(event, { year: true }))}<span>Register by ${escapeHtml(shortDate(event.registrationDeadline))}</span></p>
    <div class="ev-main">
      <h2 class="ev-name" id="${headingId}" tabindex="-1">${escapeHtml(event.name)}</h2>
      <p class="ev-facts">${categoryHtml(event.category)}<span>${place}</span><span class="cost">${escapeHtml(event.cost)}</span></p>
      ${event.description ? `<p class="ev-desc">${escapeHtml(event.description)}</p>` : ""}
      <p class="ev-links">${links.length ? links.join("") : `<span class="none">No links given</span>`}</p>
    </div>
  </div>`;
}

const NOTE_TAGS = { dup: "Duplicate", near: "Maybe duplicate", date: "Date", bot: "Bot" };

function notesHtml(notes) {
  if (!notes.length) return "";
  return `<ul class="notes">${notes.map((note) => `<li class="note" data-kind="${note.kind}"><span class="tag">${NOTE_TAGS[note.kind]}</span><span>${escapeHtml(note.text)}</span></li>`).join("")}</ul>`;
}

function metaHtml(event, { timeZone } = {}) {
  const parts = [`<span>Submitted <b>${escapeHtml(stamp(event.submittedAt, { timeZone }))}</b></span>`];
  if (event.updatedAt && event.updatedAt !== event.submittedAt) parts.push(`<span>Changed ${escapeHtml(stamp(event.updatedAt, { timeZone }))}</span>`);
  parts.push(`<span>Revision ${escapeHtml(event.revision)}</span>`);
  if (event.githubIssueNumber) parts.push(`<span>Issue #${escapeHtml(event.githubIssueNumber)}</span>`);
  parts.push(`<span class="id">${escapeHtml(event.id)}</span>`);
  return `<p class="meta">${parts.join("")}</p>`;
}

/**
 * A pending card. `ui` is the card's state: { mode: "view" | "reject", busy, message,
 * reject: { code, summary, note, problems } }.
 */
export function pendingCardHtml(event, { today, codes = [], ui = {}, timeZone } = {}) {
  const headingId = domId("name", event.id);
  const blocked = exactDuplicates(event).length > 0;
  const canDuplicate = (event.duplicates ?? []).length > 0 && pickerCodes(codes).includes("duplicate");
  const busy = ui.busy ? " disabled" : "";
  const name = event.name;
  const actions = ui.mode === "reject"
    ? ""
    : `<div class="actions">
        <button type="button" class="btn primary" data-action="approve"${blocked ? ' disabled aria-describedby="' + domId("blocked", event.id) + '"' : busy}>Approve${vh(` ${name}`)}</button>
        <button type="button" class="btn" data-action="edit"${busy}>Edit${vh(` ${name}`)}</button>
        <button type="button" class="btn danger" data-action="reject"${busy}>Reject${vh(` ${name}`)}</button>
        ${canDuplicate ? `<button type="button" class="btn danger quiet-danger" data-action="reject-duplicate"${busy}>Reject as duplicate${vh(` ${name}`)}</button>` : ""}
      </div>`;
  return `<article class="card" data-event-id="${escapeHtml(event.id)}" aria-labelledby="${headingId}"${ui.busy ? ' aria-busy="true"' : ""}>
    ${metaHtml(event, { timeZone })}
    <div class="card-body">
      ${notesHtml(cardNotes(event, today))}
      ${blocked ? `<p class="vh" id="${domId("blocked", event.id)}">Approve is blocked: an exact duplicate is live.</p>` : ""}
      ${eventRowHtml(event, { headingId })}
      ${actions}
      ${ui.message ? messageHtml(ui.message) : ""}
      ${ui.mode === "reject" ? rejectPanelHtml(event, { codes, state: ui.reject ?? {}, busy: ui.busy }) : ""}
    </div>
  </article>`;
}

/** An inline message on a card or row: { kind: "error" | "info", text, action?: { name, label } }. */
export function messageHtml(message) {
  const action = message.action ? ` <button type="button" class="btn small" data-action="${escapeHtml(message.action.name)}">${escapeHtml(message.action.label)}</button>` : "";
  return `<p class="msg" data-kind="${message.kind === "info" ? "info" : "error"}" role="${message.kind === "info" ? "status" : "alert"}">${escapeHtml(message.text)}${action}</p>`;
}

export function rejectPanelHtml(event, { codes = [], state = {}, busy = false } = {}) {
  const base = domId("reject", event.id);
  const problems = state.problems ?? {};
  const options = pickerCodes(codes)
    .map((code) => `<label class="chip"><input type="radio" name="${base}-code" value="${escapeHtml(code)}"${state.code === code ? " checked" : ""}> ${escapeHtml(reasonLabel(code))}</label>`)
    .join("");
  const describe = (field, hint) => [hint, problems[field] ? `${base}-${field}-error` : ""].filter(Boolean).join(" ");
  return `<form class="panel" data-panel="reject" novalidate aria-labelledby="${base}-title">
    <h3 id="${base}-title">Reject “${escapeHtml(event.name)}”?</h3>
    <fieldset class="chips"${problems.code ? ` aria-describedby="${base}-code-error"` : ""}>
      <legend>Reason</legend>
      ${options}
    </fieldset>
    ${problems.code ? `<p class="err" id="${base}-code-error">${escapeHtml(problems.code)}</p>` : ""}
    <div class="f">
      <label for="${base}-summary">Summary <em>(kept in History; nobody is emailed)</em></label>
      <input id="${base}-summary" name="summary" maxlength="${MAX_SUMMARY_CHARS}" value="${escapeHtml(state.summary ?? "")}"${problems.summary ? ` aria-describedby="${describe("summary", "")}" aria-invalid="true"` : ""}>
      ${problems.summary ? `<p class="err" id="${base}-summary-error">${escapeHtml(problems.summary)}</p>` : ""}
    </div>
    <div class="f">
      <label for="${base}-note">Note <em>(optional, added after the summary)</em></label>
      <input id="${base}-note" name="note" maxlength="${MAX_SUMMARY_CHARS}" value="${escapeHtml(state.note ?? "")}">
    </div>
    <div class="btns">
      <button type="submit" class="btn danger solid"${busy ? " disabled" : ""}>Reject</button>
      <button type="button" class="btn" data-action="cancel"${busy ? " disabled" : ""}>Cancel</button>
    </div>
  </form>`;
}

/**
 * The inline edit form. `state`: { values, errors: { field: message }, banner: { kind, text },
 * conflict, busy, reason }.
 */
export function editFormHtml(event, state = {}, { timeZone } = {}) {
  const values = state.values ?? formValues(event);
  const errors = state.errors ?? {};
  const base = domId("edit", event.id);
  const locked = state.busy || state.conflict;
  const span = { name: "full", eventDate: "third", endDate: "third", registrationDeadline: "third", cost: "third", category: "third", location: "third", registrationUrl: "half", moreInfoUrl: "half", description: "full" };
  const fields = EDIT_FIELDS.map((field) => {
    const id = `${base}-${field}`;
    const value = values[field] ?? "";
    const changed = !same(value, event[field]);
    const error = errors[field];
    const describedBy = [error ? `${id}-error` : "", changed ? `${id}-was` : ""].filter(Boolean).join(" ");
    const attrs = `id="${id}" name="${field}"${describedBy ? ` aria-describedby="${describedBy}"` : ""}${error ? ' aria-invalid="true"' : ""}`;
    let control;
    if (field === "category") {
      const options = CATEGORIES.includes(value) || !value ? CATEGORIES : [value, ...CATEGORIES];
      control = `<select ${attrs}>${options.map((c) => `<option${c === value ? " selected" : ""}>${escapeHtml(c)}</option>`).join("")}</select>`;
    } else if (field === "description") {
      control = `<textarea ${attrs} maxlength="${MAX_LENGTH.description}" rows="3">${escapeHtml(value)}</textarea>`;
    } else {
      const type = DATE_FIELDS.has(field) ? "date" : field.endsWith("Url") ? "url" : "text";
      const max = MAX_LENGTH[field] ? ` maxlength="${MAX_LENGTH[field]}"` : "";
      control = `<input ${attrs} type="${type}"${max} value="${escapeHtml(value)}"${field.endsWith("Url") ? ' placeholder="https://"' : ""}>`;
    }
    const was = changed ? `<span class="was" id="${id}-was">Was: <s>${escapeHtml(event[field] ? (DATE_FIELDS.has(field) ? shortDate(event[field]) + ", " + event[field].slice(0, 4) : event[field]) : "blank")}</s></span>` : "";
    const phoneHalf = ["eventDate", "endDate", "cost", "category"].includes(field) ? ' data-phone="half"' : "";
    return `<div class="f" data-span="${span[field]}"${phoneHalf}${changed ? " data-changed" : ""}${error ? " data-invalid" : ""}>
      <label for="${id}">${FIELD_LABELS[field]}${OPTIONAL_FIELDS.has(field) ? " <em>(optional)</em>" : ""}</label>
      ${control}
      ${error ? `<p class="err" id="${id}-error">${escapeHtml(error)}</p>` : ""}
      ${was}
    </div>`;
  }).join("");
  const banner = state.conflict
    ? `<div class="banner" data-kind="conflict" role="alert"><p><b>Someone else changed this submission</b> since you opened it. Your edits weren't saved; copy anything you need, then reload it.</p><button type="button" class="btn dark" data-action="reload">Reload it</button></div>`
    : state.banner
      ? `<div class="banner" data-kind="${escapeHtml(state.banner.kind ?? "error")}" role="alert" tabindex="-1"><p>${escapeHtml(state.banner.text)}</p></div>`
      : "";
  const approve = state.approve === false ? "" : `<button type="submit" class="btn primary" data-submit="approve"${locked ? " disabled" : ""}>Save &amp; approve</button>`;
  return `<article class="card is-editing" data-event-id="${escapeHtml(event.id)}" aria-labelledby="${base}-title"${state.busy ? ' aria-busy="true"' : ""}>
    ${metaHtml(event, { timeZone })}
    <form class="edit" data-panel="edit" novalidate>
      <h2 class="vh" id="${base}-title" tabindex="-1">Edit ${escapeHtml(event.name)}</h2>
      ${banner}
      <div class="grid">${fields}
        <div class="f" data-span="full">
          <label for="${base}-reason">Reason for the edit <em>(optional, kept in History)</em></label>
          <input id="${base}-reason" name="reason" maxlength="${MAX_EDIT_REASON_CHARS}" value="${escapeHtml(state.reason ?? "")}">
        </div>
      </div>
      <div class="btns">
        ${approve}
        <button type="submit" class="btn" data-submit="save"${locked ? " disabled" : ""}>Save</button>
        <span class="sp"></span>
        <button type="button" class="btn quiet" data-action="cancel"${state.busy ? " disabled" : ""}>Cancel</button>
      </div>
    </form>
  </article>`;
}

/** A Published row. `ui`: { mode: "view" | "confirm", reason, problem, busy, message }. */
export function publishedRowHtml(event, { ui = {}, origin = "" } = {}) {
  const base = domId("pub", event.id);
  const confirm = ui.mode === "confirm";
  const confirmHtml = confirm
    ? `<form class="confirm" data-panel="unpublish" novalidate aria-labelledby="${base}-q">
        <p id="${base}-q"><b>Take “${escapeHtml(event.name)}” off the board?</b> It leaves the board and calendar feeds right away. It isn't deleted.</p>
        <div class="f">
          <label for="${base}-reason">Reason <em>(required, kept in History)</em></label>
          <input id="${base}-reason" name="reason" maxlength="${MAX_SUMMARY_CHARS}" value="${escapeHtml(ui.reason ?? "")}"${ui.problem ? ` aria-invalid="true" aria-describedby="${base}-reason-error"` : ""}>
          ${ui.problem ? `<p class="err" id="${base}-reason-error">${escapeHtml(ui.problem)}</p>` : ""}
        </div>
        <div class="btns">
          <button type="submit" class="btn danger solid"${ui.busy ? " disabled" : ""}>Unpublish</button>
          <button type="button" class="btn" data-action="cancel"${ui.busy ? " disabled" : ""}>Keep it</button>
        </div>
      </form>`
    : "";
  return `<li class="prow${confirm ? " is-confirm" : ""}" data-event-id="${escapeHtml(event.id)}"${ui.busy ? ' aria-busy="true"' : ""}>
    <span class="prow-when">${escapeHtml(eventDatesText(event, { year: true }))}</span>
    <span class="prow-main"><span class="prow-name" id="${base}-name" tabindex="-1">${escapeHtml(event.name)}</span>
      <span class="prow-sub">${categoryHtml(event.category)}${event.location ? `<span>${escapeHtml(event.location)}</span>` : ""}<span>${escapeHtml(event.cost)}</span><a href="${escapeHtml(`${origin}/?event=${encodeURIComponent(event.id)}`)}">On the board${vh(`: ${event.name}`)}</a></span>
    </span>
    ${confirm ? "" : `<button type="button" class="btn danger" data-action="unpublish"${ui.busy ? " disabled" : ""}>Unpublish${vh(` ${event.name}`)}</button>`}
    ${ui.message ? messageHtml(ui.message) : ""}
    ${confirmHtml}
  </li>`;
}

/** Who did it, in words. */
export function actorLabel(actor) {
  if (typeof actor !== "string" || !actor) return "Unknown";
  if (actor === "admin:owner") return "API token (owner)";
  if (actor === "admin:restore") return "Restore";
  if (actor.startsWith("bot:")) return "Review bot";
  if (actor.startsWith("admin:")) return actor.slice("admin:".length);
  if (actor === "unauthenticated") return "Not signed in";
  return actor;
}

const ACTION_LABELS = { publish: "Publish", reject: "Reject", unpublish: "Unpublish", edit: "Edit", flag: "Flag", list_pending: "List", restore: "Restore" };

function changeValue(field, value) {
  if (value == null || value === "") return "blank";
  if (DATE_FIELDS.has(field) && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `${shortDate(value)}, ${value.slice(0, 4)}`;
  return String(value);
}

/** True when a history item records a refused or failed call (only listed with include=all). */
export function isRefused(item) {
  return Boolean(item.errorCode) || (typeof item.status === "number" && (item.status < 200 || item.status > 299));
}

export function historyRowHtml(item, { timeZone } = {}) {
  const refused = isRefused(item);
  const action = ACTION_LABELS[item.action] ?? reasonLabel(item.action ?? "action");
  const changes = item.changes && typeof item.changes === "object"
    ? `<ul class="chg">${Object.entries(item.changes).map(([field, change]) => `<li><b>${escapeHtml(FIELD_LABELS[field] ?? field)}</b>: <s>${escapeHtml(changeValue(field, change?.from))}</s> → ${escapeHtml(changeValue(field, change?.to))}</li>`).join("")}</ul>`
    : "";
  const reasons = Array.isArray(item.reasonCodes) && item.reasonCodes.length ? `${item.reasonCodes.map(reasonLabel).join(", ")}: ` : "";
  const why = [item.summary ? `${reasons}${item.summary}` : reasons.replace(/: $/, ""), refused ? `Refused${item.status ? ` (${item.status}${item.errorCode ? ` ${item.errorCode}` : ""})` : item.errorCode ? ` (${item.errorCode})` : ""}` : ""].filter(Boolean);
  return `<tr${refused ? ' data-refused=""' : ""}>
    <td class="h-when"><time datetime="${escapeHtml(item.at)}">${escapeHtml(stamp(item.at, { timeZone }))}</time></td>
    <td class="h-act"><span class="act" data-action="${refused ? "refused" : escapeHtml(item.action)}">${escapeHtml(action)}${refused ? " refused" : ""}</span></td>
    <td class="h-ev"><span class="h-name">${escapeHtml(item.eventName ?? item.eventId ?? "—")}</span>${changes}</td>
    <td class="h-why">${why.map((text) => `<span>${escapeHtml(text)}</span>`).join("")}</td>
    <td class="h-who">${escapeHtml(actorLabel(item.actor))}</td>
  </tr>`;
}

/** The whole-page state for a failed sign-in check or an unreachable admin API. */
export function pageStateHtml({ status, error } = {}, { signOutUrl = "/cdn-cgi/access/logout" } = {}) {
  const code = error?.code ?? (status ? `http_${status}` : "network");
  let title;
  let text;
  let buttons;
  if (status === 401 || code === "signed_out") {
    title = "Your sign-in has expired";
    text = "Sign in again to keep working.";
    buttons = `<a class="btn dark" href="/admin">Sign in again</a>`;
  } else if (code === "admin_unconfigured") {
    title = "The admin sign-in isn't set up";
    text = "Cloudflare Access isn't configured for this site yet, so nobody can use the admin area.";
    buttons = `<a class="btn" href="/">Go to the board</a>`;
  } else if (status === 403) {
    title = "This account can't use the admin area";
    text = "You're signed in with an email that isn't on the admin list. Sign out and use another one.";
    buttons = `<a class="btn" href="${escapeHtml(signOutUrl)}">Sign out</a><a class="btn quiet" href="/">Go to the board</a>`;
  } else {
    title = "The admin area can't be reached right now";
    text = "Nothing was changed. Try again in a moment.";
    buttons = `<button type="button" class="btn dark" data-action="retry-page">Try again</button>`;
  }
  return `<section class="state" role="alert" aria-labelledby="state-title">
    <p class="code">${escapeHtml(status ? `${status} ${code}` : code)}</p>
    <h1 id="state-title" tabindex="-1">${escapeHtml(title)}</h1>
    <p>${escapeHtml(text)}</p>
    <div class="btns">${buttons}</div>
  </section>`;
}

export function emptyHtml(title, text, action) {
  return `<div class="empty"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p>${action ? `<button type="button" class="btn" data-action="${escapeHtml(action.name)}">${escapeHtml(action.label)}</button>` : ""}</div>`;
}

/** A short message for a failed action, from the API's error body. */
export function actionErrorText(verb, result) {
  const code = result?.error?.code;
  const status = result?.status;
  if (status === 0 || code === "network") return `Couldn't ${verb}: the server couldn't be reached. Try again.`;
  if (code === "signed_out" || status === 401) return `Couldn't ${verb}: your sign-in has expired. Reload the page to sign in again.`;
  if (code === "not_pending" || code === "not_editable") {
    const now = result.error?.state?.status;
    return `Couldn't ${verb}: this was already handled${now ? ` (now ${now})` : ""}. Refresh the list.`;
  }
  if (code === "revision_mismatch") return `Couldn't ${verb}: it changed since the list loaded. Refresh the list and check it again.`;
  if (code === "duplicate") return `Couldn't ${verb}: an exact duplicate is already live.`;
  if (code === "rate_limited") return `Couldn't ${verb}: too many requests. Wait ${result.retryAfter ?? 60} seconds, then try again.`;
  if (code === "invalid_submission") return `Couldn't ${verb}: ${result.error?.message ?? "a field needs fixing."} Edit it first.`;
  if (status === 403) return `Couldn't ${verb}: ${result.error?.message ?? "this account isn't allowed to."}`;
  if (status >= 500) return `Couldn't ${verb}: the server had a problem. Nothing was changed. Try again.`;
  return `Couldn't ${verb}: ${result?.error?.message ?? "something went wrong."}`;
}

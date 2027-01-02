// Admin queue PR 3: the /admin page (public/admin.html, public/admin/*). The rules and markup
// are pure (admin-view.js) and the API client takes an injectable fetch (admin-api.js).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adminFetch, api, createKeyStore, isRetryable, SIGN_OUT_URL } from "../public/admin/admin-api.js";
import {
  EDIT_FIELDS,
  actionErrorText,
  actorLabel,
  cardNotes,
  defaultSummary,
  editFormHtml,
  editIssues,
  editPatch,
  eventRowHtml,
  exactDuplicates,
  formValues,
  historyRowHtml,
  isRefused,
  issueFieldErrors,
  pageStateHtml,
  pendingCardHtml,
  pickerCodes,
  publishedRowHtml,
  rejectPanelHtml,
  rejectProblems,
  rejectSummary,
  unpublishProblem,
} from "../public/admin/admin-view.js";
import { DATE_ISSUES } from "../public/lib/validate-submission.js";
import { isAdminPagePath } from "../worker/admin/index.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const read = (file) => readFileSync(path.join(publicDir, file), "utf8");
const today = "2027-01-01";

const event = (over = {}) => ({
  id: "evt-spring-classic",
  name: "Spring Classic",
  eventDate: "2027-04-17",
  endDate: "2027-04-18",
  registrationDeadline: "2027-04-01",
  cost: "$60",
  category: "Road",
  location: "Iowa City, IA",
  registrationUrl: "https://example.com/register",
  moreInfoUrl: null,
  description: "Two days of racing.",
  board: "events",
  status: "pending",
  revision: 2,
  submittedAt: "2027-01-01T15:12:00Z",
  updatedAt: "2027-01-01T15:12:00Z",
  flag: null,
  githubIssueNumber: 12,
  duplicates: [],
  ...over,
});

describe("admin page: files and the CSP", () => {
  const files = ["admin.html", ...readdirSync(path.join(publicDir, "admin")).map((name) => `admin/${name}`)];

  it("is served behind the Access check (every file is an admin page path)", () => {
    for (const file of files) assert.ok(isAdminPagePath(`/${file}`), file);
    assert.ok(isAdminPagePath("/admin"));
  });

  it("needs nothing the CSP blocks: no inline scripts, handlers, style attributes or eval", () => {
    const html = read("admin.html");
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) assert.match(tag, /\bsrc=/, "inline <script>");
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "inline handler");
    assert.doesNotMatch(html, /\sstyle\s*=/i, "style attribute");
    assert.doesNotMatch(html, /(?:src|href)="https?:\/\//, "loads from another origin");
    for (const file of files.filter((name) => name.endsWith(".js"))) {
      const js = read(file);
      assert.doesNotMatch(js, /\bstyle\s*=\s*\\?["']/, `${file}: style attribute in generated HTML`);
      assert.doesNotMatch(js, /\beval\(|new Function\(/, `${file}: eval`);
      assert.doesNotMatch(js, /\b(?:window\.)?(?:alert|confirm|prompt)\(/, `${file}: browser dialog`);
      assert.doesNotMatch(js, /\son[a-z]+=\\?["']/, `${file}: inline handler in generated HTML`);
    }
  });

  it("is noindex and has a sign-out link to Cloudflare Access", () => {
    const html = read("admin.html");
    assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
    assert.match(html, /href="\/cdn-cgi\/access\/logout"/);
    assert.equal(SIGN_OUT_URL, "/cdn-cgi/access/logout");
    assert.match(html, /<script type="module" src="\/admin\/admin.js"><\/script>/);
  });

  it("shows the environment tag on staging only", () => {
    const js = read("admin/admin.js");
    assert.match(js, /window\.location\.hostname === "staging\.boardpost\.app"\) document\.getElementById\("env-tag"\)\.hidden = false/);
    assert.match(read("admin.html"), /<span class="env" id="env-tag" hidden>Staging<\/span>/);
  });
});

describe("adminFetch", () => {
  const response = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    type: "basic",
    headers: new Headers(headers),
    json: async () => body,
  });

  it("sends JSON with the idempotency key, same-origin credentials, no-store and manual redirects", async () => {
    let seen;
    const result = await adminFetch("/api/admin/events/evt-a/publish", {
      method: "POST",
      body: { expectedRevision: 3 },
      key: "k-1",
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return response(200, { event: { id: "evt-a" } });
      },
    });
    assert.deepEqual(result, { ok: true, status: 200, data: { event: { id: "evt-a" } } });
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.credentials, "same-origin");
    assert.equal(seen.init.cache, "no-store");
    assert.equal(seen.init.redirect, "manual");
    assert.equal(seen.init.headers["Content-Type"], "application/json");
    assert.equal(seen.init.headers["Idempotency-Key"], "k-1");
    assert.equal(seen.init.body, '{"expectedRevision":3}');
  });

  it("returns the API's error body, with Retry-After", async () => {
    const result = await adminFetch("/x", { fetchImpl: async () => response(429, { error: { code: "rate_limited", message: "Slow down." } }, { "Retry-After": "30" }) });
    assert.deepEqual(result, { ok: false, status: 429, error: { code: "rate_limited", message: "Slow down." }, retryAfter: 30 });
    assert.ok(isRetryable(result));
  });

  it("treats no answer as retryable, and an Access redirect as signed out", async () => {
    const lost = await adminFetch("/x", { fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
    assert.equal(lost.status, 0);
    assert.equal(lost.error.code, "network");
    assert.ok(isRetryable(lost));
    const redirected = await adminFetch("/x", { fetchImpl: async () => ({ type: "opaqueredirect", status: 0, ok: false, headers: new Headers() }) });
    assert.equal(redirected.status, 401);
    assert.equal(redirected.error.code, "signed_out");
    assert.ok(!isRetryable(redirected));
  });

  it("gives a generic error when the body isn't the API's shape", async () => {
    const result = await adminFetch("/x", { fetchImpl: async () => ({ ...response(502, null), json: async () => { throw new SyntaxError("no"); } }) });
    assert.equal(result.error.code, "http_502");
    assert.ok(isRetryable(result));
    assert.ok(!isRetryable({ ok: false, status: 412 }));
  });

  it("builds the admin API paths", async () => {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(url);
      return response(200, {});
    };
    await api.pending({ cursor: "a b" }, { fetchImpl });
    await api.published({ q: "velo", from: "2027-01-01" }, { fetchImpl });
    await api.history({ includeAll: true }, { fetchImpl });
    await api.history({}, { fetchImpl });
    await api.event("evt-a", { fetchImpl });
    await api.post("evt-a", "reject", { expectedRevision: 1 }, "k", { fetchImpl });
    assert.deepEqual(urls, [
      "/api/admin/pending?limit=50&cursor=a%20b",
      "/api/admin/events?status=published&limit=50&from=2027-01-01&q=velo",
      "/api/admin/history?limit=50&include=all",
      "/api/admin/history?limit=50",
      "/api/admin/events/evt-a",
      "/api/admin/events/evt-a/reject",
    ]);
  });
});

describe("idempotency keys", () => {
  it("reuses a key for a retry of the same action and body, and makes a new one after it settles", () => {
    let n = 0;
    const store = createKeyStore(() => `k${++n}`);
    assert.equal(store.keyFor("evt-a/publish", { expectedRevision: 1 }), "k1");
    assert.equal(store.keyFor("evt-a/publish", { expectedRevision: 1 }), "k1");
    assert.equal(store.keyFor("evt-a/publish", { expectedRevision: 2 }), "k2");
    assert.equal(store.keyFor("evt-b/publish", { expectedRevision: 1 }), "k3");
    store.settle("evt-a/publish", { expectedRevision: 1 });
    assert.equal(store.keyFor("evt-a/publish", { expectedRevision: 1 }), "k4");
  });

  it("after a failed action, focus goes to the message's button before the action's own", () => {
    const js = read("admin/admin.js");
    assert.match(js, /\(el\?\.querySelector\("\.msg button"\) \?\? el\?\.querySelector\(fallback\)\)\?\.focus\(\)/);
    assert.doesNotMatch(js, /querySelector\("\.msg button, /);
    assert.equal(js.match(/focusRetry\(redraw\(id\), /g).length, 3);
  });

  it("the page keeps a key only while the call may be retried", () => {
    const js = read("admin/admin.js");
    assert.match(js, /if \(!isRetryable\(result\)\) keys\.settle\(/);
  });
});

describe("reject", () => {
  it("offers the API's codes, without the deprecated not_cycling alias, and with no preselect", () => {
    assert.deepEqual(pickerCodes(["spam", "off_topic", "profanity", "inappropriate", "not_cycling"]), ["spam", "off_topic", "profanity", "inappropriate"]);
    assert.deepEqual(pickerCodes(["spam", "not_cycling"]), ["spam", "not_cycling"]);
    assert.deepEqual(pickerCodes(null), []);
    assert.deepEqual(pickerCodes(["spam", "duplicate", "spam", "", 7, "duplicate", "other"]), ["spam", "duplicate", "other"]);
    const html = rejectPanelHtml(event(), { codes: ["spam", "duplicate", "other"] });
    assert.doesNotMatch(html, /checked/);
    assert.equal(html.match(/type="radio"/g).length, 3);
    assert.match(html, /<legend>Reason<\/legend>/);
    assert.match(html, /> Duplicate<\/label>/);
    assert.doesNotMatch(html, /aria-describedby=""/);
  });

  it("pre-fills an editable summary; a duplicate names the event already live", () => {
    assert.equal(defaultSummary("spam"), "Spam, not an event.");
    assert.equal(defaultSummary("brand_new_code"), "Brand new code.");
    const dup = event({ duplicates: [{ id: "evt-b", status: "published", match: "near", name: "Driftless Tour", eventDate: "2027-04-17" }] });
    assert.equal(defaultSummary("duplicate", dup), "Already on the board as “Driftless Tour”.");
  });

  it("sends the summary then the optional note, and needs a code and 1 to 280 characters", () => {
    assert.equal(rejectSummary(" Spam. ", " Jersey ad. "), "Spam. Jersey ad.");
    assert.equal(rejectSummary("Spam.", ""), "Spam.");
    assert.deepEqual(rejectProblems({ code: null, summary: "", note: "" }), { code: "Choose a reason.", summary: "Write a short summary." });
    assert.deepEqual(rejectProblems({ code: "spam", summary: "Spam.", note: "" }), {});
    assert.match(rejectProblems({ code: "spam", summary: "x".repeat(200), note: "y".repeat(90) }).summary, /280 characters or fewer \(now 291\)/);
    // The limit counts the summary, the joining space and the note: 280 is allowed, 281 is not.
    assert.deepEqual(rejectProblems({ code: "spam", summary: "x".repeat(280), note: "" }), {});
    assert.deepEqual(rejectProblems({ code: "spam", summary: "x".repeat(200), note: "y".repeat(79) }), {});
    assert.match(rejectProblems({ code: "spam", summary: "x".repeat(281), note: "" }).summary, /\(now 281\)/);
    assert.match(rejectProblems({ code: "spam", summary: "x".repeat(200), note: "y".repeat(80) }).summary, /\(now 281\)/);
  });

  it("shows Reject as duplicate only on a card with duplicates, when the API offers the code", () => {
    const dup = event({ duplicates: [{ id: "evt-b", status: "published", match: "near", name: "B" }] });
    assert.match(pendingCardHtml(dup, { today, codes: ["spam", "duplicate"] }), /data-action="reject-duplicate"/);
    assert.doesNotMatch(pendingCardHtml(dup, { today, codes: ["spam"] }), /reject-duplicate/);
    assert.doesNotMatch(pendingCardHtml(event(), { today, codes: ["spam", "duplicate"] }), /reject-duplicate/);
  });
});

describe("pending cards", () => {
  it("draw the event like its board row, with the date range and register-by", () => {
    const html = eventRowHtml(event(), { headingId: "name-x" });
    assert.match(html, /Sat–Sun, Apr 17–18, 2027<span>Register by Apr 1<\/span>/);
    assert.match(html, /<h2 class="ev-name" id="name-x" tabindex="-1">Spring Classic<\/h2>/);
    assert.match(html, /data-category="road"/);
    assert.match(html, /href="https:\/\/example.com\/register" rel="noopener noreferrer nofollow" target="_blank">Register<span class="vh">: Spring Classic<\/span><\/a>/);
    assert.match(eventRowHtml(event({ registrationUrl: null, location: null }), {}), /No links given.*|No place given/s);
  });

  it("escape what submitters typed", () => {
    const html = pendingCardHtml(event({ name: '<img src=x onerror="x">', description: "a & b" }), { today });
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img src=x onerror=&quot;x&quot;&gt;/);
    assert.match(html, /a &amp; b/);
  });

  it("put duplicates first, then date problems, then the bot (only when flagged)", () => {
    const e = event({
      eventDate: "2026-12-12",
      endDate: null,
      registrationDeadline: "2026-12-20",
      duplicates: [
        { id: "evt-b", status: "published", match: "near", name: "Near One" },
        { id: "evt-c", status: "pending", match: "url", name: "Same Link" },
      ],
      flag: { decision: "human_review", payload: { summary: "Looks like a duplicate." } },
    });
    const notes = cardNotes(e, today);
    assert.deepEqual(notes.map((n) => n.kind), ["near", "dup", "date", "date", "bot"]);
    assert.equal(notes[1].text, "Same date and the same registration link as “Same Link” (also pending). Approve is blocked until one is rejected or edited.");
    assert.equal(notes[2].text, "The event date (Sat, Dec 12, 2026) is in the past.");
    assert.equal(notes[3].text, "Register by (Dec 20) is after the event date.");
    assert.equal(notes[4].text, "The review bot wants a human to look. Looks like a duplicate.");
    assert.deepEqual(cardNotes(event(), today), []);
    assert.equal(cardNotes(event({ flag: { decision: "would_auto_post", payload: {} } }), today)[0].text, "The review bot would post it.");
  });

  it("allow Approve on a past date (with the warning) but not on an exact duplicate", () => {
    const past = pendingCardHtml(event({ eventDate: "2026-12-12", endDate: null, registrationDeadline: "2026-12-01" }), { today });
    assert.match(past, /data-action="approve">Approve/);
    const exact = event({ duplicates: [{ id: "evt-b", status: "published", match: "name", name: "B" }] });
    assert.equal(exactDuplicates(exact).length, 1);
    assert.equal(exactDuplicates(event({ duplicates: [{ id: "b", match: "near" }] })).length, 0);
    // A same-registration-link match is exact too: the server refuses to publish it (409).
    const sameUrl = event({ duplicates: [{ id: "evt-c", status: "pending", match: "url", name: "C" }] });
    assert.deepEqual(exactDuplicates(sameUrl).map((d) => d.id), ["evt-c"]);
    assert.equal(cardNotes(sameUrl, today)[0].kind, "dup");
    assert.match(pendingCardHtml(sameUrl, { today }), /data-action="approve" disabled/);
    assert.match(pendingCardHtml(exact, { today }), /data-action="approve" disabled aria-describedby="blocked-evt-spring-classic">/);
  });

  it("name the event in each button for screen readers, and show the submission facts", () => {
    const html = pendingCardHtml(event({ updatedAt: "2027-01-01T16:00:00Z" }), { today, timeZone: "UTC" });
    for (const verb of ["Approve", "Edit", "Reject"]) assert.match(html, new RegExp(`>${verb}<span class="vh"> Spring Classic</span>`));
    assert.match(html, /aria-labelledby="name-evt-spring-classic"/);
    assert.match(html, /Submitted <b>Jan 1, 3:12 PM<\/b>/);
    assert.match(html, /Changed Jan 1, 4:00 PM/);
    assert.match(html, /Revision 2/);
    assert.match(html, /Issue #12/);
  });

  it("disable the actions while a call is in flight, and show its message", () => {
    const html = pendingCardHtml(event(), { today, ui: { busy: true, message: { kind: "error", text: "Couldn't approve.", action: { name: "approve", label: "Try again" } } } });
    assert.match(html, /aria-busy="true"/);
    assert.equal(html.match(/ disabled/g).length, 3);
    assert.match(html, /<p class="msg" data-kind="error" role="alert">Couldn&#39;t approve\. <button type="button" class="btn small" data-action="approve">Try again<\/button><\/p>/);
  });
});

describe("edit", () => {
  it("has every field the public form has, in its order", () => {
    assert.deepEqual(EDIT_FIELDS, ["name", "eventDate", "endDate", "registrationDeadline", "cost", "category", "location", "registrationUrl", "moreInfoUrl", "description"]);
    const index = read("index.html");
    for (const field of EDIT_FIELDS) assert.match(index, new RegExp(`name="${field}"`), field);
  });

  it("sends only what changed, trimmed; a cleared optional field is null", () => {
    const e = event();
    const values = { ...formValues(e), cost: " $65 ", location: "", endDate: "", name: "Spring Classic " };
    assert.deepEqual(editPatch(values, e), { cost: "$65", location: null, endDate: null });
    assert.deepEqual(editPatch(formValues(e), e), {});
    assert.deepEqual(editPatch({ ...formValues(e), moreInfoUrl: "https://x.example" }, e), { moreInfoUrl: "https://x.example" });
  });

  it("checks the edited event the way the server does", () => {
    const e = event();
    assert.deepEqual(editIssues(formValues(e), e), []);
    assert.deepEqual(editIssues({ ...formValues(e), endDate: "2027-04-10" }, e), [DATE_ISSUES.endBeforeEvent]);
    assert.deepEqual(editIssues({ ...formValues(e), registrationDeadline: "2027-04-20" }, e), [DATE_ISSUES.deadlineAfterEvent]);
    assert.deepEqual(editIssues({ ...formValues(e), name: " " }, e), ["name is required"]);
    // The past-date rule is for new submissions only: an admin can fix an old event.
    assert.deepEqual(editIssues({ ...formValues(e), eventDate: "2026-06-01", endDate: "", registrationDeadline: "2026-05-01" }, e), []);
    // Register-by after the event is only checked when a date changes (as on the server).
    const old = event({ registrationDeadline: "2027-05-01" });
    assert.deepEqual(editIssues({ ...formValues(old), cost: "$1" }, old), []);
  });

  it("maps issues to fields: the date rules keep their words, the rest name the label", () => {
    const { fields, other } = issueFieldErrors([
      "name is required",
      DATE_ISSUES.endTooLong,
      DATE_ISSUES.deadlineAfterEvent,
      "eventDate must be YYYY-MM-DD",
      "registrationUrl must start with http:// or https://",
      "Submission must be an object",
    ]);
    assert.deepEqual(fields, {
      endDate: DATE_ISSUES.endTooLong,
      registrationDeadline: DATE_ISSUES.deadlineAfterEvent,
      name: "Event name is required.",
      eventDate: "Event date must be a date.",
      registrationUrl: "Registration link must start with http:// or https://.",
    });
    assert.deepEqual(other, ["Submission must be an object"]);
  });

  it("marks changed and invalid fields, and locks saving on a conflict", () => {
    const e = event();
    const html = editFormHtml(e, { values: { ...formValues(e), cost: "$65" }, errors: { endDate: DATE_ISSUES.endBeforeEvent } });
    assert.match(html, /data-changed[^>]*>\s*<label for="edit-evt-spring-classic-cost">Cost<\/label>/);
    assert.match(html, /Was: <s>\$60<\/s>/);
    assert.match(html, /id="edit-evt-spring-classic-endDate" name="endDate" aria-describedby="edit-evt-spring-classic-endDate-error" aria-invalid="true"/);
    assert.match(html, /data-submit="approve">Save &amp; approve/);
    assert.match(html, /data-submit="save">Save/);
    assert.match(html, /name="reason" maxlength="280"/);
    const conflict = editFormHtml(e, { conflict: true });
    assert.match(conflict, /Someone else changed this submission/);
    assert.match(conflict, /data-action="reload">Reload it/);
    assert.match(conflict, /data-submit="approve" disabled/);
    assert.match(conflict, /data-submit="save" disabled/);
  });

  it("offers every category, and keeps an unknown one the event already has", () => {
    const html = editFormHtml(event({ category: "Fixed Gear" }));
    assert.match(html, /<option selected>Fixed Gear<\/option><option>Alleycat<\/option>/);
    assert.match(editFormHtml(event()), /<option selected>Road<\/option>/);
  });
});

describe("published and unpublish", () => {
  it("rows link to the board and open an inline confirm (no browser dialog) with a required reason", () => {
    const e = event({ status: "published" });
    const row = publishedRowHtml(e);
    assert.match(row, /href="\/\?event=evt-spring-classic">On the board/);
    assert.match(row, /data-action="unpublish">Unpublish<span class="vh"> Spring Classic<\/span>/);
    const confirm = publishedRowHtml(e, { ui: { mode: "confirm", problem: "Give a short reason." } });
    assert.match(confirm, /Take “Spring Classic” off the board\?/);
    assert.match(confirm, /aria-invalid="true" aria-describedby="pub-evt-spring-classic-reason-error"/);
    assert.doesNotMatch(confirm, /data-action="unpublish"/);
    assert.equal(unpublishProblem(" "), "Give a short reason.");
    assert.equal(unpublishProblem("Cancelled"), null);
    assert.match(unpublishProblem("x".repeat(281)), /280/);
  });
});

describe("history", () => {
  const item = (over = {}) => ({ id: "log:1", at: "2027-01-01T16:48:00Z", actor: "admin:you@example.com", action: "publish", eventId: "evt-a", eventName: "Lakefront Night Ride", decision: "approve", reasonCodes: null, summary: null, changes: null, revision: 2, status: 200, errorCode: null, ...over });

  it("names who did it", () => {
    assert.equal(actorLabel("admin:you@example.com"), "you@example.com");
    assert.equal(actorLabel("admin:owner"), "API token (owner)");
    assert.equal(actorLabel("bot:boardpost-review"), "Review bot");
    assert.equal(actorLabel("admin:restore"), "Restore");
  });

  it("shows field changes as from → to, with dates written out", () => {
    const html = historyRowHtml(item({ action: "edit", summary: "Typo", changes: { eventDate: { from: "2027-01-09", to: "2027-01-08" }, location: { from: null, to: "Cable, WI" } } }), { timeZone: "UTC" });
    assert.match(html, /<b>Event date<\/b>: <s>Jan 9, 2027<\/s> → Jan 8, 2027/);
    assert.match(html, /<b>Location<\/b>: <s>blank<\/s> → Cable, WI/);
    assert.match(html, /<span>Typo<\/span>/);
    assert.match(html, /<time datetime="2027-01-01T16:48:00Z">Jan 1, 4:48 PM<\/time>/);
  });

  it("shows reject reasons, and draws refused calls (include=all) as refused", () => {
    assert.match(historyRowHtml(item({ action: "reject", reasonCodes: ["spam"], summary: "Jersey ad." })), /<span>Spam: Jersey ad\.<\/span>/);
    const refused = item({ status: 412, errorCode: "revision_mismatch" });
    assert.ok(isRefused(refused));
    assert.ok(!isRefused(item()));
    const html = historyRowHtml(refused);
    assert.match(html, /<tr data-refused="">/);
    assert.match(html, /Publish refused/);
    assert.match(html, /Refused \(412 revision_mismatch\)/);
  });

  it("asks for refused calls only when the toggle is on (off by default)", () => {
    const js = read("admin/admin.js");
    assert.match(js, /history: \{ items: \[\], nextCursor: null, loaded: false, loading: false, error: null, includeAll: false \}/);
    assert.match(js, /Show refused calls/);
  });
});

describe("page states and messages", () => {
  it("401, 403, unconfigured and 503 each get their own page", () => {
    assert.match(pageStateHtml({ status: 401, error: { code: "unauthorized" } }), /Your sign-in has expired[\s\S]*href="\/admin">Sign in again/);
    assert.match(pageStateHtml({ status: 401, error: { code: "signed_out" } }), /Your sign-in has expired/);
    assert.match(pageStateHtml({ status: 403, error: { code: "forbidden" } }), /This account can&#39;t use the admin area[\s\S]*href="\/cdn-cgi\/access\/logout">Sign out/);
    assert.match(pageStateHtml({ status: 403, error: { code: "admin_unconfigured" } }), /The admin sign-in isn&#39;t set up/);
    assert.match(pageStateHtml({ status: 503, error: { code: "admin_unavailable" } }), /can&#39;t be reached right now[\s\S]*data-action="retry-page">Try again/);
    assert.match(pageStateHtml({ status: 0, error: { code: "network" } }), /data-action="retry-page"/);
  });

  it("explain failed actions from the API's codes", () => {
    assert.equal(actionErrorText("approve", { ok: false, status: 409, error: { code: "not_pending", state: { status: "published" } } }), "Couldn't approve: this was already handled (now published). Refresh the list.");
    assert.match(actionErrorText("approve", { status: 412, error: { code: "revision_mismatch" } }), /changed since the list loaded/);
    assert.match(actionErrorText("approve", { status: 409, error: { code: "duplicate" } }), /exact duplicate is already live/);
    assert.match(actionErrorText("approve", { status: 429, error: { code: "rate_limited" }, retryAfter: 30 }), /Wait 30 seconds/);
    assert.match(actionErrorText("approve", { status: 0, error: { code: "network" } }), /couldn't be reached/);
    assert.match(actionErrorText("approve", { status: 401, error: { code: "signed_out" } }), /sign-in has expired/);
    assert.match(actionErrorText("approve", { status: 422, error: { code: "invalid_submission", message: "name is required" } }), /name is required Edit it first/);
    assert.match(actionErrorText("save", { status: 503, error: { code: "unavailable" } }), /Nothing was changed/);
  });
});

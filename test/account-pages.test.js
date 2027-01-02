// Organizer sign-in UI (Phase 3, slice 1): the rules in public/account/auth-view.js, the API
// wrapper, the confirm page's "nothing happens on load" promise, and the static pages.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  NEXT_TTL_MS,
  TURNSTILE_ACTION,
  accountLabel,
  accountPanelHtml,
  countdownText,
  escapeHtml,
  looksLikeEmail,
  organizerFooterHtml,
  readNext,
  safeNext,
  meState,
  signedInUser,
  startFailure,
  storedNext,
  tokenFromHash,
  verifyFailure,
} from "../public/account/auth-view.js";
import { authApi, authFetch } from "../public/account/auth-api.js";
import { TURNSTILE_ACTION as SERVER_TURNSTILE_ACTION } from "../worker/auth/routes.js";
import { SESSION_RETENTION_DAYS } from "../worker/auth/prune.js";
import { MAGIC_LINK_TTL_MS } from "../worker/auth/magic-link.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const read = (file) => readFileSync(path.join(publicDir, file), "utf8");
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde"; // 43 chars, like the real ones

describe("auth-view rules", () => {
  it("looksLikeEmail is a light check", () => {
    for (const ok of ["a@b.co", " sam@example.com ", "first.last+tag@sub.example.org"]) assert.ok(looksLikeEmail(ok), ok);
    for (const bad of ["", "sam", "sam@example", "sam @example.com", "a@b@c.com", null, `${"a".repeat(250)}@b.co`]) assert.ok(!looksLikeEmail(bad), String(bad));
  });

  it("safeNext only allows same-site paths, never the sign-in pages", () => {
    assert.equal(safeNext("/?event=evt-1"), "/?event=evt-1");
    assert.equal(safeNext("/privacy"), "/privacy");
    for (const bad of ["https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/\n/evil", "/signin", "/signin/", "/signin?next=/", "/signin.html", "/auth/verify", "", null, 42]) {
      assert.equal(safeNext(bad), "/", String(bad));
    }
  });

  it("the remembered destination lasts 30 minutes and is checked again when read", () => {
    const now = 1_800_000_000_000;
    assert.equal(readNext(storedNext("/?event=evt-1", now), now + 1000), "/?event=evt-1");
    assert.equal(readNext(storedNext("/?event=evt-1", now), now + NEXT_TTL_MS + 1), "/");
    assert.equal(readNext(storedNext("/?event=evt-1", now + 5000), now), "/", "from the future");
    assert.equal(readNext(JSON.stringify({ path: "//evil.example", at: now }), now), "/");
    assert.equal(readNext("not json", now), "/");
    assert.equal(readNext(null, now), "/");
  });

  it("tokenFromHash reads #t= and nothing else", () => {
    assert.equal(tokenFromHash(`#t=${TOKEN}`), TOKEN);
    assert.equal(tokenFromHash(`t=${TOKEN}`), TOKEN);
    for (const bad of ["", "#", "#t=", "#t=short", `#x=${TOKEN}`, `#t=${TOKEN}<script>`, `#t=${"a".repeat(201)}`, null]) assert.equal(tokenFromHash(bad), null, String(bad));
  });

  it("countdownText", () => {
    assert.equal(countdownText(60), "1:00");
    assert.equal(countdownText(42), "0:42");
    assert.equal(countdownText(4.2), "0:05");
    assert.equal(countdownText(-3), "0:00");
  });

  it("start failures: field error, banners, and when to reset the check", () => {
    assert.deepEqual(startFailure({ status: 400, error: { code: "invalid_email" } }), { field: "Enter an email address like you@example.com." });
    assert.ok(startFailure({ status: 400, error: { code: "turnstile_failed" } }).resetCheck);
    assert.match(startFailure({ status: 429, error: { code: "rate_limited" }, retryAfter: 600 }).banner, /Wait 10 minutes/);
    assert.match(startFailure({ status: 429, error: { code: "rate_limited" }, retryAfter: null }).banner, /Wait a minute/);
    assert.match(startFailure({ status: 503, error: { code: "email_unavailable" } }).banner, /can't send sign-in emails right now/);
    assert.equal(startFailure({ status: 503, error: { code: "sign_in_unavailable" } }).unavailable, true);
    assert.match(startFailure({ status: 0, error: { code: "network" } }).banner, /couldn't reach/);
    assert.match(startFailure({ status: 500, error: { code: "http_500" } }).banner, /Something went wrong/);
  });

  it("verify failures: the one fixed expired message, and retry only where it can help", () => {
    assert.deepEqual(verifyFailure({ status: 400, error: { code: "invalid_link" } }), {
      title: "This link has expired",
      text: "Sign-in links work once, for 15 minutes. Request a new one.",
      retry: false,
      newLink: true,
    });
    assert.equal(verifyFailure({ status: 403, error: { code: "account_disabled" } }).retry, false);
    assert.equal(verifyFailure({ status: 429, error: { code: "rate_limited" } }).retry, true);
    assert.equal(verifyFailure({ status: 0, error: { code: "network" } }).retry, true);
    assert.equal(verifyFailure({ status: 500, error: { code: "http_500" } }).retry, true);
  });

  it("the account button shows the org name only for a named org", () => {
    assert.equal(accountLabel({ user: { email: "a@b.co" } }), "Account");
    assert.equal(accountLabel({ user: { email: "a@b.co" }, org: null }), "Account");
    assert.equal(accountLabel({ org: { name: "Sam Lee", solo: true } }), "Account");
    assert.equal(accountLabel({ org: { name: "  ", solo: false } }), "Account");
    assert.equal(accountLabel({ org: { name: " Midwest Crit Series ", solo: false } }), "Midwest Crit Series");
  });

  it("the account panel escapes what it shows and hides a solo org's name", () => {
    const html = accountPanelHtml({ user: { email: '"><img src=x>@b.co' }, org: { name: "<b>Crit</b>", solo: false, role: "owner" } });
    assert.ok(!html.includes("<img") && !html.includes("<b>Crit"));
    assert.match(html, /&lt;b&gt;Crit&lt;\/b&gt; <span class="account-role">Owner<\/span>/);
    assert.match(html, /data-account="sign-out">Sign out</);
    assert.match(html, /data-account="sign-out-all">Sign out on all devices</);
    assert.match(html, /id="account-panel" hidden/);
    assert.doesNotMatch(accountPanelHtml({ user: { email: "a@b.co" }, org: { name: "Sam Lee", solo: true } }), /Sam Lee/);
    assert.equal(escapeHtml(`<&"'>`), "&lt;&amp;&quot;&#39;&gt;");
  });

  it("signedInUser only returns a user GET /api/me actually sent", () => {
    const user = { id: "u1", email: "a@b.co" };
    assert.deepEqual(signedInUser({ ok: true, status: 200, data: { user, session: {} } }), user);
    assert.equal(signedInUser({ ok: true, status: 200, data: { user: null } }), null);
    assert.equal(signedInUser({ ok: false, status: 401, error: { code: "unauthorized" } }), null);
    assert.equal(signedInUser({ ok: false, status: 0, error: { code: "network" } }), null);
    assert.equal(signedInUser({ ok: true, status: 200, data: { user: { id: "u1" } } }), null);
    assert.equal(signedInUser({ ok: true, status: 200, data: null }), null);
  });

  it("meState: 200 {user: null} is signed out; a 503, offline or anything else is can't-tell, not signed out", () => {
    assert.equal(meState({ ok: true, status: 200, data: { user: { id: "u1", email: "a@b.co" }, session: {} } }), "in");
    assert.equal(meState({ ok: true, status: 200, data: { user: null } }), "out");
    assert.equal(meState({ ok: false, status: 401, error: { code: "unauthorized" } }), "unknown", "no sign-in route answers 401");
    assert.equal(meState({ ok: false, status: 503, error: { code: "sign_in_unavailable" } }), "unknown");
    assert.equal(meState({ ok: false, status: 0, error: { code: "network" } }), "unknown");
    assert.equal(meState({ ok: true, status: 200, data: {} }), "unknown");
    assert.match(read("account/account-menu.js"), /meState\(me\)/);
    assert.match(read("account/signin.js"), /meState\(me\) === "unknown" && me\.error\?\.code === "sign_in_unavailable"/);
  });

  it("the Turnstile widget's action is the one the server checks", () => {
    assert.equal(TURNSTILE_ACTION, SERVER_TURNSTILE_ACTION);
    const js = read("account/signin.js");
    assert.match(js, /\bTURNSTILE_ACTION,[\s\S]*?\} from "\.\/auth-view\.js"/, "imported from auth-view.js");
    assert.match(js, /turnstile\.render\([^)]*\{[\s\S]*?\baction: TURNSTILE_ACTION,/, "passed to turnstile.render");
    assert.doesNotMatch(js, /const TURNSTILE_ACTION\b/, "no second copy");
  });

  it("the organizer footer line links back to the current page", () => {
    assert.equal(organizerFooterHtml("/"), 'Organizers: <a href="/signin">Sign in</a> · <a href="/signin">Apply</a> · <a href="/privacy">Privacy notice</a>');
    assert.match(organizerFooterHtml("/?event=evt-1"), /href="\/signin\?next=%2F%3Fevent%3Devt-1">Sign in</);
    assert.match(organizerFooterHtml("//evil.example"), /href="\/signin">Sign in</);
  });
});

describe("auth-api", () => {
  function fakeFetch(status, body, headers = {}) {
    const calls = [];
    const impl = async (url, init) => {
      calls.push({ url, init });
      return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
    };
    return { calls, impl };
  }

  it("POSTs JSON same-origin with credentials and no cache", async () => {
    const f = fakeFetch(202, { status: "sent" });
    const result = await authApi.start("a@b.co", "XXXX.DUMMY.TOKEN.XXXX", { fetchImpl: f.impl });
    assert.deepEqual(result, { ok: true, status: 202, data: { status: "sent" } });
    const { url, init } = f.calls[0];
    assert.equal(url, "/api/auth/start");
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(init.body), { email: "a@b.co", turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" });
  });

  it("verify sends the token in the body, logout sends an empty JSON body, GETs send none", async () => {
    const f = fakeFetch(200, { user: { id: "u1", email: "a@b.co" } });
    await authApi.verify(TOKEN, { fetchImpl: f.impl });
    assert.deepEqual(JSON.parse(f.calls[0].init.body), { token: TOKEN });
    const out = fakeFetch(204);
    assert.deepEqual(await authApi.logout({ fetchImpl: out.impl }), { ok: true, status: 204, data: null });
    assert.equal(out.calls[0].init.body, "{}");
    const me = fakeFetch(200, {});
    await authApi.me({ fetchImpl: me.impl });
    assert.equal(me.calls[0].init.method, "GET");
    assert.equal(me.calls[0].init.body, undefined);
  });

  it("errors carry the API's code and Retry-After; a network failure is status 0", async () => {
    const limited = fakeFetch(429, { error: { code: "rate_limited", message: "Slow down." } }, { "Retry-After": "120" });
    assert.deepEqual(await authApi.start("a@b.co", "t", { fetchImpl: limited.impl }), {
      ok: false,
      status: 429,
      error: { code: "rate_limited", message: "Slow down." },
      retryAfter: 120,
    });
    const html = async () => new Response("<h1>oops</h1>", { status: 502 });
    const bad = await authFetch("/api/me", { fetchImpl: html });
    assert.equal(bad.error.code, "http_502");
    assert.equal(bad.retryAfter, null);
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    assert.equal((await authFetch("/api/me", { fetchImpl: offline })).status, 0);
  });
});

describe("the confirm page (/auth/verify)", () => {
  // Runs public/account/verify.js against a tiny fake DOM: loading must never spend the link.
  async function loadVerify(hash, fetchImpl) {
    const elements = new Map();
    const el = (id) => {
      if (!elements.has(id)) {
        const listeners = {};
        elements.set(id, {
          id,
          hidden: false,
          disabled: false,
          textContent: "",
          listeners,
          addEventListener: (type, fn) => (listeners[type] = fn),
          attrs: new Map(),
          setAttribute(name, value) {
            this.attrs.set(name, String(value));
          },
          removeAttribute(name) {
            this.attrs.delete(name);
          },
          hasAttribute(name) {
            return this.attrs.has(name);
          },
          focus() {},
        });
      }
      return elements.get(id);
    };
    const replaced = [];
    const storage = new Map();
    const store = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
    const location = { hash, pathname: "/auth/verify", search: "", replace: (url) => replaced.push(url) };
    const history = { replaceState: (_s, _t, url) => ((location.hash = ""), replaced.push(`history:${url}`)) };
    const saved = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
    globalThis.document = { getElementById: el };
    const windowListeners = {};
    globalThis.window = { location, history, localStorage: store, sessionStorage: store, addEventListener: (type, fn) => (windowListeners[type] = fn) };
    globalThis.fetch = fetchImpl;
    await import(`../public/account/verify.js?case=${Math.random()}`);
    return { el, replaced, storage, location, windowListeners, restore: () => Object.assign(globalThis, saved) };
  }

  it("reads #t=, strips it from the address bar, and POSTs only when Sign in is pressed", async (t) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ user: { id: "u1", email: "a@b.co" }, session: {} }), { status: 200 });
    };
    const page = await loadVerify(`#t=${TOKEN}`, fetchImpl);
    t.after(page.restore);
    assert.equal(calls.length, 0, "nothing is sent on load");
    assert.deepEqual(page.replaced, ["history:/auth/verify"]);
    assert.equal(page.el("verify-submit").hidden, false);

    page.storage.set("bp-signin-next", JSON.stringify({ path: "/?event=evt-1", at: Date.now() }));
    await page.el("verify-submit").listeners.click();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/auth/verify");
    assert.deepEqual(JSON.parse(calls[0].init.body), { token: TOKEN });
    assert.deepEqual(page.replaced.slice(1), ["/?event=evt-1"], "back to where they started");
    assert.equal(page.storage.get("bp-signed-in-note"), "a@b.co");
    assert.equal(page.storage.has("bp-signin-next"), false);
  });

  it("an expired link shows the fixed message and offers a new link", async (t) => {
    const page = await loadVerify(`#t=${TOKEN}`, async () => new Response(JSON.stringify({ error: { code: "invalid_link", message: "x" } }), { status: 400 }));
    t.after(page.restore);
    await page.el("verify-submit").listeners.click();
    assert.equal(page.el("verify-title").textContent, "This link has expired");
    assert.equal(page.el("verify-submit").hidden, true);
    assert.equal(page.el("verify-new").hidden, false);
  });

  it("the destination goes through readNext and safeNext: off-site or stale ones fall back to the board", async () => {
    const ok = async () => new Response(JSON.stringify({ user: { id: "u1", email: "a@b.co" }, session: {} }), { status: 200 });
    for (const stored of [
      JSON.stringify({ path: "//evil.example/x", at: Date.now() }),
      JSON.stringify({ path: "https://evil.example/", at: Date.now() }),
      JSON.stringify({ path: "/signin", at: Date.now() }),
      JSON.stringify({ path: "/?event=evt-1", at: Date.now() - NEXT_TTL_MS - 1000 }),
      "not json",
    ]) {
      const page = await loadVerify(`#t=${TOKEN}`, ok);
      page.storage.set("bp-signin-next", stored);
      await page.el("verify-submit").listeners.click();
      page.restore();
      assert.deepEqual(page.replaced.slice(1), ["/"], stored);
    }
  });

  it("a link pasted into the open tab is read and stripped too, and Sign in then uses it", async (t) => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ user: { id: "u1", email: "a@b.co" }, session: {} }), { status: 200 });
    };
    const page = await loadVerify("", fetchImpl);
    t.after(page.restore);
    assert.equal(page.el("verify-title").textContent, "This link isn't complete");
    assert.equal(page.el("verify-submit").hidden, true);

    page.location.hash = `#t=${TOKEN}`;
    page.windowListeners.hashchange();
    assert.equal(page.location.hash, "", "token taken out of the address bar");
    assert.deepEqual(page.replaced, ["history:/auth/verify"]);
    assert.equal(page.el("verify-submit").hidden, false);
    assert.equal(page.el("verify-new").hidden, true);
    assert.equal(calls.length, 0, "still nothing sent until Sign in");

    await page.el("verify-submit").listeners.click();
    assert.deepEqual(calls, [{ token: TOKEN }]);
  });

  it("a link without a token says so and offers a new one, with no request", async (t) => {
    let called = false;
    const page = await loadVerify("", async () => {
      called = true;
    });
    t.after(page.restore);
    assert.equal(called, false);
    assert.equal(page.el("verify-title").textContent, "This link isn't complete");
    assert.equal(page.el("verify-submit").hidden, true);
    assert.equal(page.el("verify-new").hidden, false);
  });
});

describe("the board's account button (account-menu.js)", () => {
  // Runs public/account/account-menu.js against a tiny fake DOM with /api/me answering `body`.
  async function loadMenu(status, body) {
    const footerLine = { hidden: false, innerHTML: "STATIC" };
    const appended = [];
    const actions = { append: (el) => appended.push(el) };
    const note = { hidden: true, dataset: {}, innerHTML: "", addEventListener() {} };
    const saved = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
    const store = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.document = {
      querySelector: (sel) => (sel === ".header-actions" ? actions : null),
      getElementById: (id) => ({ "organizer-footer": footerLine, "account-note": note })[id] ?? null,
      addEventListener() {},
      createElement: () => {
        const listeners = {};
        const child = { hidden: true, getAttribute: () => "false", setAttribute() {}, addEventListener() {} };
        return { className: "", innerHTML: "", addEventListener: (t, fn) => (listeners[t] = fn), querySelector: () => child };
      },
    };
    globalThis.window = { location: { pathname: "/", search: "?event=evt-1" }, sessionStorage: store };
    globalThis.fetch = async () => new Response(body === undefined ? null : JSON.stringify(body), { status });
    try {
      await import(`../public/account/account-menu.js?case=${Math.random()}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      Object.assign(globalThis, saved);
    }
    return { footerLine, appended };
  }

  it("a 503 from /api/me leaves the page as served: no account button, footer untouched", async () => {
    const page = await loadMenu(503, { error: { code: "sign_in_unavailable", message: "x" } });
    assert.equal(page.footerLine.innerHTML, "STATIC");
    assert.equal(page.footerLine.hidden, false);
    assert.equal(page.appended.length, 0);
  });

  it("signed out (200 {user: null}) rewrites the footer line to come back to this page", async () => {
    const page = await loadMenu(200, { user: null });
    assert.match(page.footerLine.innerHTML, /href="\/signin\?next=%2F%3Fevent%3Devt-1">Sign in</);
    assert.equal(page.appended.length, 0);
  });

  it("signed in adds the account button and hides the footer line", async () => {
    const page = await loadMenu(200, { user: { id: "u1", email: "a@b.co" }, session: {} });
    assert.equal(page.appended.length, 1);
    assert.equal(page.footerLine.hidden, true);
  });
});

describe("sign-in pages", () => {
  it("the pages are noindex, load only their own module, and the confirm page sends no referrer", () => {
    const signin = read("signin.html");
    const verify = read("auth/verify.html");
    for (const html of [signin, verify]) assert.match(html, /<meta name="robots" content="noindex"/);
    assert.match(signin, /<script type="module" src="\/account\/signin\.js"><\/script>/);
    assert.match(verify, /<script type="module" src="\/account\/verify\.js"><\/script>/);
    assert.match(verify, /<meta name="referrer" content="no-referrer" \/>/);
    assert.doesNotMatch(read("privacy.html"), /<script/);
  });

  it("the privacy notice's retention numbers match what the server keeps (worker/auth/prune.js)", () => {
    const html = read("privacy.html");
    assert.ok(html.includes(`for ${SESSION_RETENTION_DAYS} days, then delete it`), "ended sessions");
    assert.ok(html.includes(`run out after ${MAGIC_LINK_TTL_MS / 60000} minutes`), "link lifetime");
    assert.match(html, /a day or two after it runs out/, "links are pruned nightly, a day after expiry");
    assert.match(html, /attempt counts are deleted after about two days/, "auth_attempts windows older than two days");
  });

  it("the sign-in page loads Turnstile only from Cloudflare, in explicit mode", () => {
    const js = read("account/signin.js");
    const urls = js.match(/https:\/\/[^"'`\s]+/g) ?? [];
    assert.deepEqual([...new Set(urls)], ["https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"]);
  });

  it("the board's footer has the organizer line and the account script", () => {
    const index = read("index.html");
    assert.match(index, /<p id="organizer-footer">Organizers: <a href="\/signin">Sign in<\/a> · <a href="\/signin">Apply<\/a> · <a href="\/privacy">Privacy notice<\/a><\/p>/);
    assert.match(index, /<script type="module" src="\/account\/account-menu\.js"><\/script>/);
    assert.match(index, /id="account-note" role="status" hidden/);
  });
});

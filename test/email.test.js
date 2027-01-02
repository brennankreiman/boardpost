// Phase 3 slice 1, PR 2: sending email (worker/email/), the captured outbox, and Turnstile.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_EMAIL_FROM, EMAIL_TIMEOUT_MS, EmailError, emailMode, sendEmail } from "../worker/email/index.js";
import { handleOutbox } from "../worker/email/outbox.js";
import { signInEmail } from "../worker/email/templates.js";
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from "../worker/auth/turnstile.js";
import { pruneAuth } from "../worker/auth/prune.js";
import { handleAdmin } from "../worker/admin/index.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { accessEnv, accessOptions, accessToken } from "./helpers/access.js";
import { parseJsonc } from "./helpers/jsonc.js";

const skip = !hasSqlite && "node:sqlite is not available";
const NOW = new Date("2027-03-01T12:00:00.000Z");
const KEY = "re_test_key_123";
const LINK = "https://boardpost.app/auth/verify?t=abc_DEF-123";
const message = (overrides = {}) => ({ to: "Rider@Example.com", subject: "Your boardpost sign-in link", text: `Sign in: ${LINK}`, html: "<p>hi</p>", tag: "sign_in", ...overrides });

/** A fetch stub that records calls and answers with `answer` (a Response, or a function of the call). */
function stubFetch(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body });
    return typeof answer === "function" ? answer({ url, init }) : answer.clone();
  };
  return { fetch, calls };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const quiet = (t) => {
  const lines = [];
  for (const level of ["log", "error"]) t.mock.method(console, level, (line) => lines.push(String(line)));
  return lines;
};

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (err) => err instanceof EmailError && err.code === code, code);
}

describe("sendEmail: modes and config", { skip }, () => {
  it("EMAIL_MODE defaults to capture", () => {
    assert.equal(emailMode({}), "capture");
    assert.equal(emailMode({ EMAIL_MODE: " " }), "capture");
    assert.equal(emailMode({ EMAIL_MODE: "send" }), "send");
  });

  it("capture writes the message to email_outbox and never calls the provider", async (t) => {
    const logs = quiet(t);
    const db = createD1({ schemaOnly: true });
    const { fetch, calls } = stubFetch(json(200, { id: "x" }));
    const sent = await sendEmail({ DB: db, EMAIL_API_KEY: KEY }, message(), { fetch, now: NOW });
    assert.deepEqual(sent, { mode: "capture", id: "outbox:1" });
    assert.equal(calls.length, 0);
    const [row] = db.sqlite.prepare("SELECT * FROM email_outbox").all().map((r) => ({ ...r }));
    assert.deepEqual(row, { id: 1, to_email: "rider@example.com", subject: "Your boardpost sign-in link", text_body: `Sign in: ${LINK}`, html_body: "<p>hi</p>", tag: "sign_in", created_at: NOW.toISOString() });
    assert.ok(logs.every((line) => !line.includes("rider@example.com") && !line.includes(LINK)));
  });

  it("capture without a DB, off, or an unknown mode fails closed, with nothing sent", async () => {
    const { fetch, calls } = stubFetch(json(200, { id: "x" }));
    await rejectsWith(sendEmail({}, message(), { fetch }), "email_unconfigured");
    await rejectsWith(sendEmail({ EMAIL_MODE: "off", EMAIL_API_KEY: KEY }, message(), { fetch }), "email_off");
    await rejectsWith(sendEmail({ EMAIL_MODE: "live", EMAIL_API_KEY: KEY }, message(), { fetch }), "email_unconfigured");
    assert.equal(calls.length, 0);
  });

  it("send without EMAIL_API_KEY, with an unknown provider, or a malformed sender fails closed before any request", async () => {
    const { fetch, calls } = stubFetch(json(200, { id: "x" }));
    const send = { EMAIL_MODE: "send" };
    const noKey = sendEmail({ ...send, EMAIL_API_KEY: "  " }, message(), { fetch });
    await assert.rejects(noKey, (err) => err.code === "email_unconfigured" && /EMAIL_API_KEY is not set/.test(err.message));
    await rejectsWith(sendEmail({ ...send, EMAIL_API_KEY: KEY, EMAIL_PROVIDER: "sendgrid" }, message(), { fetch }), "email_unconfigured");
    for (const from of ["login@boardpost.app", "boardpost <login@boardpost.app", 'a"b <x@y.z>', "a\r\nBcc: z <x@y.z>"]) {
      await rejectsWith(sendEmail({ ...send, EMAIL_API_KEY: KEY, EMAIL_FROM: from }, message(), { fetch }), "email_unconfigured");
    }
    assert.equal(calls.length, 0);
  });

  it("refuses a malformed message (recipient, subject, text, html, tag) before anything else", async (t) => {
    quiet(t);
    const db = createD1({ schemaOnly: true });
    for (const bad of [
      { to: "a@b.c, evil@x.y" }, { to: "a@b.c\r\nBcc: evil@x.y" }, { to: "<a@b.c>" }, { to: ["a@b.c"] },
      { subject: "" }, { subject: "a\r\nBcc: x@y.z" }, { subject: "x".repeat(201) },
      { text: "" }, { text: "  " }, { html: 7 }, { tag: "Sign In" }, { tag: "" },
    ]) {
      await rejectsWith(sendEmail({ DB: db }, message(bad), { now: NOW }), "email_invalid");
    }
    assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM email_outbox").get().n, 0);
  });
});

describe("sendEmail: providers", () => {
  const sendEnv = (extra = {}) => ({ EMAIL_MODE: "send", EMAIL_API_KEY: KEY, ...extra });

  it("Resend (the default): POST /emails with a Bearer key, one structured recipient, and the default sender", async (t) => {
    quiet(t);
    const { fetch, calls } = stubFetch(json(200, { id: "re-msg-1" }));
    assert.deepEqual(await sendEmail(sendEnv(), message(), { fetch }), { mode: "send", id: "re-msg-1" });
    const [call] = calls;
    assert.equal(call.url, "https://api.resend.com/emails");
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(call.init.headers["Content-Type"], "application/json");
    assert.ok(call.init.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(call.body), {
      from: DEFAULT_EMAIL_FROM,
      to: ["rider@example.com"],
      subject: "Your boardpost sign-in link",
      text: `Sign in: ${LINK}`,
      html: "<p>hi</p>",
      tags: [{ name: "category", value: "sign_in" }],
    });
    assert.equal(DEFAULT_EMAIL_FROM, "boardpost <login@boardpost.app>");
  });

  it("Postmark: POST /email with the server token header and its field names", async (t) => {
    quiet(t);
    const { fetch, calls } = stubFetch(json(200, { MessageID: "pm-1", ErrorCode: 0 }));
    const sent = await sendEmail(sendEnv({ EMAIL_PROVIDER: "postmark", EMAIL_FROM: "boardpost test <test@example.org>" }), message({ html: undefined }), { fetch });
    assert.deepEqual(sent, { mode: "send", id: "pm-1" });
    assert.equal(calls[0].url, "https://api.postmarkapp.com/email");
    assert.equal(calls[0].init.headers["X-Postmark-Server-Token"], KEY);
    assert.equal(calls[0].init.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(calls[0].body), {
      From: "boardpost test <test@example.org>",
      To: "rider@example.com",
      Subject: "Your boardpost sign-in link",
      TextBody: `Sign in: ${LINK}`,
      Tag: "sign_in",
      MessageStream: "outbound",
    });
  });

  it("maps provider failures: 401/403 unconfigured, 429 and 5xx unavailable, other 4xx rejected, no id unavailable", async (t) => {
    const logs = quiet(t);
    const cases = [[401, "email_unconfigured"], [403, "email_unconfigured"], [422, "email_rejected"], [400, "email_rejected"], [429, "email_unavailable"], [500, "email_unavailable"], [503, "email_unavailable"]];
    for (const [status, code] of cases) {
      const { fetch } = stubFetch(json(status, { name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." }));
      await assert.rejects(sendEmail(sendEnv(), message(), { fetch }), (err) => err.code === code && err.status === status, String(status));
    }
    const { fetch } = stubFetch(json(200, {}));
    await rejectsWith(sendEmail(sendEnv(), message(), { fetch }), "email_unavailable");
    const text = logs.join("\n");
    for (const secret of [KEY, "rider@example.com", LINK, "Your boardpost sign-in link"]) assert.ok(!text.includes(secret), `logs leak ${secret}`);
  });

  it("a timeout or network error is email_unavailable; the request carries a 5 s timeout", async (t) => {
    quiet(t);
    assert.equal(EMAIL_TIMEOUT_MS, 5000);
    const timeout = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    await assert.rejects(sendEmail(sendEnv(), message(), { fetch: timeout }), (err) => err.code === "email_unavailable" && /in time/.test(err.message));
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    await assert.rejects(sendEmail(sendEnv(), message(), { fetch: offline }), (err) => err.code === "email_unavailable" && /reached/.test(err.message));
  });
});

describe("the sign-in email", () => {
  it("has the link in the text, escaped in the HTML, and says it works once for 15 minutes", () => {
    const email = signInEmail({ link: `${LINK}&x="<b>` });
    assert.equal(email.subject, "Your boardpost sign-in link");
    assert.equal(email.tag, "sign_in");
    assert.ok(email.text.includes(`${LINK}&x="<b>`));
    assert.match(email.text, /works once and runs out in 15 minutes/);
    assert.ok(email.html.includes(`${LINK}&amp;x=&quot;&lt;b&gt;`));
    assert.ok(!email.html.includes('"<b>'));
    assert.throws(() => signInEmail({ link: "http://boardpost.app/x" }));
    assert.throws(() => signInEmail({ link: "javascript:alert(1)" }));
  });
});

describe("GET /api/admin/dev/outbox", { skip }, () => {
  async function filled() {
    const db = createD1({ schemaOnly: true });
    for (const [to, n] of [["a@example.com", 1], ["b@example.com", 2], ["a@example.com", 3]]) {
      await sendEmail({ DB: db }, message({ to, subject: `Message ${n}` }), { now: NOW });
    }
    return db;
  }

  it("lists captured emails newest first, filtered by recipient, with a limit", async (t) => {
    quiet(t);
    const db = await filled();
    const list = async (query = "", env = {}) => {
      const res = await handleOutbox(new Request(`https://x.example/api/admin/dev/outbox${query}`), { DB: db, ...env });
      return { status: res.status, body: await res.json() };
    };
    assert.deepEqual((await list()).body.items.map((i) => i.subject), ["Message 3", "Message 2", "Message 1"]);
    assert.deepEqual((await list("?to=A@Example.com")).body.items.map((i) => i.subject), ["Message 3", "Message 1"]);
    assert.deepEqual((await list("?limit=1")).body.items.map((i) => i.subject), ["Message 3"]);
    assert.deepEqual(Object.keys((await list("?limit=1")).body.items[0]), ["id", "to", "subject", "text", "html", "tag", "createdAt"]);
    for (const query of ["?to=nope", "?limit=0", "?limit=51", "?limit=x"]) assert.equal((await list(query)).status, 400, query);
    for (const mode of ["send", "off"]) assert.equal((await list("", { EMAIL_MODE: mode })).status, 404, mode);
  });

  it("is behind the admin sign-in, private, and GET only", async (t) => {
    quiet(t);
    const db = await filled();
    const env = { DB: db, ...accessEnv };
    const signedOut = await handleAdmin(new Request("https://board.example/api/admin/dev/outbox"), env, await accessOptions());
    assert.equal(signedOut.status, 401);
    const signed = await handleAdmin(new Request("https://board.example/api/admin/dev/outbox", { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } }), env, await accessOptions());
    assert.equal(signed.status, 200);
    assert.equal(signed.headers.get("Cache-Control"), "no-store");
    assert.equal((await signed.json()).items.length, 3);
    const inProduction = await handleAdmin(
      new Request("https://board.example/api/admin/dev/outbox", { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } }),
      { ...env, EMAIL_MODE: "send" },
      await accessOptions()
    );
    assert.equal(inProduction.status, 404);
    const post = await handleAdmin(
      new Request("https://board.example/api/admin/dev/outbox", { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await accessToken(), Origin: "https://board.example" } }),
      env,
      await accessOptions()
    );
    assert.equal(post.status, 405);
  });

  it("captured emails are pruned after 7 days", async (t) => {
    quiet(t);
    const db = createD1({ schemaOnly: true });
    await sendEmail({ DB: db }, message({ subject: "old" }), { now: new Date(NOW.getTime() - 7 * 86400000 - 1) });
    await sendEmail({ DB: db }, message({ subject: "new" }), { now: new Date(NOW.getTime() - 7 * 86400000 + 1) });
    assert.equal((await pruneAuth({ DB: db }, { now: NOW })).outbox, 1);
    assert.deepEqual(db.sqlite.prepare("SELECT subject FROM email_outbox").all().map((r) => r.subject), ["new"]);
  });
});

describe("verifyTurnstile", () => {
  const SECRET = "0x4AAAAAAAreal-secret";
  const opts = (fetch, extra = {}) => ({ action: "sign_in", hostname: "boardpost.app", remoteIp: "203.0.113.7", fetch, ...extra });
  const ok = (extra = {}) => json(200, { success: true, action: "sign_in", hostname: "boardpost.app", "error-codes": [], ...extra });

  it("passes a good token, posting secret, response and remoteip as a form", async () => {
    const { fetch, calls } = stubFetch(ok());
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: SECRET }, "tok", opts(fetch)), { ok: true });
    assert.equal(calls[0].url, TURNSTILE_VERIFY_URL);
    assert.equal(calls[0].init.method, "POST");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
    assert.deepEqual(Object.fromEntries(calls[0].body), { secret: SECRET, response: "tok", remoteip: "203.0.113.7" });
  });

  it("fails closed without a secret, and with a test secret off localhost, before any request", async (t) => {
    quiet(t);
    const { fetch, calls } = stubFetch(ok());
    assert.deepEqual(await verifyTurnstile({}, "tok", opts(fetch)), { ok: false, code: "turnstile_unconfigured" });
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: " " }, "tok", opts(fetch)), { ok: false, code: "turnstile_unconfigured" });
    const testSecret = `1x${"0".repeat(33)}AA`;
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: testSecret }, "tok", opts(fetch)), { ok: false, code: "turnstile_unconfigured" });
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: testSecret }, "tok", opts(fetch, { hostname: "staging.boardpost.app" })), { ok: false, code: "turnstile_unconfigured" });
    assert.equal(calls.length, 0);
  });

  it("a test secret works on localhost, where its placeholder action and hostname are accepted", async () => {
    const { fetch } = stubFetch(json(200, { success: true, action: "", hostname: "example.com" }));
    for (const hostname of ["localhost", "127.0.0.1"]) {
      assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: `1x${"0".repeat(33)}AA` }, "XXXX.DUMMY.TOKEN.XXXX", opts(fetch, { hostname })), { ok: true });
    }
    const { fetch: no } = stubFetch(json(200, { success: false, "error-codes": ["invalid-input-response"] }));
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: `2x${"0".repeat(33)}AA` }, "tok", opts(no, { hostname: "localhost" })), { ok: false, code: "turnstile_failed" });
  });

  it("a missing or oversized token is turnstile_missing, with no request", async () => {
    const { fetch, calls } = stubFetch(ok());
    for (const token of [undefined, null, "", 7, "x".repeat(2049)]) {
      assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: SECRET }, token, opts(fetch)), { ok: false, code: "turnstile_missing" }, String(token));
    }
    assert.equal(calls.length, 0);
  });

  it("refuses an unsuccessful answer, or one for another action or hostname", async () => {
    for (const answer of [ok({ success: false }), ok({ success: "true" }), ok({ action: "apply" }), ok({ hostname: "evil.example" }), ok({ hostname: undefined })]) {
      const { fetch } = stubFetch(answer);
      assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: SECRET }, "tok", opts(fetch)), { ok: false, code: "turnstile_failed" });
    }
  });

  it("siteverify errors and timeouts are turnstile_unavailable", async (t) => {
    quiet(t);
    // Even a 5xx whose body looks like a pass is refused.
    const { fetch } = stubFetch(json(500, { success: true, action: "sign_in", hostname: "boardpost.app" }));
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: SECRET }, "tok", opts(fetch)), { ok: false, code: "turnstile_unavailable" });
    const timeout = async () => {
      throw new DOMException("timed out", "TimeoutError");
    };
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: SECRET }, "tok", opts(timeout)), { ok: false, code: "turnstile_unavailable" });
    const garbage = stubFetch(new Response("not json", { status: 200 }));
    assert.deepEqual(await verifyTurnstile({ TURNSTILE_SECRET: SECRET }, "tok", opts(garbage.fetch)), { ok: false, code: "turnstile_unavailable" });
  });
});

describe("email config in wrangler.jsonc", () => {
  const config = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  const scopes = [["dev", config], ...Object.entries(config.env)];

  it("only production sends; dev and staging capture; Resend everywhere", () => {
    assert.deepEqual(
      scopes.map(([name, scope]) => [name, scope.vars.EMAIL_MODE, scope.vars.EMAIL_PROVIDER]),
      [["dev", "capture", "resend"], ["staging", "capture", "resend"], ["production", "send", "resend"]]
    );
  });

  it("the email and Turnstile secrets are never vars, and not required (sign-in fails closed until they're set)", () => {
    for (const [name, scope] of scopes) {
      for (const secret of ["EMAIL_API_KEY", "TURNSTILE_SECRET"]) {
        assert.ok(!(secret in scope.vars), `${name}: ${secret} must be a secret`);
        assert.ok(!(scope.secrets?.required ?? []).includes(secret), `${name}: ${secret} is not required`);
      }
    }
  });
});

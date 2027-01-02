// Phase 3 slice 1, PR 1: the sign-in core (worker/auth/) and migration 0006.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AUTH_LIMITS,
  MAGIC_LINK_TTL_MS,
  SESSION_ABSOLUTE_MS,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  SESSION_TOUCH_MS,
  claimMagicLink,
  clearSessionCookie,
  completeSignIn,
  countAttempt,
  createMagicLink,
  createSession,
  hashToken,
  ipPrefix,
  isTokenShaped,
  newId,
  newToken,
  normalizeEmail,
  pruneAuth,
  readSession,
  readSessionCookie,
  requestIpPrefix,
  revokeSession,
  revokeUserSessions,
  rotateSession,
  sessionCookie,
  signInUser,
} from "../worker/auth/index.js";
import { runNightly } from "../worker/index.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const skip = !hasSqlite && "node:sqlite is not available";
const T0 = new Date("2027-03-01T12:00:00.000Z");
const at = (ms) => new Date(T0.getTime() + ms);
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

const db = () => createD1({ schemaOnly: true });
const rows = (d1, table) => d1.sqlite.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));
const insert = (d1, sql, ...params) => d1.sqlite.prepare(sql).run(...params);

describe("migration 0006: accounts", { skip }, () => {
  const hex = (n) => "a".repeat(n);
  const userId = `usr-${hex(32)}`;

  it("creates the tables and indexes, and events gets created_by_user and an organizer index", () => {
    const d1 = db();
    const names = d1.sqlite.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')").all().map((r) => r.name);
    for (const name of [
      "users", "sessions", "magic_link_tokens", "auth_attempts", "organizations", "organization_members",
      "sessions_user", "sessions_expiry", "magic_link_tokens_expiry", "auth_attempts_window",
      "organizations_status", "organization_members_user", "events_organizer",
    ]) {
      assert.ok(names.includes(name), name);
    }
    const columns = d1.sqlite.prepare("PRAGMA table_info(events)").all().map((c) => c.name);
    assert.ok(columns.includes("created_by_user"));
  });

  it("users: ids are usr- plus 32 hex, emails are stored lowercased and trimmed, and unique", () => {
    const d1 = db();
    const add = (id, email) => () => insert(d1, "INSERT INTO users (id, email, created_at) VALUES (?, ?, 'x')", id, email);
    add(userId, "a@example.com")();
    assert.throws(add(`usr-${"b".repeat(32)}`, "a@example.com"), /UNIQUE/);
    assert.throws(add(`usr-${"c".repeat(32)}`, "A@example.com"), /CHECK/);
    assert.throws(add(`usr-${"c".repeat(32)}`, " c@example.com"), /CHECK/);
    assert.throws(add(`usr-${"c".repeat(32)}`, "@example.com"), /CHECK/);
    assert.throws(add(`usr-${"g".repeat(32)}`, "g@example.com"), /CHECK/);
    assert.throws(add(`usr-${"c".repeat(31)}`, "h@example.com"), /CHECK/);
    assert.throws(add(`org-${"c".repeat(32)}`, "i@example.com"), /CHECK/);
  });

  it("tokens are stored as 64-character lowercase hex hashes only", () => {
    const d1 = db();
    const link = (hash) => () =>
      insert(d1, "INSERT INTO magic_link_tokens (token_hash, email, purpose, created_at, expires_at) VALUES (?, 'a@example.com', 'sign_in', 'x', 'y')", hash);
    link("0".repeat(64))();
    assert.throws(link("A".repeat(64)), /CHECK/);
    assert.throws(link("0".repeat(63)), /CHECK/);
    assert.throws(link(newToken().padEnd(64, "0")), /CHECK/);
    assert.throws(
      () => insert(d1, "INSERT INTO magic_link_tokens (token_hash, email, purpose, created_at, expires_at) VALUES (?, 'a@example.com', 'login', 'x', 'y')", "1".repeat(64)),
      /CHECK/
    );
  });

  it("organizations: a named org needs a name, a solo org may have none; status is one of four", () => {
    const d1 = db();
    const org = (id, name, solo, status = "applied") => () =>
      insert(d1, "INSERT INTO organizations (id, name, solo, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')", id, name, solo, status);
    org(`org-${"1".repeat(32)}`, null, 1)();
    org(`org-${"2".repeat(32)}`, "Valley Velo", 0)();
    assert.throws(org(`org-${"3".repeat(32)}`, null, 0), /CHECK/);
    assert.throws(org(`org-${"4".repeat(32)}`, "   ", 0), /CHECK/);
    assert.throws(org(`org-${"5".repeat(32)}`, "X", 2), /CHECK/);
    assert.throws(org(`org-${"6".repeat(32)}`, "X", 0, "pending"), /CHECK/);
    ["approved", "rejected", "suspended"].forEach((status, i) => org(`org-${String(i)}${"7".repeat(31)}`, "X", 0, status)());
  });

  it("members: owner or staff, one row per person per org, removed with the org or the user", () => {
    const d1 = db();
    const orgId = `org-${"1".repeat(32)}`;
    insert(d1, "INSERT INTO users (id, email, created_at) VALUES (?, 'a@example.com', 'x')", userId);
    insert(d1, "INSERT INTO organizations (id, solo, created_at, updated_at) VALUES (?, 1, 'x', 'x')", orgId);
    const member = (role) => () => insert(d1, "INSERT INTO organization_members (org_id, user_id, role, invited_at) VALUES (?, ?, ?, 'x')", orgId, userId, role);
    assert.throws(member("admin"), /CHECK/);
    member("owner")();
    assert.throws(member("staff"), /UNIQUE|PRIMARY KEY/);
    assert.throws(
      () => insert(d1, "INSERT INTO organization_members (org_id, user_id, role, invited_at) VALUES (?, 'usr-nobody', 'staff', 'x')", orgId),
      /FOREIGN KEY/
    );
    insert(d1, "DELETE FROM users WHERE id = ?", userId);
    assert.deepEqual(rows(d1, "organization_members"), []);
  });

  it("sessions go with their user", async () => {
    const d1 = db();
    const user = await signInUser(d1, "a@example.com", { now: T0 });
    await createSession(d1, { userId: user.id, now: T0 });
    insert(d1, "DELETE FROM users WHERE id = ?", user.id);
    assert.deepEqual(rows(d1, "sessions"), []);
  });
});

describe("auth: tokens and ids", () => {
  it("tokens are 43 base64url characters and don't repeat", () => {
    const seen = new Set(Array.from({ length: 200 }, newToken));
    assert.equal(seen.size, 200);
    for (const token of seen) assert.ok(isTokenShaped(token), token);
    for (const bad of [null, "", "x".repeat(42), "x".repeat(44), `${"x".repeat(42)}=`, `${"x".repeat(42)}+`]) assert.equal(isTokenShaped(bad), false, String(bad));
  });

  it("hashToken is SHA-256 in lowercase hex", async () => {
    assert.equal(await hashToken("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("ids are a prefix and 32 hex characters", () => {
    assert.match(newId("usr"), /^usr-[0-9a-f]{32}$/);
    assert.notEqual(newId("ses"), newId("ses"));
  });
});

describe("auth: email and IP prefix", () => {
  it("normalizeEmail trims and lowercases, and refuses what can't be a plain address", () => {
    assert.equal(normalizeEmail("  Rider@Example.COM "), "rider@example.com");
    assert.equal(normalizeEmail("a.b+c@sub.example.org"), "a.b+c@sub.example.org");
    assert.equal(normalizeEmail("josé@exämple.de"), "josé@exämple.de");
    for (const bad of [
      null, 7, "", "rider", "@example.com", "rider@", "rider@example", "a b@example.com", "a@@example.com", "a@b@example.com",
      "a@exa mple.com", "a\u0000@example.com", `${"a".repeat(250)}@x.io`,
      "a@b..c", "a@.b.c", "a@b.c.", ".a@b.c", "a.@b.c", "a..b@c.de", // empty dot-separated parts
      "a@b.c\u200b", "a\u200d@b.c", "a@b\u2060.c", "a\u00a0b@c.de", // invisible and separator characters
      "<a@b.c>", "a@b.c>", "\"a\"@b.c", "a,b@c.de", "a;b@c.de", "a:b@c.de", "a(b)@c.de", "a[b]@c.de", "a\\b@c.de",
      "a@b.c\r\nBcc: x@y.z",
    ]) {
      assert.equal(normalizeEmail(bad), null, JSON.stringify(bad));
    }
  });

  it("ipPrefix keeps an IPv4 address, maps ::ffff:a.b.c.d to it, and cuts other IPv6 to its /64", () => {
    const cases = {
      "203.0.113.7": "203.0.113.7",
      "0.0.0.0": "0.0.0.0",
      "255.255.255.255": "255.255.255.255",
      " 198.51.100.2 ": "198.51.100.2",
      "::ffff:203.0.113.7": "203.0.113.7",
      "::FFFF:cb00:7107": "203.0.113.7",
      "0:0:0:0:0:ffff:203.0.113.7": "203.0.113.7",
      "2001:db8:0:1:aaaa:bbbb:cccc:dddd": "2001:db8:0:1::/64",
      "2001:0DB8:0000:0001:0:0:0:1": "2001:db8:0:1::/64",
      "2001:db8::1": "2001:db8:0:0::/64",
      "2001:db8:0:1::": "2001:db8:0:1::/64",
      "1:2:3:4:5:6:1.2.3.4": "1:2:3:4::/64",
      "::1": "0:0:0:0::/64",
      "::": "0:0:0:0::/64",
    };
    for (const [ip, prefix] of Object.entries(cases)) assert.equal(ipPrefix(ip), prefix, ip);
    for (const bad of [
      null, "", "localhost", "1.2.3", "1.2.3.4.5", "256.0.0.1", "1.256.0.0", "999.999.999.999", "01.2.3.4", "1.2.3.04", "1..2.3", "55555", "-1.2.3.4",
      "2001:db8:::1", "2001::db8::1", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:", ":1:2:3:4:5:6:7", "g::1", "12345::1",
      "1:2:3:4::5:6:7:8", "::1:2:3:4:5:6:7:8", "::ffff:999.1.1.1", "::ffff:1.2.3", "1:2:3:4:5:6:7:1.2.3.4", "1.2.3.4::1",
    ]) {
      assert.equal(ipPrefix(bad), null, String(bad));
    }
  });

  it("requestIpPrefix reads CF-Connecting-IP only", () => {
    assert.equal(requestIpPrefix(new Request("https://x.example", { headers: { "CF-Connecting-IP": "198.51.100.2", "X-Forwarded-For": "1.1.1.1" } })), "198.51.100.2");
    assert.equal(requestIpPrefix(new Request("https://x.example", { headers: { "X-Forwarded-For": "1.1.1.1" } })), null);
  });
});

describe("auth: magic links", { skip }, () => {
  it("stores only the hash, and the link works once", async () => {
    const d1 = db();
    const { token, expiresAt } = await createMagicLink(d1, { email: "a@example.com", ipPrefix: "203.0.113.7", now: T0 });
    assert.equal(expiresAt, at(MAGIC_LINK_TTL_MS).toISOString());
    const [stored] = rows(d1, "magic_link_tokens");
    assert.equal(stored.token_hash, await hashToken(token));
    assert.ok(!JSON.stringify(rows(d1, "magic_link_tokens")).includes(token), "the token itself is never stored");
    assert.deepEqual(await claimMagicLink(d1, token, { now: at(MIN) }), { email: "a@example.com", purpose: "sign_in", inviteId: null });
    assert.equal(await claimMagicLink(d1, token, { now: at(2 * MIN) }), null);
    assert.equal(rows(d1, "magic_link_tokens")[0].used_at, at(MIN).toISOString());
  });

  it("runs out after 15 minutes (the last millisecond still works)", async () => {
    const d1 = db();
    const a = await createMagicLink(d1, { email: "a@example.com", now: T0 });
    const b = await createMagicLink(d1, { email: "a@example.com", now: T0 });
    assert.equal(await claimMagicLink(d1, a.token, { now: at(MAGIC_LINK_TTL_MS) }), null);
    assert.ok(await claimMagicLink(d1, b.token, { now: at(MAGIC_LINK_TTL_MS - 1) }));
  });

  it("a newer link doesn't cancel an older one", async () => {
    const d1 = db();
    const first = await createMagicLink(d1, { email: "a@example.com", now: T0 });
    await createMagicLink(d1, { email: "a@example.com", now: at(MIN) });
    assert.ok(await claimMagicLink(d1, first.token, { now: at(2 * MIN) }));
  });

  it("unknown or malformed tokens are null, with no query for a malformed one", async () => {
    const d1 = db();
    assert.equal(await claimMagicLink(d1, newToken(), { now: T0 }), null);
    const before = d1.queries.length;
    for (const bad of [undefined, "", "short", `${"x".repeat(43)}'`]) assert.equal(await claimMagicLink(d1, bad, { now: T0 }), null);
    assert.equal(d1.queries.length, before);
  });

  it("two clicks at once: exactly one claims the link", async () => {
    const d1 = db();
    const { token } = await createMagicLink(d1, { email: "a@example.com", now: T0 });
    const results = await Promise.all([claimMagicLink(d1, token, { now: at(MIN) }), claimMagicLink(d1, token, { now: at(MIN) })]);
    assert.equal(results.filter(Boolean).length, 1);
  });

  it("keeps the purpose and invite id, and refuses an unknown purpose", async () => {
    const d1 = db();
    const { token } = await createMagicLink(d1, { email: "a@example.com", purpose: "invite", inviteId: "inv-1", now: T0 });
    assert.deepEqual(await claimMagicLink(d1, token, { now: T0 }), { email: "a@example.com", purpose: "invite", inviteId: "inv-1" });
    await assert.rejects(createMagicLink(d1, { email: "a@example.com", purpose: "login", now: T0 }), /Unknown magic link purpose/);
  });
});

describe("auth: users and completing a sign-in", { skip }, () => {
  it("the first sign-in creates the user; later ones reuse it and update last_sign_in_at", async () => {
    const d1 = db();
    const first = await signInUser(d1, "a@example.com", { now: T0 });
    assert.match(first.id, /^usr-[0-9a-f]{32}$/);
    const again = await signInUser(d1, "a@example.com", { now: at(DAY) });
    assert.equal(again.id, first.id);
    const [user] = rows(d1, "users");
    assert.deepEqual([user.created_at, user.last_sign_in_at], [T0.toISOString(), at(DAY).toISOString()]);
  });

  it("a disabled user gets null and last_sign_in_at doesn't move", async () => {
    const d1 = db();
    await signInUser(d1, "a@example.com", { now: T0 });
    insert(d1, "UPDATE users SET disabled_at = ?", T0.toISOString());
    assert.equal(await signInUser(d1, "a@example.com", { now: at(DAY) }), null);
    assert.equal(rows(d1, "users")[0].last_sign_in_at, T0.toISOString());
  });

  it("completeSignIn: link → user → session, and the link is then used up", async () => {
    const d1 = db();
    const { token: link } = await createMagicLink(d1, { email: "a@example.com", now: T0 });
    const done = await completeSignIn(d1, link, { ipPrefix: "203.0.113.7", userAgent: "UA", now: at(MIN) });
    assert.equal(done.user.email, "a@example.com");
    assert.equal(done.purpose, "sign_in");
    assert.ok(isTokenShaped(done.token));
    assert.equal((await readSession(d1, done.token, { now: at(2 * MIN) })).user.id, done.user.id);
    assert.deepEqual(await completeSignIn(d1, link, { now: at(2 * MIN) }), { error: "invalid_link" });
    assert.equal(rows(d1, "sessions").length, 1);
  });

  it("completeSignIn for a disabled user: no session, and the link is still used up", async () => {
    const d1 = db();
    await signInUser(d1, "a@example.com", { now: T0 });
    insert(d1, "UPDATE users SET disabled_at = ?", T0.toISOString());
    const { token: link } = await createMagicLink(d1, { email: "a@example.com", now: T0 });
    assert.deepEqual(await completeSignIn(d1, link, { now: at(MIN) }), { error: "disabled" });
    assert.deepEqual(rows(d1, "sessions"), []);
    assert.ok(rows(d1, "magic_link_tokens")[0].used_at);
  });
});

describe("auth: sessions", { skip }, () => {
  async function signedIn(now = T0) {
    const d1 = db();
    const user = await signInUser(d1, "a@example.com", { now });
    const { token, session } = await createSession(d1, { userId: user.id, ipPrefix: "203.0.113.7", userAgent: "x".repeat(300), now });
    return { d1, user, token, session };
  }

  it("a new session: 30-day idle expiry, 90-day absolute, only the hash stored, the user agent cut to 200", async () => {
    const { d1, token, session } = await signedIn();
    assert.deepEqual([session.expiresAt, session.absoluteExpiresAt], [at(SESSION_IDLE_MS).toISOString(), at(SESSION_ABSOLUTE_MS).toISOString()]);
    const [stored] = rows(d1, "sessions");
    assert.equal(stored.token_hash, await hashToken(token));
    assert.ok(!JSON.stringify(stored).includes(token));
    assert.equal(stored.user_agent.length, 200);
    assert.match(stored.id, /^ses-[0-9a-f]{32}$/);
  });

  it("reads back the user; use within a day writes nothing, after a day pushes the idle expiry", async () => {
    const { d1, user, token } = await signedIn();
    const soon = await readSession(d1, token, { now: at(SESSION_TOUCH_MS - 1) });
    assert.deepEqual([soon.user, soon.refreshed], [{ id: user.id, email: "a@example.com" }, false]);
    assert.equal(rows(d1, "sessions")[0].last_seen_at, T0.toISOString());
    const later = await readSession(d1, token, { now: at(SESSION_TOUCH_MS) });
    assert.equal(later.refreshed, true);
    assert.equal(later.session.expiresAt, at(SESSION_TOUCH_MS + SESSION_IDLE_MS).toISOString());
    assert.deepEqual([rows(d1, "sessions")[0].last_seen_at, rows(d1, "sessions")[0].expires_at], [at(SESSION_TOUCH_MS).toISOString(), later.session.expiresAt]);
  });

  it("ends after 30 idle days, exactly", async () => {
    const { d1, token } = await signedIn();
    assert.ok(await readSession(d1, token, { now: at(SESSION_IDLE_MS - 1) }));
    const other = await signedIn();
    assert.equal(await readSession(other.d1, other.token, { now: at(SESSION_IDLE_MS) }), null);
  });

  it("use never pushes past the 90-day absolute expiry, and the session ends there", async () => {
    const { d1, token } = await signedIn();
    let last;
    for (let day = 25; day < 90; day += 25) last = await readSession(d1, token, { now: at(day * DAY) });
    assert.equal(last.session.expiresAt, at(SESSION_ABSOLUTE_MS).toISOString());
    assert.ok(await readSession(d1, token, { now: at(SESSION_ABSOLUTE_MS - 1) }));
    assert.equal(await readSession(d1, token, { now: at(SESSION_ABSOLUTE_MS) }), null);
  });

  it("a sign out between the read and the daily touch: null, and the session stays signed out", async () => {
    const { d1, token } = await signedIn();
    const racing = Object.create(d1);
    racing.prepare = (sql) => {
      const stmt = d1.prepare(sql);
      if (!sql.startsWith("UPDATE sessions SET last_seen_at")) return stmt;
      return {
        bind: (...values) => {
          const bound = stmt.bind(...values);
          return {
            run: async () => {
              d1.sqlite.exec(`UPDATE sessions SET revoked_at = '${at(SESSION_TOUCH_MS).toISOString()}'`);
              return bound.run();
            },
          };
        },
      };
    };
    assert.equal(await readSession(racing, token, { now: at(SESSION_TOUCH_MS) }), null);
    const [stored] = rows(d1, "sessions");
    assert.deepEqual([stored.last_seen_at, stored.expires_at], [T0.toISOString(), at(SESSION_IDLE_MS).toISOString()], "the touch didn't land");
    assert.ok(stored.revoked_at);
  });

  it("the absolute expiry holds even if a row's idle expiry were past it", async () => {
    const { d1, token } = await signedIn();
    // Seen an hour before the absolute expiry, so neither read below pushes expires_at.
    insert(d1, "UPDATE sessions SET expires_at = ?, last_seen_at = ?", at(SESSION_ABSOLUTE_MS + DAY).toISOString(), at(SESSION_ABSOLUTE_MS - 60 * MIN).toISOString());
    assert.ok(await readSession(d1, token, { now: at(SESSION_ABSOLUTE_MS - 1) }));
    assert.equal(await readSession(d1, token, { now: at(SESSION_ABSOLUTE_MS) }), null);
  });

  it("sign out ends it; a disabled user's sessions stop working; malformed cookies are null", async () => {
    const { d1, user, token } = await signedIn();
    const second = await createSession(d1, { userId: user.id, now: T0 });
    assert.equal(await revokeSession(d1, token, { now: at(MIN) }), true);
    assert.equal(await revokeSession(d1, token, { now: at(MIN) }), false);
    assert.equal(await readSession(d1, token, { now: at(MIN) }), null);
    assert.ok(await readSession(d1, second.token, { now: at(MIN) }));
    insert(d1, "UPDATE users SET disabled_at = ?", at(MIN).toISOString());
    assert.equal(await readSession(d1, second.token, { now: at(2 * MIN) }), null);
    assert.equal(await readSession(d1, "nope", { now: T0 }), null);
    assert.equal(await revokeSession(d1, "nope", { now: T0 }), false);
  });

  it("sign out everywhere ends every live session of that user only", async () => {
    const { d1, user, token } = await signedIn();
    await createSession(d1, { userId: user.id, now: T0 });
    const other = await signInUser(d1, "b@example.com", { now: T0 });
    const theirs = await createSession(d1, { userId: other.id, now: T0 });
    assert.equal(await revokeUserSessions(d1, user.id, { now: at(MIN) }), 2);
    assert.equal(await readSession(d1, token, { now: at(MIN) }), null);
    assert.ok(await readSession(d1, theirs.token, { now: at(MIN) }));
  });

  it("rotation: the old token stops at once, the new one works and keeps the absolute expiry", async () => {
    const { d1, user, token, session } = await signedIn();
    const rotated = await rotateSession(d1, token, { now: at(10 * DAY) });
    assert.notEqual(rotated.token, token);
    assert.equal(await readSession(d1, token, { now: at(10 * DAY) }), null);
    const read = await readSession(d1, rotated.token, { now: at(10 * DAY) });
    assert.equal(read.user.id, user.id);
    assert.equal(read.session.absoluteExpiresAt, session.absoluteExpiresAt);
    assert.equal(read.session.expiresAt, at(40 * DAY).toISOString());
    assert.equal(await rotateSession(d1, token, { now: at(10 * DAY) }), null, "a revoked token can't rotate");
  });

  it("rotation near the absolute expiry doesn't extend it", async () => {
    const { d1, token } = await signedIn();
    for (const day of [25, 50, 75]) assert.ok(await readSession(d1, token, { now: at(day * DAY) }));
    const rotated = await rotateSession(d1, token, { now: at(SESSION_ABSOLUTE_MS - DAY) });
    assert.equal(rotated.session.expiresAt, at(SESSION_ABSOLUTE_MS).toISOString());
    assert.equal(await readSession(d1, rotated.token, { now: at(SESSION_ABSOLUTE_MS) }), null);
  });

  it("rotation racing a sign out: no new session is written", async () => {
    const { d1, token } = await signedIn();
    const racing = Object.create(d1);
    racing.batch = async (statements) => {
      d1.sqlite.exec(`UPDATE sessions SET revoked_at = '${at(MIN).toISOString()}'`);
      return d1.batch(statements);
    };
    assert.equal(await rotateSession(racing, token, { now: at(MIN) }), null);
    assert.equal(rows(d1, "sessions").length, 1);
  });
});

describe("auth: the session cookie", () => {
  it("is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, with no Domain, and Max-Age to the expiry", () => {
    const token = newToken();
    const cookie = sessionCookie(token, at(SESSION_IDLE_MS).toISOString(), { now: T0 });
    assert.equal(cookie, `${SESSION_COOKIE}=${token}; Max-Age=${SESSION_IDLE_MS / 1000}; Path=/; HttpOnly; Secure; SameSite=Lax`);
    assert.ok(SESSION_COOKIE.startsWith("__Host-"));
    assert.ok(!/domain=/i.test(cookie));
    assert.equal(clearSessionCookie(), `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`);
    assert.throws(() => sessionCookie("x; Domain=evil.example", T0.toISOString(), { now: T0 }));
  });

  it("reads the token from the Cookie header and ignores other or malformed cookies", () => {
    const token = newToken();
    const read = (cookie) => readSessionCookie(new Request("https://x.example", { headers: cookie ? { Cookie: cookie } : {} }));
    assert.equal(read(`theme=dark; ${SESSION_COOKIE}=${token}; other=1`), token);
    assert.equal(read(`${SESSION_COOKIE}=short; ${SESSION_COOKIE}=${token}`), token);
    assert.equal(read(`bp_session=${token}`), null);
    assert.equal(read(`${SESSION_COOKIE}=`), null);
    assert.equal(read(null), null);
  });
});

describe("auth: hourly limits", { skip }, () => {
  it("allows the limit, refuses the next, and resets on the next hour", async () => {
    const d1 = db();
    const { limit } = AUTH_LIMITS.link_email;
    for (let i = 1; i <= limit; i++) assert.equal((await countAttempt(d1, "link_email", "a@example.com", { now: at(i * MIN) })).allowed, true);
    const over = await countAttempt(d1, "link_email", "a@example.com", { now: at(30 * MIN) });
    assert.deepEqual([over.allowed, over.count, over.limit, over.retryAfterSeconds], [false, limit + 1, limit, 30 * 60]);
    assert.equal((await countAttempt(d1, "link_email", "b@example.com", { now: at(30 * MIN) })).allowed, true, "per subject");
    assert.equal((await countAttempt(d1, "link_ip", "a@example.com", { now: at(30 * MIN) })).allowed, true, "per limit");
    assert.equal((await countAttempt(d1, "link_email", "a@example.com", { now: at(60 * MIN) })).allowed, true, "new window");
  });

  it("a missing subject shares one bucket; an unknown limit throws", async () => {
    const d1 = db();
    for (let i = 0; i < AUTH_LIMITS.verify_fail_ip.limit; i++) await countAttempt(d1, "verify_fail_ip", null, { now: T0 });
    assert.equal((await countAttempt(d1, "verify_fail_ip", undefined, { now: T0 })).allowed, false);
    await assert.rejects(countAttempt(d1, "nope", "x", { now: T0 }), /Unknown auth limit/);
  });

  it("the limits: 5 links per email, 20 per IP, 10 failed verifies per IP an hour; 5 applications per user a day", () => {
    assert.deepEqual(
      Object.fromEntries(Object.entries(AUTH_LIMITS).map(([name, rule]) => [name, [rule.limit, rule.windowMs]])),
      { link_email: [5, 3600000], link_ip: [20, 3600000], verify_fail_ip: [10, 3600000], apply_user: [5, 86400000] }
    );
  });
});

describe("auth: nightly cleanup", { skip }, () => {
  it("drops links a day after expiry, attempts after two days, sessions 30 days after they end", async () => {
    const d1 = db();
    const now = at(100 * DAY);
    await createMagicLink(d1, { email: "old@example.com", now: at(100 * DAY - DAY - MAGIC_LINK_TTL_MS - 1) });
    await createMagicLink(d1, { email: "new@example.com", now: at(100 * DAY - DAY) });
    await countAttempt(d1, "link_ip", "x", { now: at(97 * DAY) });
    await countAttempt(d1, "link_ip", "x", { now: at(99 * DAY) });
    const user = await signInUser(d1, "a@example.com", { now: T0 });
    await createSession(d1, { userId: user.id, now: at(100 * DAY - SESSION_IDLE_MS - 30 * DAY - 1) }); // idle-expired 30 days + 1 ms ago
    const live = await createSession(d1, { userId: user.id, now: at(99 * DAY) });
    const signedOut = await createSession(d1, { userId: user.id, now: at(80 * DAY) });
    await revokeSession(d1, signedOut.token, { now: at(80 * DAY) }); // ended 20 days ago: kept
    assert.deepEqual(await pruneAuth({ DB: d1 }, { now }), { magicLinks: 1, attempts: 1, sessions: 1, outbox: 0 });
    assert.deepEqual(rows(d1, "magic_link_tokens").map((r) => r.email), ["new@example.com"]);
    assert.equal(rows(d1, "auth_attempts").length, 1);
    assert.deepEqual(rows(d1, "sessions").map((r) => r.id).sort(), [live.session.id, signedOut.session.id].sort());
    assert.deepEqual(await pruneAuth({}, { now }), { skipped: "db_not_configured" });
  });

  it("runs with the other nightly jobs", async (t) => {
    t.mock.method(console, "log", () => {});
    const report = await runNightly({ DB: db() }, { now: T0, githubFetch: async () => new Response("{}") });
    assert.deepEqual(report.authPrune, { magicLinks: 0, attempts: 0, sessions: 0, outbox: 0 });
  });
});

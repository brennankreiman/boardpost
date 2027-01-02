/**
 * Signed-in sessions (sessions, migrations/0006_accounts.sql).
 *
 * The browser holds the token in the session cookie (cookies.js); D1 holds its hash. A session
 * ends at the first of: SESSION_IDLE_MS without use, SESSION_ABSOLUTE_MS after sign-in, sign out
 * (revoked_at), or the user being disabled. Use pushes the idle expiry forward, written at most
 * once per SESSION_TOUCH_MS to save D1 writes, and never past the absolute expiry.
 */

import { hashToken, isTokenShaped, newId, newToken } from "./tokens.js";

export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_MS = 24 * 60 * 60 * 1000;
export const MAX_USER_AGENT_CHARS = 200;

const SESSION_SELECT =
  "SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, s.absolute_expires_at, s.revoked_at, " +
  "u.email, u.disabled_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?";
const INSERT_SQL =
  "INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at, expires_at, absolute_expires_at, ip_prefix, user_agent) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";

const iso = (ms) => new Date(ms).toISOString();

function userAgentOf(value) {
  return typeof value === "string" && value ? value.slice(0, MAX_USER_AGENT_CHARS) : null;
}

/**
 * A new session for `userId`.
 * @returns {Promise<{ token: string, session: { id: string, userId: string, expiresAt: string, absoluteExpiresAt: string } }>}
 */
export async function createSession(db, { userId, ipPrefix = null, userAgent = null, now }) {
  const token = newToken();
  const id = newId("ses");
  const at = now.getTime();
  const absoluteExpiresAt = iso(at + SESSION_ABSOLUTE_MS);
  const expiresAt = iso(Math.min(at + SESSION_IDLE_MS, at + SESSION_ABSOLUTE_MS));
  await db
    .prepare(INSERT_SQL)
    .bind(id, userId, await hashToken(token), iso(at), iso(at), expiresAt, absoluteExpiresAt, ipPrefix, userAgentOf(userAgent))
    .run();
  return { token, session: { id, userId, expiresAt, absoluteExpiresAt } };
}

/**
 * The session and user for a cookie token, or null when it isn't a live session.
 * `refreshed` is true when this call pushed the idle expiry forward (the caller then re-sends the
 * cookie with the new Max-Age).
 * @returns {Promise<{ session: object, user: { id: string, email: string }, refreshed: boolean } | null>}
 */
export async function readSession(db, token, { now }) {
  if (!isTokenShaped(token)) return null;
  const row = await db.prepare(SESSION_SELECT).bind(await hashToken(token)).first();
  const stamp = now.toISOString();
  if (!row || row.revoked_at || row.disabled_at || row.expires_at <= stamp || row.absolute_expires_at <= stamp) return null;

  let { expires_at: expiresAt, last_seen_at: lastSeenAt } = row;
  let refreshed = false;
  if (now.getTime() - Date.parse(row.last_seen_at) >= SESSION_TOUCH_MS) {
    const next = iso(Math.min(now.getTime() + SESSION_IDLE_MS, Date.parse(row.absolute_expires_at)));
    const result = await db
      .prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(stamp, next, row.id)
      .run();
    if ((result?.meta?.changes ?? 0) !== 1) return null; // signed out meanwhile
    expiresAt = next;
    lastSeenAt = stamp;
    refreshed = true;
  }
  return {
    session: {
      id: row.id,
      userId: row.user_id,
      createdAt: row.created_at,
      lastSeenAt,
      expiresAt,
      absoluteExpiresAt: row.absolute_expires_at,
    },
    user: { id: row.user_id, email: row.email },
    refreshed,
  };
}

/**
 * Replaces a live session with a new token (after sign-in to an existing browser, accepting an
 * invite, or a role change). The old token stops working at once; the new session keeps the old
 * one's absolute expiry, so rotation never extends a sign-in. null when `token` isn't live.
 */
export async function rotateSession(db, token, { ipPrefix = null, userAgent = null, now }) {
  const current = await readSession(db, token, { now });
  if (!current) return null;
  const next = newToken();
  const id = newId("ses");
  const stamp = now.toISOString();
  const absoluteExpiresAt = current.session.absoluteExpiresAt;
  const expiresAt = iso(Math.min(now.getTime() + SESSION_IDLE_MS, Date.parse(absoluteExpiresAt)));
  // One batch: the new row is written only if the revoke changed exactly one row.
  const [revoked] = await db.batch([
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(stamp, current.session.id),
    db
      .prepare(
        "INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at, expires_at, absolute_expires_at, ip_prefix, user_agent) " +
          "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1"
      )
      .bind(id, current.user.id, await hashToken(next), stamp, stamp, expiresAt, absoluteExpiresAt, ipPrefix, userAgentOf(userAgent)),
  ]);
  if ((revoked?.meta?.changes ?? 0) !== 1) return null;
  return { token: next, session: { id, userId: current.user.id, expiresAt, absoluteExpiresAt } };
}

/** Sign out: ends the session for this token. True when a live session was ended. */
export async function revokeSession(db, token, { now }) {
  if (!isTokenShaped(token)) return false;
  const result = await db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
    .bind(now.toISOString(), await hashToken(token))
    .run();
  return (result?.meta?.changes ?? 0) === 1;
}

/** Sign out everywhere, or an admin disabling the user: ends all of the user's sessions. */
export async function revokeUserSessions(db, userId, { now }) {
  const result = await db
    .prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
    .bind(now.toISOString(), userId)
    .run();
  return result?.meta?.changes ?? 0;
}

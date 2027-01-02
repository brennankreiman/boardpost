/**
 * Users (migrations/0006_accounts.sql) and completing a sign-in.
 */

import { claimMagicLink } from "./magic-link.js";
import { createSession } from "./sessions.js";
import { newId } from "./tokens.js";

/**
 * The user for a verified email, created on first sign-in; last_sign_in_at is updated.
 * null when the user is disabled.
 */
export async function signInUser(db, email, { now }) {
  const stamp = now.toISOString();
  const row = await db
    .prepare(
      "INSERT INTO users (id, email, created_at, last_sign_in_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT (email) DO UPDATE SET last_sign_in_at = excluded.last_sign_in_at WHERE users.disabled_at IS NULL " +
        "RETURNING id, email, created_at"
    )
    .bind(newId("usr"), email, stamp, stamp)
    .first();
  return row ? { id: row.id, email: row.email, createdAt: row.created_at } : null;
}

/**
 * The emailed link's POST: uses up the link, then signs the user in with a new session.
 * Errors are codes, never thrown, so the route can answer with one fixed message:
 *   invalid_link  unknown, malformed, expired or already used
 *   disabled      the user is disabled (the link is still used up)
 * @returns {Promise<{ user, session, token, purpose, inviteId } | { error: "invalid_link" | "disabled" }>}
 */
export async function completeSignIn(db, linkToken, { ipPrefix = null, userAgent = null, now }) {
  // The link is used up before the session exists: if a later step fails, the person asks for
  // a new link. That's the safe side (a link can never sign in twice) and accepted.
  const link = await claimMagicLink(db, linkToken, { now });
  if (!link) return { error: "invalid_link" };
  const user = await signInUser(db, link.email, { now });
  if (!user) return { error: "disabled" };
  const { token, session } = await createSession(db, { userId: user.id, ipPrefix, userAgent, now });
  return { user, session, token, purpose: link.purpose, inviteId: link.inviteId };
}

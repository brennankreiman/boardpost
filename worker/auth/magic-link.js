/**
 * Emailed sign-in links (magic_link_tokens, migrations/0006_accounts.sql).
 *
 * A link is good for MAGIC_LINK_TTL_MS and for one use. A newer link doesn't cancel older ones;
 * each still runs out on its own. Claiming is one guarded UPDATE, so two clicks racing each
 * other can't both sign in.
 */

import { hashToken, isTokenShaped, newToken } from "./tokens.js";

export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
export const MAGIC_LINK_PURPOSES = Object.freeze(["sign_in", "invite"]);

/**
 * Stores a new link for `email` (already normalized) and returns the token to email.
 * @returns {Promise<{ token: string, expiresAt: string }>}
 */
export async function createMagicLink(db, { email, purpose = "sign_in", inviteId = null, ipPrefix = null, now }) {
  if (!MAGIC_LINK_PURPOSES.includes(purpose)) throw new Error(`Unknown magic link purpose: ${purpose}`);
  const token = newToken();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + MAGIC_LINK_TTL_MS).toISOString();
  await db
    .prepare(
      "INSERT INTO magic_link_tokens (token_hash, email, purpose, invite_id, created_at, expires_at, ip_prefix) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(await hashToken(token), email, purpose, inviteId, createdAt, expiresAt, ipPrefix)
    .run();
  return { token, expiresAt };
}

/**
 * Uses up a link. Returns what it was for, or null when the token is unknown, malformed,
 * expired or already used (one answer for all four, so a caller can't tell them apart).
 * @returns {Promise<{ email: string, purpose: string, inviteId: string | null } | null>}
 */
export async function claimMagicLink(db, token, { now }) {
  if (!isTokenShaped(token)) return null;
  const stamp = now.toISOString();
  const row = await db
    .prepare(
      "UPDATE magic_link_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? " +
        "RETURNING email, purpose, invite_id"
    )
    .bind(stamp, await hashToken(token), stamp)
    .first();
  return row ? { email: row.email, purpose: row.purpose, inviteId: row.invite_id ?? null } : null;
}

/**
 * Nightly cleanup of sign-in records (run by runNightly in worker/index.js).
 *   magic_link_tokens  a day after they expire
 *   auth_attempts      windows older than two days
 *   sessions           30 days after they ended (expired, or signed out), kept that long for support
 *   email_outbox       captured emails after 7 days (capture mode only writes them)
 */

export const SESSION_RETENTION_DAYS = 30;
export const OUTBOX_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function pruneAuth(env, { now = new Date() } = {}) {
  if (!env?.DB) return { skipped: "db_not_configured" };
  const at = now.getTime();
  const iso = (ms) => new Date(ms).toISOString();
  const sessionCutoff = iso(at - SESSION_RETENTION_DAYS * DAY_MS);
  const [tokens, attempts, sessions, outbox] = await env.DB.batch([
    env.DB.prepare("DELETE FROM magic_link_tokens WHERE expires_at < ?").bind(iso(at - DAY_MS)),
    env.DB.prepare("DELETE FROM auth_attempts WHERE window_start < ?").bind(iso(at - 2 * DAY_MS)),
    env.DB
      .prepare("DELETE FROM sessions WHERE revoked_at < ? OR expires_at < ? OR absolute_expires_at < ?")
      .bind(sessionCutoff, sessionCutoff, sessionCutoff),
    env.DB.prepare("DELETE FROM email_outbox WHERE created_at < ?").bind(iso(at - OUTBOX_RETENTION_DAYS * DAY_MS)),
  ]);
  return {
    magicLinks: tokens?.meta?.changes ?? 0,
    attempts: attempts?.meta?.changes ?? 0,
    sessions: sessions?.meta?.changes ?? 0,
    outbox: outbox?.meta?.changes ?? 0,
  };
}

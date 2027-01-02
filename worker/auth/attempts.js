/**
 * Sign-in and apply limits, counted in D1 (auth_attempts). The Workers rate-limit binding only
 * counts per 10 or 60 seconds, so it covers bursts and this covers the hour (or the day).
 *
 * Windows are fixed (they start on the hour or the day, UTC), so up to twice a limit can pass across a
 * window boundary. That's fine for these limits, which stop inbox flooding and guessing, not
 * single requests.
 */

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const AUTH_LIMITS = Object.freeze({
  link_email: Object.freeze({ limit: 5, windowMs: HOUR_MS }), // links sent to one address
  link_ip: Object.freeze({ limit: 20, windowMs: HOUR_MS }), // links requested from one IP prefix
  verify_fail_ip: Object.freeze({ limit: 10, windowMs: HOUR_MS }), // bad or used links from one IP prefix
  apply_user: Object.freeze({ limit: 5, windowMs: DAY_MS }), // organizer applications from one user (UTC day)
});

/**
 * Counts one attempt against a limit and says whether it's allowed (the count includes this
 * attempt). A missing subject (no client IP, say) shares one "unknown" bucket rather than
 * going uncounted.
 * @returns {Promise<{ allowed: boolean, count: number, limit: number, retryAfterSeconds: number }>}
 */
export async function countAttempt(db, name, subject, { now }) {
  const rule = AUTH_LIMITS[name];
  if (!rule) throw new Error(`Unknown auth limit: ${name}`);
  const start = Math.floor(now.getTime() / rule.windowMs) * rule.windowMs;
  const row = await db
    .prepare(
      "INSERT INTO auth_attempts (key, window_start, count) VALUES (?, ?, 1) " +
        "ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1 RETURNING count"
    )
    .bind(`${name}:${subject ?? "unknown"}`, new Date(start).toISOString())
    .first();
  const count = row?.count ?? Number.POSITIVE_INFINITY;
  return {
    allowed: count <= rule.limit,
    count,
    limit: rule.limit,
    retryAfterSeconds: Math.max(1, Math.ceil((start + rule.windowMs - now.getTime()) / 1000)),
  };
}

/** The current count for a limit without adding to it (0 when nothing was counted this window). */
export async function attemptCount(db, name, subject, { now }) {
  const rule = AUTH_LIMITS[name];
  if (!rule) throw new Error(`Unknown auth limit: ${name}`);
  const start = Math.floor(now.getTime() / rule.windowMs) * rule.windowMs;
  const count = await db
    .prepare("SELECT count FROM auth_attempts WHERE key = ? AND window_start = ?")
    .bind(`${name}:${subject ?? "unknown"}`, new Date(start).toISOString())
    .first("count");
  return { count: count ?? 0, limit: rule.limit, over: (count ?? 0) >= rule.limit, retryAfterSeconds: Math.max(1, Math.ceil((start + rule.windowMs - now.getTime()) / 1000)) };
}

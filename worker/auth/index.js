/**
 * Organizer sign-in core (Phase 3, slice 1): email magic links, sessions, the session cookie and
 * the hourly limits, Turnstile and the sign-in routes. Sending email is worker/email/.
 *
 *   config.js      DEPLOY_ENV and the Turnstile keys for it
 *   routes.js      /api/auth/* and /api/me
 *   tokens.js      random tokens (only their SHA-256 is stored) and ids
 *   identity.js    email normalization, the client IP prefix rate limits count by
 *   magic-link.js  15-minute, single-use links
 *   users.js       users, and completing a sign-in (link → user → session)
 *   sessions.js    30-day idle / 90-day absolute sessions, rotation, sign out
 *   cookies.js     the __Host- session cookie
 *   attempts.js    hourly limits in D1
 *   turnstile.js   the server-side Turnstile check
 *   prune.js       the nightly cleanup
 *
 * Every function takes `now` (a Date) and writes the Worker's clock, never SQLite's 'now'.
 */

export * from "./attempts.js";
export * from "./config.js";
export * from "./cookies.js";
export * from "./identity.js";
export * from "./magic-link.js";
export * from "./prune.js";
export * from "./routes.js";
export * from "./sessions.js";
export * from "./tokens.js";
export * from "./turnstile.js";
export * from "./users.js";

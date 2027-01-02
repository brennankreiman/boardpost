/**
 * The session cookie. `__Host-` pins it to this exact host over HTTPS with Path=/ and no Domain,
 * so staging and production never share it and a subdomain can't set it. HttpOnly keeps it from
 * page scripts; SameSite=Lax keeps it off cross-site POSTs (the routes also check same-origin).
 */

import { isTokenShaped } from "./tokens.js";

export const SESSION_COOKIE = "__Host-bp_session";
const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

/** Set-Cookie for a session token that expires at `expiresAt` (ISO). */
export function sessionCookie(token, expiresAt, { now }) {
  if (!isTokenShaped(token)) throw new Error("sessionCookie needs a session token");
  const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - now.getTime()) / 1000));
  return `${SESSION_COOKIE}=${token}; Max-Age=${maxAge}; ${ATTRIBUTES}`;
}

/** Set-Cookie that removes the session cookie (sign out, or a cookie that no longer works). */
export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;
}

/** The session token from the request's Cookie header, or null. Malformed values are ignored. */
export function readSessionCookie(request) {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    if (isTokenShaped(value)) return value;
  }
  return null;
}

/**
 * Secrets and ids for organizer sign-in (Phase 3, slice 1).
 *
 * A token is 32 random bytes, base64url (43 characters). Only its SHA-256 (lowercase hex) is
 * stored, so a copy of the database can't sign anyone in. Ids are a prefix plus 32 hex
 * characters (128 random bits): usr-…, ses-…, org-….
 */

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A new random token, base64url without padding. */
export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** True for a string shaped like newToken()'s output. Checked before any lookup. */
export function isTokenShaped(value) {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/** SHA-256 of the token, lowercase hex: the form stored in D1. */
export async function hashToken(token) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A new id: `${prefix}-` plus 32 hex characters. */
export function newId(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${prefix}-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

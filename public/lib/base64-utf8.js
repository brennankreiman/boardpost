/**
 * UTF-8-safe base64 for text. Works in browsers, Cloudflare Workers, and Node 18+.
 *
 * `atob` and `btoa` operate on Latin-1 "binary strings", so `JSON.parse(atob(content))` mangles
 * any non-ASCII character (em dash, accents) and silently defeats duplicate detection (QA-P0-01).
 * Use these helpers for every base64 text payload, such as GitHub Contents API files and the year
 * files imported into D1 (P1-API-2). Do not reimplement them.
 */

/** Decode base64 (whitespace and newlines allowed, as GitHub sends them) to a UTF-8 string. Throws on invalid UTF-8. */
export function decodeBase64Utf8(encoded) {
  const binary = atob(String(encoded ?? "").replace(/\s+/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Encode a string as UTF-8, then base64. */
export function encodeBase64Utf8(text) {
  let binary = "";
  for (const byte of new TextEncoder().encode(String(text))) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Request identity helpers for sign-in: the normalized email and the client's IP prefix.
 */

export const MAX_EMAIL_LENGTH = 254;
// One @, something on each side, a dot in the domain, no spaces or control characters. The
// emailed link is the real check; this only refuses input that can't be an address.
const EMAIL_SHAPE = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;

/** The email trimmed and lowercased, or null when it can't be an address. */
export function normalizeEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > MAX_EMAIL_LENGTH || !EMAIL_SHAPE.test(email)) return null;
  return email;
}

/**
 * The address a rate limit counts by: an IPv4 address as is (/32), an IPv6 address cut to its
 * /64 (one home or phone network usually holds a whole /64). null when there's no usable address.
 */
export function ipPrefix(ip) {
  if (typeof ip !== "string" || !ip) return null;
  const value = ip.trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split(".").every((part) => Number(part) <= 255) ? value : null;
  }
  if (!value.includes(":") || !/^[0-9a-fA-F:.]+$/.test(value)) return null;
  const halves = value.toLowerCase().split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  // An embedded IPv4 tail (::ffff:203.0.113.7) counts as two groups.
  if ([...head, ...tail].some((part) => part === "")) return null;
  const groups = (parts) => parts.reduce((n, part) => n + (part.includes(".") ? 2 : 1), 0);
  const missing = 8 - groups(head) - groups(tail);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const full = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const first = full.slice(0, 4);
  if (first.length < 4 || first.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return `${first.map((part) => part.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** The client IP Cloudflare saw (CF-Connecting-IP), as an ipPrefix. */
export function requestIpPrefix(request) {
  return ipPrefix(request.headers.get("CF-Connecting-IP"));
}

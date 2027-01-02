/**
 * Request identity helpers for sign-in: the normalized email and the client's IP prefix.
 */

export const MAX_EMAIL_LENGTH = 254;
// local@domain: no spaces, control or invisible format characters (zero-width and the like), no
// brackets, quotes or separators that could make a header or a display name, dot-separated
// non-empty parts, and a dot in the domain. The emailed link is the real check; this refuses
// input that can't be a plain address. The sender passes it as a structured field only.
const EMAIL_PART = /^[^\s\p{Cc}\p{Cf}\p{Z}<>()[\]\\,;:"@.]+(\.[^\s\p{Cc}\p{Cf}\p{Z}<>()[\]\\,;:"@.]+)*$/u;

/** The email trimmed and lowercased, or null when it can't be a plain address. */
export function normalizeEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > MAX_EMAIL_LENGTH) return null;
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@")) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!EMAIL_PART.test(local) || !EMAIL_PART.test(domain) || !domain.includes(".")) return null;
  return email;
}

/** A dotted-quad IPv4 address in canonical form (no leading zeros, each part 0 to 255), or null. */
function ipv4(value) {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  return parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255) ? parts.map(Number) : null;
}

/** An IPv6 address as eight 16-bit numbers, or null. Accepts :: and a dotted IPv4 tail. */
function ipv6Groups(value) {
  let text = value.toLowerCase();
  let tail = [];
  const lastColon = text.lastIndexOf(":");
  if (text.slice(lastColon + 1).includes(".")) {
    const quad = ipv4(text.slice(lastColon + 1));
    if (!quad) return null;
    tail = [(quad[0] << 8) | quad[1], (quad[2] << 8) | quad[3]];
    text = text.slice(0, lastColon + 1);
    // "::1.2.3.4" leaves "::"; "1:2:3:4:5:6:1.2.3.4" leaves "1:2:3:4:5:6:", whose trailing
    // colon is the separator before the IPv4 part.
    if (!text.endsWith("::")) text = text.slice(0, -1);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (half) => (half === "" ? [] : half.split(":"));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  if ([...head, ...rest].some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const known = head.length + rest.length + tail.length;
  if (halves.length === 1 ? known !== 8 : known > 7) return null;
  const zeros = Array(8 - known).fill(0);
  return [...head.map((g) => parseInt(g, 16)), ...(halves.length === 2 ? zeros : []), ...rest.map((g) => parseInt(g, 16)), ...tail];
}

/**
 * The address a rate limit counts by: an IPv4 address as is (/32), an IPv4-mapped IPv6 address
 * (::ffff:a.b.c.d) as its IPv4 address, any other IPv6 address cut to its /64 (one home or phone
 * network usually holds a whole /64). null when there's no usable address.
 */
export function ipPrefix(ip) {
  if (typeof ip !== "string" || !ip) return null;
  const value = ip.trim();
  const quad = ipv4(value);
  if (quad) return quad.join(".");
  if (!value.includes(":")) return null;
  const groups = ipv6Groups(value);
  if (!groups) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

/** The client IP Cloudflare saw (CF-Connecting-IP), as an ipPrefix. */
export function requestIpPrefix(request) {
  return ipPrefix(request.headers.get("CF-Connecting-IP"));
}

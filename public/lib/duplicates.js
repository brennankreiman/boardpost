const TRACKING_PARAMS = new Set(["gclid", "fbclid"]);

/** NFKC (D-4), then trim, collapse whitespace, and lowercase. Stored as D1 `name_key`. */
export function normalizeName(name) {
  return String(name ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Host (lowercase) + path without a trailing slash + remaining query.
 * Drops the fragment and tracking params. http and https match.
 * Returns null when the value is empty or not an http(s) URL.
 */
export function normalizeUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/+$/, "");
  const params = [];

  for (const [key, paramValue] of url.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) continue;
    params.push([key, paramValue]);
  }

  params.sort((a, b) => a[0].localeCompare(b[0]) || String(a[1]).localeCompare(String(b[1])));

  const query = params
    .map(([key, paramValue]) => `${encodeURIComponent(key)}=${encodeURIComponent(paramValue)}`)
    .join("&");

  return `${host}${path}${query ? `?${query}` : ""}`;
}

/**
 * Pairs that share a normalized name and event date, or a normalized
 * registration URL and event date. A different day is not a duplicate.
 */
export function findDuplicates(events) {
  const byName = new Map();
  const byUrl = new Map();
  const found = [];

  for (const event of Array.isArray(events) ? events : []) {
    const nameKey = `${normalizeName(event.name)}\0${event.eventDate}`;
    if (byName.has(nameKey)) {
      found.push({ match: "name", id: event.id, otherId: byName.get(nameKey) });
    } else {
      byName.set(nameKey, event.id);
    }

    const urlKey = normalizeUrl(event.registrationUrl);
    if (!urlKey) continue;

    const urlDate = `${urlKey}\0${event.eventDate}`;
    if (byUrl.has(urlDate)) {
      found.push({ match: "url", id: event.id, otherId: byUrl.get(urlDate) });
    } else {
      byUrl.set(urlDate, event.id);
    }
  }

  return found;
}

const NEAR_STOPWORDS = new Set("the a an and of at in on for de la le el del des du".split(" "));
const NEAR_YEAR = /^(19|20)\d\d$/;
const NEAR_EDITION = /^(\d+(st|nd|rd|th)|annual)$/;

/**
 * Name key for the near-match hint (D-4 item 2, phase-1-contract.md section 3): NFKC, lowercase,
 * no diacritics, letters and digits only, without years 1900–2099, edition words, or stopwords.
 * "Cascade Gravel-Grinder 2027" and "The Cascade Gravel Grinder" share a key.
 */
export function nearNameKey(name) {
  return String(name ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((token) => token && !NEAR_YEAR.test(token) && !NEAR_EDITION.test(token) && !NEAR_STOPWORDS.has(token))
    .join(" ");
}

/** Registration URL host, lowercase, without a leading `www.`; null when there is no http(s) URL. */
function registrationHost(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function jaccard(a, b) {
  const left = new Set(a.split(" ").filter(Boolean));
  const right = new Set(b.split(" ").filter(Boolean));
  const union = new Set([...left, ...right]).size;
  if (!union) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / union;
}

/**
 * Near matches for `candidate` among `others` (a hint only, never a 409; decision G).
 * Same board (default `events`) and same eventDate, not already an exact match, and either
 * N1: equal nearNameKeys, or N2: same registration host and name-token Jaccard >= 0.5.
 * Returns `{ id, match: "near" }` per match, plus `status` when the other row has one.
 */
export function findNearDuplicates(candidate, others) {
  if (!candidate) return [];
  const board = candidate.board ?? "events";
  const nameKey = normalizeName(candidate.name);
  const urlKey = normalizeUrl(candidate.registrationUrl);
  const nearKey = nearNameKey(candidate.name);
  const host = registrationHost(candidate.registrationUrl);

  const found = [];
  for (const other of Array.isArray(others) ? others : []) {
    if (!other || other === candidate || (candidate.id != null && other.id === candidate.id)) continue;
    if ((other.board ?? "events") !== board || other.eventDate !== candidate.eventDate) continue;
    if (normalizeName(other.name) === nameKey) continue;
    if (urlKey && normalizeUrl(other.registrationUrl) === urlKey) continue;

    const otherKey = nearNameKey(other.name);
    const n1 = nearKey !== "" && otherKey === nearKey;
    const otherHost = registrationHost(other.registrationUrl);
    const n2 = Boolean(host) && otherHost === host && jaccard(nearKey, otherKey) >= 0.5;
    if (n1 || n2) {
      const match = { id: other.id, match: "near" };
      if (other.status != null) match.status = other.status;
      found.push(match);
    }
  }
  return found;
}

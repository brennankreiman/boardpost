/**
 * Duplicate fixtures for P1-QA-2 (#32), written from docs/api/phase-1-contract.md section 3.
 *
 * Each case pairs an existing live row (`existing`) with a new submission (`submitted`), both on
 * the events board. `expect` is what the pair must produce:
 *   "exact-name" / "exact-url"  409 duplicate with detail.match "name" / "url"
 *   "near"                      201 { ok, nearMatch: true }; the row is stored (a hint, never 409)
 *   "none"                      201 { ok: true } with no nearMatch
 * `rule` names the contract clause the case exercises.
 *
 * The date defaults to DATE. A case can give `existing.eventDate` to differ.
 */
export const DATE = "2027-08-14";

export const DUPLICATE_CASES = [
  // Exact name: normalizeName (NFKC, trim, collapse whitespace, lowercase).
  { rule: "exact: same name", expect: "exact-name", existing: { name: "Ridge Runner" }, submitted: { name: "Ridge Runner" } },
  { rule: "exact: case and spacing", expect: "exact-name", existing: { name: "Ridge Runner" }, submitted: { name: "  ridge   RUNNER " } },
  { rule: "exact: NFC stored, NFD submitted", expect: "exact-name", existing: { name: "Caf\u00e9 Classic" }, submitted: { name: "Cafe\u0301 Classic" } },
  { rule: "exact: NFD stored, NFC submitted", expect: "exact-name", existing: { name: "Cafe\u0301 Classic" }, submitted: { name: "Caf\u00e9 Classic" } },
  { rule: "exact: NFKC fullwidth letters", expect: "exact-name", existing: { name: "Road Race" }, submitted: { name: "\uff32\uff4f\uff41\uff44 \uff32\uff41\uff43\uff45" } },
  { rule: "exact: NFKC ligature", expect: "exact-name", existing: { name: "Fixie Fest" }, submitted: { name: "\ufb01xie Fest" } },
  { rule: "exact: non-breaking space is whitespace", expect: "exact-name", existing: { name: "Ridge Runner" }, submitted: { name: "Ridge\u00a0Runner" } },

  // Exact URL: normalizeUrl (host case, trailing slash, fragment, utm_*/gclid/fbclid, http = https).
  {
    rule: "exact: same registration URL, different name",
    expect: "exact-url",
    existing: { name: "Lakeside Loop", registrationUrl: "https://reg.example.org/events/77" },
    submitted: { name: "Totally Different Ride", registrationUrl: "https://reg.example.org/events/77" },
  },
  {
    rule: "exact: URL differs only by host case, slash, fragment, tracking and scheme",
    expect: "exact-url",
    existing: { name: "Lakeside Loop", registrationUrl: "https://reg.example.org/events/77" },
    submitted: { name: "Other Name", registrationUrl: "http://REG.example.org/events/77/?utm_source=x&gclid=1#top" },
  },
  {
    rule: "exact name wins over a different URL",
    expect: "exact-name",
    existing: { name: "Lakeside Loop", registrationUrl: "https://a.example/1" },
    submitted: { name: "Lakeside Loop", registrationUrl: "https://b.example/2" },
  },

  // N1: equal nearNameKey (diacritics, punctuation, years, editions, stopwords dropped).
  { rule: "N1: contract example", expect: "near", existing: { name: "The Cascade Gravel Grinder" }, submitted: { name: "Cascade Gravel-Grinder 2027" } },
  { rule: "N1: year dropped", expect: "near", existing: { name: "Ridge Runner 2026" }, submitted: { name: "Ridge Runner 2027" } },
  { rule: "N1: ordinal edition dropped", expect: "near", existing: { name: "Ridge Runner" }, submitted: { name: "5th Ridge Runner" } },
  { rule: "N1: 'annual' dropped", expect: "near", existing: { name: "Annual Ridge Runner" }, submitted: { name: "Ridge Runner" } },
  { rule: "N1: diacritics dropped (not exact)", expect: "near", existing: { name: "Tour de Montr\u00e9al" }, submitted: { name: "Tour Montreal" } },
  { rule: "N1: punctuation is a space", expect: "near", existing: { name: "Ridge-Runner!" }, submitted: { name: "Ridge Runner" } },
  { rule: "N1: stopwords dropped", expect: "near", existing: { name: "The Tour of the Hills" }, submitted: { name: "Tour Hills" } },
  { rule: "N1: Romance stopwords dropped", expect: "near", existing: { name: "Gran Fondo de la Sierra" }, submitted: { name: "Gran Fondo Sierra" } },
  { rule: "N1: holds without any URL", expect: "near", existing: { name: "The Ridge Runner" }, submitted: { name: "Ridge Runner 2027" } },
  {
    rule: "N1: holds across different hosts",
    expect: "near",
    existing: { name: "The Ridge Runner", registrationUrl: "https://one.example/a" },
    submitted: { name: "Ridge Runner", registrationUrl: "https://two.example/b" },
  },

  // N2: same host (lowercase, leading www. dropped) and name-token Jaccard >= 0.5.
  {
    rule: "N2: same host, Jaccard 2/3",
    expect: "near",
    existing: { name: "Pine Ridge Classic", registrationUrl: "https://www.bikereg.example/pine-ridge" },
    submitted: { name: "Pine Ridge", registrationUrl: "https://bikereg.example/pine-ridge-2027" },
  },
  {
    rule: "N2: Jaccard exactly 0.5 matches",
    expect: "near",
    existing: { name: "Pine Ridge Loop Climb", registrationUrl: "https://bikereg.example/a" },
    submitted: { name: "Pine Ridge", registrationUrl: "https://BIKEREG.example/b" },
  },
  {
    rule: "N2: Jaccard 0.4 does not match",
    expect: "none",
    existing: { name: "Pine Ridge Loop Climb Tour", registrationUrl: "https://bikereg.example/a" },
    submitted: { name: "Pine Ridge", registrationUrl: "https://bikereg.example/b" },
  },
  {
    rule: "N2: shared ticketing host, unrelated names",
    expect: "none",
    existing: { name: "Spring Crit Night", registrationUrl: "https://www.bikereg.example/crit" },
    submitted: { name: "Hill Climb Challenge", registrationUrl: "https://www.bikereg.example/climb" },
  },
  {
    rule: "N2: similar names on different hosts",
    expect: "none",
    existing: { name: "Pine Ridge Classic", registrationUrl: "https://one.example/a" },
    submitted: { name: "Pine Ridge", registrationUrl: "https://two.example/b" },
  },
  {
    rule: "N2: subdomain is a different host",
    expect: "none",
    existing: { name: "Pine Ridge Classic", registrationUrl: "https://events.bikereg.example/a" },
    submitted: { name: "Pine Ridge", registrationUrl: "https://bikereg.example/b" },
  },
  {
    rule: "N2: needs both URLs",
    expect: "none",
    existing: { name: "Pine Ridge Classic" },
    submitted: { name: "Pine Ridge", registrationUrl: "https://bikereg.example/b" },
  },

  // Never a match.
  { rule: "different date never matches (N1 key equal)", expect: "none", existing: { name: "The Ridge Runner", eventDate: "2027-08-15" }, submitted: { name: "Ridge Runner" } },
  { rule: "different date never matches (exact name)", expect: "none", existing: { name: "Ridge Runner", eventDate: "2027-08-15" }, submitted: { name: "Ridge Runner" } },
  { rule: "unrelated names", expect: "none", existing: { name: "Ridge Runner" }, submitted: { name: "Valley Crawler" } },
  { rule: "one shared word is not N1", expect: "none", existing: { name: "Ridge Runner" }, submitted: { name: "Ridge Rambler" } },
  { rule: "name of only stopwords and years has an empty near key", expect: "none", existing: { name: "The 2026" }, submitted: { name: "The 2027" } },
];

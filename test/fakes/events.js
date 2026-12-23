/**
 * Event row fixtures for D1 suites. Keys come from public/lib/duplicates.js, never re-implemented.
 */
import { normalizeName, normalizeUrl } from "../../public/lib/duplicates.js";

let counter = 0;

/** A valid published `events` row, with name_key and url_key computed from name and URL. */
export function eventRow(overrides = {}) {
  counter += 1;
  const row = {
    id: `evt-test${String(counter).padStart(4, "0")}`,
    board: "events",
    sport: "cycling",
    name: "Spring Gravel",
    event_date: "2027-04-01",
    registration_deadline: "2027-03-20",
    cost_text: "$50",
    category: "Gravel",
    location: null,
    registration_url: null,
    more_info_url: null,
    description: null,
    source: "seed",
    status: "published",
    published_by: "import",
    published_at: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
  if (row.status !== "published" && row.status !== "cancelled" && !("published_at" in overrides)) {
    row.published_at = null;
    if (!("published_by" in overrides)) row.published_by = null;
  }
  if (!("name_key" in overrides)) row.name_key = normalizeName(row.name);
  if (!("url_key" in overrides)) row.url_key = row.registration_url ? normalizeUrl(row.registration_url) : null;
  return row;
}

/** Insert eventRow(overrides) through the D1 API. Resolves to the row inserted. */
export async function insertEvent(d1, overrides = {}) {
  const row = eventRow(overrides);
  const keys = Object.keys(row);
  await d1
    .prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .bind(...keys.map((key) => row[key]))
    .run();
  return row;
}

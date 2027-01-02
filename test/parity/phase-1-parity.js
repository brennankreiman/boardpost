/**
 * Phase 1 parity (P1-QA-3): the board on GET /api/events (D1) shows what the pre-migration
 * board showed from the frozen year files, for fixed "today" dates.
 *
 * Reference board: public/data/events (index.json + <year>.json), the years selectYears picks,
 * then filterEvents. This is the board before P1-FE-1.
 * D1 board: the query eventsQuery builds, the response readEventsResponse accepts, then
 * filterEvents on the range queryRange reports. This is the board after P1-FE-1.
 *
 * Compared per view: the count, the sequence of event dates, the set of ids on each date (the
 * order of same-day events is not part of parity), and every field of each event except `sport`
 * (the year files predate it). See docs/qa/phase-1.md.
 *
 * In-process: test/qa-parity.test.js. Against a running Worker:
 *   node test/parity/phase-1-parity.js --base http://127.0.0.1:8787 [--today YYYY-MM-DD ...]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filterEvents, todayISODate } from "../../public/lib/filter-events.js";
import { selectYears } from "../../public/lib/select-years.js";
import { listCategories } from "../../public/lib/categories.js";
import { EVENTS_URL, eventsQuery, queryRange, readEventsResponse } from "../../public/board-data.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const YEAR_DIR = path.join(here, "..", "..", "public", "data", "events");

/**
 * Fixed "today" values: before, on and after the first and last events, a year boundary, and
 * a date past every event. Chosen against the frozen 2026 and 2027 files.
 */
export const TODAYS = Object.freeze([
  "2026-01-01",
  "2026-10-12",
  "2026-10-13",
  "2026-12-06",
  "2026-12-31",
  "2027-01-01",
  "2027-06-30",
  "2027-08-28",
  "2027-08-29",
  "2028-06-15",
]);

/** The year files as the pre-migration board fetched them: `{ years, byYear }`. */
export function loadYearDir(dir = YEAR_DIR) {
  const { years } = JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8"));
  const byYear = new Map();
  for (const year of years) byYear.set(Number(year), JSON.parse(readFileSync(path.join(dir, `${year}.json`), "utf8")));
  return { years: years.map(Number), byYear };
}

/** The board's default To: today plus two years, as app.js applyDefaultDateRange sets it. */
export function defaultTo(today) {
  const [y, m, d] = today.split("-").map(Number);
  return todayISODate(new Date(y + 2, m - 1, d));
}

/** The views compared for one "today". Each is `{ label, today, from, to, category, q }`. */
export function viewsFor(today, { categories = listCategories(), searches = ["gravel", "ca", "cycle courier", "zzz-no-match"] } = {}) {
  const to2y = defaultTo(today);
  const year = Number(today.slice(0, 4));
  const base = { today, from: "", to: "", category: "All", q: "" };
  const views = [
    { ...base, label: "default view (From today, To +2 years)", from: today, to: to2y },
    { ...base, label: "dates cleared (upcoming)" },
    { ...base, label: "From only", from: today },
    { ...base, label: "To only (past included)", to: `${year}-12-31` },
    { ...base, label: "range across a year boundary", from: `${year}-07-01`, to: `${year + 1}-06-30` },
    { ...base, label: "one day", from: today, to: today },
    // The D1 board shows the range error and sends no request; counted as skipped.
    { ...base, label: "From after To", from: to2y, to: today },
  ];
  for (const category of categories) {
    views.push({ ...base, label: `category ${category}, default view`, from: today, to: to2y, category });
  }
  for (const q of searches) {
    views.push({ ...base, label: `search "${q}", dates cleared`, q });
  }
  return views;
}

/** The pre-migration board for one view: the selected year files, then filterEvents. */
export function referenceBoard(yearFiles, view) {
  const years = selectYears(yearFiles.years, { from: view.from, to: view.to, today: view.today });
  const events = years.flatMap((year) => yearFiles.byYear.get(year) ?? []);
  return filterEvents(events, view);
}

/**
 * The D1 board for one view. `getEvents(query)` resolves to `{ status, body }` for
 * GET api/events<query>. Returns `{ events, truncated }`, or `{ skipped }` when the board sends
 * no request (From after To).
 */
export async function apiBoard(getEvents, view) {
  const dates = { from: view.from, to: view.to, today: view.today };
  const query = eventsQuery(dates);
  if (query === null) return { skipped: "from_after_to" };
  const { status, body } = await getEvents(query);
  const data = readEventsResponse(status, body);
  const range = queryRange(dates);
  const events = filterEvents(data.events, { category: view.category, q: view.q, from: range.from, to: range.to, today: view.today });
  return { events, truncated: data.truncated, query };
}

/** The API event without what only the API has: `sport`, and `endDate` when null (the year files have no end dates). */
function withoutSport(event) {
  const { sport, endDate, ...rest } = event;
  return endDate == null ? rest : { ...rest, endDate };
}

function byDate(events) {
  const map = new Map();
  for (const event of events) {
    if (!map.has(event.eventDate)) map.set(event.eventDate, new Set());
    map.get(event.eventDate).add(event.id);
  }
  return map;
}

function sameJson(a, b) {
  const keys = (o) => Object.keys(o).sort();
  return JSON.stringify(a, keys(a)) === JSON.stringify(b, keys(b));
}

/** Differences between the reference board and the D1 board, as readable strings. */
export function compareBoards(expected, actual) {
  const problems = [];
  if (expected.length !== actual.length) problems.push(`count: expected ${expected.length}, got ${actual.length}`);

  const expectedDates = expected.map((e) => e.eventDate);
  const actualDates = actual.map((e) => e.eventDate);
  if (expectedDates.join() !== actualDates.join()) {
    problems.push(`date order: expected [${expectedDates.join(", ")}], got [${actualDates.join(", ")}]`);
  }

  const want = byDate(expected);
  const got = byDate(actual);
  for (const date of new Set([...want.keys(), ...got.keys()])) {
    const a = [...(want.get(date) ?? [])].sort();
    const b = [...(got.get(date) ?? [])].sort();
    if (a.join() !== b.join()) problems.push(`${date}: expected ids {${a.join(", ")}}, got {${b.join(", ")}}`);
  }

  const actualById = new Map(actual.map((e) => [e.id, e]));
  for (const event of expected) {
    const other = actualById.get(event.id);
    if (other && !sameJson(event, withoutSport(other))) {
      problems.push(`${event.id}: fields differ: expected ${JSON.stringify(event)}, got ${JSON.stringify(withoutSport(other))}`);
    }
  }
  return problems;
}

/**
 * Every view for every today. Resolves to `{ ok, views, compared, skipped, failures }`, where
 * each failure is `{ label, today, query, problems }`.
 */
export async function runParity({ getEvents, yearFiles = loadYearDir(), todays = TODAYS, views = viewsFor } = {}) {
  const failures = [];
  let compared = 0;
  let skipped = 0;
  let nonEmpty = 0;
  for (const today of todays) {
    for (const view of views(today)) {
      const expected = referenceBoard(yearFiles, view);
      let result;
      try {
        result = await apiBoard(getEvents, view);
      } catch (err) {
        failures.push({ label: view.label, today, problems: [`request failed: ${err instanceof Error ? err.message : String(err)}`] });
        continue;
      }
      if (result.skipped) {
        skipped += 1;
        continue;
      }
      compared += 1;
      if (expected.length) nonEmpty += 1;
      const problems = compareBoards(expected, result.events);
      if (result.truncated) problems.push("response was truncated (over 1,000 events)");
      if (problems.length) failures.push({ label: view.label, today, query: result.query, problems });
    }
  }
  return { ok: failures.length === 0, compared, nonEmpty, skipped, failures };
}

/** `getEvents` for a running Worker at `base` (e.g. http://127.0.0.1:8787). GET only. */
export function httpGetEvents(base) {
  const root = base.endsWith("/") ? base : `${base}/`;
  return async (query) => {
    const res = await fetch(new URL(`${EVENTS_URL}${query}`, root), { headers: { Accept: "application/json" } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

function parseArgs(argv) {
  const args = { base: "", todays: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base") args.base = argv[++i] ?? "";
    else if (argv[i] === "--today") args.todays.push(argv[++i] ?? "");
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!args.base) throw new Error("usage: node test/parity/phase-1-parity.js --base <url> [--today YYYY-MM-DD ...]");
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { base, todays } = parseArgs(process.argv.slice(2));
  const report = await runParity({ getEvents: httpGetEvents(base), todays: todays.length ? todays : TODAYS });
  for (const failure of report.failures) {
    console.log(`FAIL ${failure.today} ${failure.label}${failure.query ? ` (${failure.query})` : ""}`);
    for (const problem of failure.problems) console.log(`  ${problem}`);
  }
  console.log(
    `${report.ok ? "PASS" : "FAIL"}: ${report.compared} views compared (${report.nonEmpty} non-empty), ` +
      `${report.skipped} skipped, ${report.failures.length} failed, against ${base}`
  );
  process.exitCode = report.ok ? 0 : 1;
}

// Phase 1 parity (P1-QA-3, docs/qa/phase-1.md): the board on GET /api/events over D1 (with
// 0002's import of the frozen year files) shows what the pre-migration board showed from the
// year files, for fixed "today" dates. Same-day events are compared as a set.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleEvents } from "../worker/events.js";
import { createD1, hasSqlite } from "./fakes/d1.js";
import { insertEvent } from "./fakes/events.js";
import { TODAYS, apiBoard, compareBoards, defaultTo, loadYearDir, referenceBoard, runParity, viewsFor } from "./parity/phase-1-parity.js";

const skip = !hasSqlite && "node:sqlite is not available";

/** getEvents over handleEvents in-process. `now` is far from every TODAYS value on purpose. */
function inProcess(DB, now = new Date("2030-01-01T12:00:00Z")) {
  return async (query) => {
    const res = await handleEvents(new Request(`https://board.example/api/events${query}`), { DB }, { now });
    return { status: res.status, body: await res.json() };
  };
}

function report(result) {
  return result.failures.map((f) => `${f.today} ${f.label}\n  ${f.problems.join("\n  ")}`).join("\n");
}

const event = (id, eventDate, extra = {}) => ({ id, name: id, eventDate, registrationDeadline: eventDate, cost: "$1", category: "Road", source: "seed", ...extra });

describe("Phase 1 parity: D1 board vs the pre-migration year-file board", { skip }, () => {
  it("matches for every fixed today and view (counts, date order, same-day sets, fields)", async () => {
    const result = await runParity({ getEvents: inProcess(createD1()) });
    assert.ok(result.ok, report(result));
    assert.equal(result.skipped, TODAYS.length, "From after To is skipped once per today");
    assert.equal(result.compared, TODAYS.reduce((n, today) => n + viewsFor(today).length - 1, 0));
    assert.ok(result.nonEmpty >= TODAYS.length * 5, `only ${result.nonEmpty} non-empty views`);
  });

  it("the fixed todays include an empty board and the full board", async () => {
    const files = loadYearDir();
    const all = [...files.byYear.values()].flat().length;
    const cleared = (today) => referenceBoard(files, viewsFor(today).find((v) => v.label === "dates cleared (upcoming)")).length;
    assert.equal(cleared("2026-01-01"), all);
    assert.equal(cleared("2027-08-29"), 0);
  });

  it("same-day events match as a set, whatever order each side lists them in", async () => {
    const DB = createD1();
    // The API orders same-day events by name; the year file lists them the other way round.
    await insertEvent(DB, { id: "evt-qa-sameday-b", name: "Zebra Ride", event_date: "2027-05-05", registration_deadline: "2027-05-01", cost_text: "$1", category: "Road" });
    await insertEvent(DB, { id: "evt-qa-sameday-a", name: "Aardvark Ride", event_date: "2027-05-05", registration_deadline: "2027-05-01", cost_text: "$1", category: "Road" });
    const files = loadYearDir();
    const extra = [
      event("evt-qa-sameday-b", "2027-05-05", { name: "Zebra Ride", registrationDeadline: "2027-05-01" }),
      event("evt-qa-sameday-a", "2027-05-05", { name: "Aardvark Ride", registrationDeadline: "2027-05-01" }),
    ];
    const byYear = new Map(files.byYear);
    byYear.set(2027, [...byYear.get(2027), ...extra]);
    const yearFiles = { years: files.years, byYear };

    const view = { label: "one day", today: "2027-01-01", from: "2027-05-05", to: "2027-05-05", category: "All", q: "" };
    const expected = referenceBoard(yearFiles, view);
    const { events } = await apiBoard(inProcess(DB), view);
    assert.deepEqual(expected.map((e) => e.id), ["evt-qa-sameday-b", "evt-qa-sameday-a"]);
    assert.deepEqual(events.map((e) => e.id), ["evt-qa-sameday-a", "evt-qa-sameday-b"]);
    assert.deepEqual(compareBoards(expected, events), []);

    const result = await runParity({ getEvents: inProcess(DB), yearFiles });
    assert.ok(result.ok, report(result));
  });

  it("an event published only in D1 (after the freeze) is reported", async () => {
    const DB = createD1();
    await insertEvent(DB, { id: "evt-qa-d1-only", name: "D1 Only", event_date: "2027-03-03", registration_deadline: "2027-03-01" });
    const result = await runParity({ getEvents: inProcess(DB), todays: ["2027-01-01"] });
    assert.equal(result.ok, false);
    assert.ok(result.failures.some((f) => f.problems.some((p) => /count: expected \d+, got \d+/.test(p))), report(result));
    assert.ok(result.failures.some((f) => f.problems.some((p) => p.includes("evt-qa-d1-only"))), report(result));
  });

  it("an unpublished (cancelled) imported event is reported", async () => {
    const DB = createD1();
    const [{ id }] = DB.sqlite.prepare("SELECT id FROM events WHERE event_date >= '2027-01-01' ORDER BY event_date LIMIT 1").all();
    DB.sqlite.prepare("UPDATE events SET status = 'cancelled' WHERE id = ?").run(id);
    const result = await runParity({ getEvents: inProcess(DB), todays: ["2027-01-01"] });
    assert.equal(result.ok, false);
    assert.ok(result.failures.some((f) => f.problems.some((p) => p.includes(id))), report(result));
  });

  it("a changed field is reported, and sport is ignored", async () => {
    const DB = createD1();
    const [{ id }] = DB.sqlite.prepare("SELECT id FROM events WHERE event_date >= '2027-01-01' ORDER BY event_date LIMIT 1").all();
    DB.sqlite.prepare("UPDATE events SET cost_text = 'changed' WHERE id = ?").run(id);
    const result = await runParity({ getEvents: inProcess(DB), todays: ["2027-01-01"] });
    assert.equal(result.ok, false);
    assert.ok(result.failures.some((f) => f.problems.some((p) => p.startsWith(`${id}: fields differ`))), report(result));
  });

  it("compareBoards: count, date order, same-day set and field differences", () => {
    const a = event("a", "2027-01-01");
    const b = event("b", "2027-01-02");
    const c = event("c", "2027-01-02");
    assert.deepEqual(compareBoards([a, b, c], [a, c, { ...b, sport: "cycling" }]), []);
    assert.match(compareBoards([a, b], [a]).join("\n"), /count: expected 2, got 1/);
    assert.match(compareBoards([a, b], [b, a]).join("\n"), /date order/);
    assert.match(compareBoards([a, b], [a, c]).join("\n"), /2027-01-02: expected ids \{b\}, got \{c\}/);
    assert.match(compareBoards([a], [{ ...a, cost: "$2" }]).join("\n"), /a: fields differ/);
  });

  it("the default To is today plus two years, as the board sets it", () => {
    assert.equal(defaultTo("2027-01-01"), "2029-01-01");
    assert.equal(defaultTo("2026-12-31"), "2028-12-31");
  });
});

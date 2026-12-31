import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BoardLoadError,
  COPY,
  emptyKind,
  errorCopy,
  errorKind,
  eventsQuery,
  filtersSet,
  queryRange,
  readEventsResponse,
  resultCountText,
  eventUrl,
  readEventResponse,
} from "../public/board-data.js";

const today = "2026-12-22";

describe("eventsQuery", () => {
  it("sends the visitor's local today as from when no dates are set", () => {
    assert.equal(eventsQuery({ from: "", to: "", today }), "?board=events&from=2026-12-22");
  });

  it("sends from and to as entered", () => {
    assert.equal(
      eventsQuery({ from: "2026-12-22", to: "2028-12-22", today }),
      "?board=events&from=2026-12-22&to=2028-12-22"
    );
  });

  it("sends only to when From is blank, so past events are included (filterEvents parity)", () => {
    assert.equal(eventsQuery({ from: "", to: "2027-01-31", today }), "?board=events&to=2027-01-31");
  });

  it("sends only from when To is blank", () => {
    assert.equal(eventsQuery({ from: "2027-03-01", to: "", today }), "?board=events&from=2027-03-01");
  });

  it("allows a one-day range", () => {
    assert.equal(
      eventsQuery({ from: "2027-03-01", to: "2027-03-01", today }),
      "?board=events&from=2027-03-01&to=2027-03-01"
    );
  });

  it("returns null when From is after To, so no request goes out", () => {
    assert.equal(eventsQuery({ from: "2027-03-02", to: "2027-03-01", today }), null);
  });

  it("never sends sport or a local board", () => {
    const query = new URLSearchParams(eventsQuery({ from: "", to: "", today }));
    assert.equal(query.get("board"), "events");
    assert.equal(query.has("sport"), false);
  });
});

describe("queryRange", () => {
  it("is today onward for the default view", () => {
    assert.deepEqual(queryRange({ from: "", to: "", today }), { from: today, to: "" });
  });

  it("is the entered dates otherwise", () => {
    assert.deepEqual(queryRange({ from: "", to: "2027-01-31", today }), { from: "", to: "2027-01-31" });
  });
});

describe("readEventsResponse", () => {
  it("returns events and truncated from a 200 envelope", () => {
    const events = [{ id: "a" }];
    assert.deepEqual(readEventsResponse(200, { events, truncated: true }), { events, truncated: true });
    assert.deepEqual(readEventsResponse(200, { events: [] }), { events: [], truncated: false });
  });

  it("treats a 400 as the board's own bad request, keeping the server message for the log", () => {
    assert.throws(
      () => readEventsResponse(400, { error: { code: "invalid_range", message: "from must not be after to." } }),
      (err) => err instanceof BoardLoadError && err.reason === "bad_request" && /from must not/.test(err.message)
    );
  });

  it("throws on 5xx and on a 200 that isn't the envelope", () => {
    assert.throws(() => readEventsResponse(503, { error: { code: "unavailable" } }), { reason: "http" });
    assert.throws(() => readEventsResponse(200, null), { reason: "bad_body" });
    assert.throws(() => readEventsResponse(200, [{ id: "a" }]), { reason: "bad_body" });
  });
});

describe("error states", () => {
  it("picks offline over timeout over generic", () => {
    assert.equal(errorKind({ online: false, timedOut: true }), "offline");
    assert.equal(errorKind({ online: true, timedOut: true }), "timeout");
    assert.equal(errorKind({ online: true }), "error");
  });

  it("uses the design copy", () => {
    assert.deepEqual(errorCopy("offline"), {
      count: "You're offline.",
      text: "The board will load when you're back online.",
    });
    assert.equal(errorCopy("timeout").count, "Could not load events.");
    assert.equal(errorCopy("error").text, "We couldn't reach the board. Check your connection and try again.");
  });
});

describe("empty states", () => {
  const defaults = { from: today, to: "2028-12-22" };
  const unset = { q: "", category: "All", from: today, to: "2028-12-22" };

  it("counts no filters as set at the default range", () => {
    assert.equal(filtersSet(unset, defaults), false);
    assert.equal(filtersSet({ ...unset, q: "   " }, defaults), false);
  });

  it("counts a search, a category, or changed dates as set", () => {
    assert.equal(filtersSet({ ...unset, q: "crit" }, defaults), true);
    assert.equal(filtersSet({ ...unset, category: "Gravel" }, defaults), true);
    assert.equal(filtersSet({ ...unset, from: "2027-01-01" }, defaults), true);
    assert.equal(filtersSet({ ...unset, to: "" }, defaults), true);
  });

  it("shows EMPTY_BOARD only when the API returned nothing and no filter is set", () => {
    assert.equal(emptyKind({ fetchedCount: 0, filtered: false }), "board");
    assert.equal(emptyKind({ fetchedCount: 0, filtered: true }), "filtered");
    assert.equal(emptyKind({ fetchedCount: 3, filtered: false }), "filtered");
  });

  it("uses the approved events-board empty copy (D35)", () => {
    assert.equal(COPY.emptyBoardText, "Know an event? Post it here.");
    assert.equal(COPY.emptyBoardCount, "No upcoming events yet.");
  });
});

describe("resultCountText", () => {
  it("pluralizes", () => {
    assert.equal(resultCountText(1), "1 event");
    assert.equal(resultCountText(0), "0 events");
    assert.equal(resultCountText(14), "14 events");
  });
});

describe("deep-link lookup (GET /api/events/:id)", () => {
  it("asks for the id under api/events, encoded", () => {
    assert.equal(eventUrl("evt-0fefa948"), "api/events/evt-0fefa948");
    assert.equal(eventUrl("a/b?c"), "api/events/a%2Fb%3Fc");
  });

  it("returns the event on 200, null on 404, and throws otherwise", () => {
    const event = { id: "evt-1", name: "Past race", eventDate: "2026-06-01" };
    assert.deepEqual(readEventResponse(200, { event }), event);
    assert.equal(readEventResponse(404, { error: { code: "not_found" } }), null);
    assert.throws(() => readEventResponse(503, { error: { code: "unavailable" } }), { reason: "http" });
    assert.throws(() => readEventResponse(200, { events: [] }), { reason: "bad_body" });
  });
});

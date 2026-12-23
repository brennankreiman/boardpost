# Phase 1 QA: board parity (P1-QA-3)

Phase 1 moved the board from the year files (`public/data/events/<year>.json`) to `GET /api/events` over D1 (P1-FE-1). The year files were imported by `0002` and are frozen. This check shows that for fixed dates the D1 board lists the same events, in the same date order, as the pre-migration board.

## What is compared

For each view, two boards are built:

- **Reference (pre-migration):** the years `selectYears` picks from `index.json`, then `filterEvents`. This is what the board did before P1-FE-1.
- **D1:** the request `eventsQuery` builds, the response `readEventsResponse` accepts, then `filterEvents` on the range `queryRange` reports. This is what the board does now.

The two must agree on:

1. **Count.** The number of events listed.
2. **Date order.** The sequence of event dates, first to last.
3. **Same-day events, as a set.** Events on the same date must be the same ids. Their order is not compared: the old board kept file order, and the API orders by name, then id.
4. **Fields.** Every field of each event, except `sport`. The year files predate `sport`, so the API adds it.

A truncated response (over 1,000 events) is a failure.

## Views

Each of these "today" values: 2026-01-01, 2026-10-12, 2026-10-13, 2026-12-06, 2026-12-31, 2027-01-01, 2027-06-30, 2027-08-28, 2027-08-29 and 2028-06-15. They fall before, on and after the first and last events, on a year boundary, and after every event, so the list includes the full board and an empty one.

For each today:

- the default view (From today, To two years out, as the board sets them)
- dates cleared (upcoming only)
- From only
- To only (past events included)
- a range across a year boundary
- a single day
- each category in the default view
- the searches "gravel", "ca", "cycle courier" and one with no match

From after To is not compared. The board shows the range error and sends no request. The run counts it as skipped.

That gives 190 compared views, 109 of them non-empty, and 10 skipped.

## Running it

In the test suite, against D1 with every migration applied, as part of `npm test`:

```sh
node --test test/qa-parity.test.js
```

Against a running Worker (GET requests only):

```sh
npx wrangler d1 migrations apply DB --local
npm run worker:dev
node test/parity/phase-1-parity.js --base http://127.0.0.1:8787
node test/parity/phase-1-parity.js --base http://127.0.0.1:8787 --today 2026-12-23
```

The script prints each failing view with its query and differences, then a PASS or FAIL line, and exits 1 on any failure.

Parity holds only while D1 publishes exactly the imported events. Once the moderation API publishes or unpublishes an event, the D1 board is meant to differ from the frozen files, and this check reports that event. Run it against staging or production only before the first moderation change there.

## What the suite also checks

- Same-day events listed in opposite orders by the two sources still match.
- An event published only in D1 is reported, by count and by id.
- An imported event that is cancelled in D1 is reported.
- A changed field is reported, and a `sport` field alone is not.
- Changing the API's `from` bound from `>=` to `>` fails the run.

## Results

| Date | Where | Result |
| --- | --- | --- |
| 2026-12-23 | `npm test`, D1 fake with every migration | PASS: 190 compared, 109 non-empty, 10 skipped |
| 2026-12-23 | local `wrangler dev`, local D1 | PASS: 190 compared, 109 non-empty, 10 skipped. With `--today 2026-12-23`: 19 compared, 13 non-empty |

## Still open for Phase 1 acceptance

- **360px pass:** the board, filters, detail and submit dialog at 360px and 320px, with no clipped text or sideways scroll.
- **Screen-reader pass:** VoiceOver on the board's loading, empty, error and refresh states, the result count and focus after a load, the range error, and the submit form's errors and success message.

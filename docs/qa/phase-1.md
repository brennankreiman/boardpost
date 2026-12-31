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
| 2026-12-23 | `staging.boardpost.app` (GET only) | PASS: 190 compared, 109 non-empty, 0 failed |

# Narrow screens: 360px and 320px

**Result (2026-12-23, default branch at `60f0b45`): PASS, with two minor notes.**

**Method.** The site ran on local `wrangler dev` with local D1. Each width was loaded in its own iframe, so the page's media queries applied at that width. In every state, a script checked two things:

- every visible element's box against the left and right edges of the viewport;
- every input, select, button and textarea for content wider than the control.

Screenshots of each state were also checked by eye.

| State | 360px | 320px |
| --- | --- | --- |
| Board, default dates, 10 events | No sideways scroll, nothing past the edge | Same |
| Header and wordmark | Fits | Fits |
| Filters: longest category (Cycle Messenger), a long search | Fits. The long search scrolls inside its field, as text fields do | Same |
| From and To | Side by side, full dates shown | Stacked, full dates shown (#52) |
| From after To: range error | Shown, wraps, fits | Same |
| No matches: "No events match these filters." | Fits | Fits |
| Event detail (inline on narrow screens), longest event name | Name wraps; Register and Close fit | Same |
| Deep link `/?event=<id>` | Opens the row; fits | Same |
| Submit form, empty | Dialog fits inside the screen and scrolls vertically | Same |
| Submit form errors, and the duplicate-URL error from the server | Wrap, fit | Same |
| Submit form, long values (a long name, an unbroken URL, a 58-letter place name, an unbroken word in the description) | Long values scroll inside their inputs; the description wraps | Same |
| Submit success: "Submitted for review…" | Fits | Fits |
| 404 page | Fits | Fits |

Minor notes from this pass, both fixed in #61:

1. The event name placeholder was cut off at both widths. It is now "e.g. Spring Classic", which needs 136px against 175px of room at 320 and 215px at 360.
2. At 320 the "Submit for review" button wrapped onto two lines. Below 360px, Cancel and "Submit for review" now stack full width, each on one line.

# VoiceOver script (about 10 minutes)

For the product owner, on a Mac (Safari) or an iPhone (Safari). Run it on `https://staging.boardpost.app`. Staging saves submissions to its own D1 and opens no GitHub issue. Reject the test submission afterwards with `docs/api/moderation-runbook.md`, or skip steps 9 and 10. This can stand in for the VoiceOver part of #22.

**Turning VoiceOver on.**

- **Mac:** press Command-F5.
  - VO means Control-Option.
  - VO-Right Arrow moves to the next item; Tab moves to the next control.
  - VO-Space activates an item.
  - VO-U opens the rotor.
- **iPhone:** Settings > Accessibility > VoiceOver (or triple-click the side button if the Accessibility Shortcut is set).
  - Swipe right or left to move between items.
  - Double-tap to activate.
  - Rotor: twist two fingers on the screen.

Write down anything that is silent, read twice, read in the wrong order, or leaves you unsure where you are.

| # | Do | You should hear | Pass? |
| --- | --- | --- | --- |
| 1 | Load the board. | The page title, then the count, for example "10 events". It may say "Loading events…" first. | |
| 2 | Move through the top of the page. | "boardpost", the tagline, "Submit an event, button", then Search, Category, From and To, each with its label, then "Clear filters, button". | |
| 3 | Type "zzz" in Search. | "No events match these filters." Focus stays in Search. Further down, the list reads "Nothing matches your search and dates." and has its own "Clear filters" button. | |
| 4 | Activate the "Clear filters" button in the empty list. | The count again, for example "10 events". Focus moves to the count. (The "Clear filters" button under the dates also announces the count, but leaves focus on the button.) | |
| 5 | Set From to a date after To. | Reading From or To announces it as invalid, with "End date must be on or after the start date." The list doesn't change. Fix the dates. | |
| 6 | Move to the first event and activate its name. | iPhone, or a narrow window: the name is a button that reads "collapsed", then "expanded" after you activate it. The dates, cost and Register follow it in reading order. Wide Mac window: a dialog opens with the event name as its title. | |
| 7 | Close the event (the Close button, or Escape on the Mac). | Focus returns to the event's name. | |
| 8 | Open a shared event link: add `?event=` plus an id to the URL, for example from a copied event link. | The board loads with that event open, in a dialog if it's outside the board's dates (a past event, for example). With a made-up id: "That event isn't on the board. It may have been removed." | |
| 9 | Activate "Submit an event". | A dialog titled "Add an event". Every field reads its label, and the first five read as required. Activate "Submit for review" with the form empty: the first missing field is announced. | |
| 10 | Fill in a test event (name "VoiceOver test, please reject") and submit. Then submit the same thing again. | First: "Submitted for review. It will show on the board after it's approved." Second: a duplicate message, read without you moving to it. | |
| 11 | Close the form. | Focus returns to "Submit an event". | |
| 12 | Mac only, optional: turn Wi-Fi off, then change From. | "Couldn't update for these dates." with a "Try again" button. Turn Wi-Fi on and activate Try again: the count is read again. | |

Record the device, browser and date with the results, and file anything that fails as an issue.

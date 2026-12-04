# Phase 1: board loading, empty, and error states (P1-FE-1 design)

Status: **design prep, docs only.** No `app.js` or `local.js` changes until P1-API-3 (`GET /api/events`) exists. Built on the tokens and components in `docs/design/system.md` (P0-FE-1, branch `phase-0/P0-FE-1-design-system`, in review). Section numbers like "system §6.9" point there.

Applies to both boards:

| Board | Page | Script today | Reads today | Reads in Phase 1 |
|---|---|---|---|---|
| Events | `public/index.html` | `public/app.js` | `data/events/index.json` + `YYYY.json` | `GET /api/events?board=events&from=&to=` |
| Local | `public/local.html` (`cursor/local-events`, pending merge via P0-ORC-1) | `public/local.js` | `data/local/index.json` + `YYYY.json` | `GET /api/events?board=local&from=&to=` |

`SUBMISSION_URL` does not change in this task. It moves to the relative `api/submissions` only after `bp-api`'s router ships to staging.

---

## 1. API assumptions (confirm with bp-api before P1-API-1 is approved)

P1-API-1 is not written yet. This design assumes the following. Each line is a question for `bp-api`, and the design changes if the answer does.

| # | Assumption | Why the UI cares |
|---|---|---|
| A1 | `200` body is a JSON array of today's event object shape, sorted soonest first. If it's an envelope (`{ "events": [...] }`), that's fine, but say so. | Rendering code |
| A2 | Omitted `from` means "today", and omitted `to` means "no upper bound". This matches `selectYears` and `filterEvents` today. | Default view and the "board is empty" state |
| A3 | Errors are JSON `{ "error": "<short message>" }` with `400` (bad params, e.g. `from > to` or an unknown `board`), and `5xx` otherwise. The message is safe to show. | Error copy |
| A4 | Responses are edge cached with a short `max-age` (P1-API-3 says "edge-cached"). New published events can take up to that long to appear. | "Submitted" copy and QA expectations |
| A5 | There is no upper limit on the number of rows in a range, or the limit is documented. A two-year range on today's data is under 100 rows. | Whether paging or "showing first N" states are needed. This doc assumes no paging. |
| A6 | `from > to` returns `400`, not an empty list. The UI also blocks that case before sending (see 3.6). | Which state shows |

## 2. Fetch model

Today, every keystroke in Search re-downloads the index and every year file. Nothing is cached or cancelled, so a slow, older response can overwrite a newer one.

Phase 1 model:

1. **Server-side params:** `board`, `from`, `to`. Changing From or To triggers a request (debounced 180ms, same as today).
2. **Client-side filters:** Search, Category, and (local) Region and City. They run `filterEvents` on the last response and **never** fetch. This keeps `filterEvents` client-side, as the plan requires.
3. **One request at a time:** a new request aborts the previous one (`AbortController`). A response is rendered only if it belongs to the latest request.
4. **Timeout:** 10 seconds, then treat it as an error (3.5).
5. **Local board options:** Region and City options are built from the last successful response (as `local.js` does today). They keep their old options while a request is in flight.

## 3. States

One state at a time. `#result-count` is the live region (`role="status"`) for every state. `#board` loses `aria-live` (system §6.2).

```
                 +-----------+   200, rows      +-------+
   page load --> | LOADING   | ---------------> | READY |<----+
                 +-----------+                  +-------+     |
                   |  |  200, []                  | date change  |
                   |  +--------> EMPTY_BOARD /    v              |
                   |             EMPTY_FILTERED  REFRESHING -----+
                   | error/timeout                 | error/timeout
                   v                               v
                 ERROR (no data)                 REFRESH_ERROR (keeps stale rows)
```

Typing in Search, or changing Category, Region, or City, moves between READY, EMPTY_FILTERED, and back without a request.

### 3.1 LOADING (first load, no data yet)

- `#board` gets `aria-busy="true"`.
- Result count reads the loading copy at once.
- **Skeleton rows appear only if the request takes longer than 300ms**, so a fast or cached load doesn't flash. Three `.event-row.is-skeleton` rows (system §6.10). No shimmer animation under `prefers-reduced-motion`.
- Filters stay usable. Search and Category input is kept and applied when data arrives. On the local board, Region and City are `disabled` until the first response (they have no options yet).
- "Submit an event" stays usable.

```
360px                                   1280px
+--------------------------------+      +------------------------------------------------------------+
| boardpost                      |      | boardpost                              [Submit an event]   |
| Public cycling events, ...     |      | Public cycling events, posted in one place.                 |
| [Submit an event]              |      |                                                             |
|                                |      | SEARCH [..........................]  CATEGORY [All      v] |
| SEARCH   [....................]|      | FROM [2026-12-04] TO [2028-12-04]   [Clear filters]        |
| CATEGORY [All               v] |      |                                                             |
| FROM     [2026-12-04        ]  |      | Loading events…                                             |
| TO       [2028-12-04        ]  |      | +--------------------------------------------------------+ |
| [Clear filters]                |      | | ██████████████      ██████   ██████   ██████   ░░░░░ | |
|                                |      | +--------------------------------------------------------+ |
| Loading events…                |      | | ███████████         ██████   ██████   ██████   ░░░░░ | |
| +----------------------------+ |      | +--------------------------------------------------------+ |
| | ████████████               | |      | | █████████████████   ██████   ██████   ██████   ░░░░░ | |
| | ██████  ██████             | |      | +--------------------------------------------------------+ |
| +----------------------------+ |      +------------------------------------------------------------+
| (x3, shown after 300ms)        |
+--------------------------------+
```

### 3.2 READY

The board as it renders today. Result count reads "`N` events". Nothing else changes in Phase 1.

### 3.3 REFRESHING (From or To changed, data on screen)

- **Keep the current rows on screen.** Don't clear to a skeleton, which would jump the page.
- `#board` gets `aria-busy="true"`, and the rows dim to 60% opacity (`.board.is-refreshing`; no transition under reduced motion).
- Result count reads "Updating…". If the request takes longer than 300ms, the screen reader announces it. Under 300ms the count goes straight to the new number.
- When the response arrives: READY, EMPTY_FILTERED, or EMPTY_BOARD.

### 3.4 EMPTY: two kinds

Which one shows depends on whether the user has narrowed anything. **Filters are "set"** when Search is not blank, Category (or local Region or City) is not `All`, or From and To differ from the default range (today to today + 2 years, per `applyDefaultDateRange`).

**EMPTY_FILTERED**: data exists, or filters are set, and nothing matches.

```
| No events match these filters.                     |   <- result count
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
| :  Nothing matches your search and dates.        :  |
| :  [Clear filters]   or   [add an event]         :  |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
```

- "Clear filters" here does the same as the filter-bar button. After clearing, focus moves to `#result-count` (which gets `tabindex="-1"`), because the button that had focus is gone.
- "add an event" opens the submit dialog, as today.

**EMPTY_BOARD**: the API returned no rows for the default range, and no filters are set. Today this can't happen with seed data. After the D1 cutover it can (fresh environment, or a quiet season on the local board).

```
| No upcoming events yet.                            |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
| :  Know a ride or race? Post it here.            :  |
| :  [Submit an event]                             :  |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
```

- No "Clear filters": there is nothing to clear.
- The panel button is a `.btn-primary`. It duplicates the header button on purpose, because on a phone the header button is off screen once the user scrolls.

### 3.5 ERROR (first load failed, no data)

Triggered by a network failure, `5xx`, timeout, or a body that isn't JSON.

```
| Could not load events.                             |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
| :  We couldn't reach the board. Check your       :  |
| :  connection and try again.                     :  |
| :  [Try again]                                   :  |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
```

- **Try again** (`.btn-ghost`) re-runs the last request. While it runs, the button is `disabled` with `aria-disabled`, and its label stays "Try again". The result count says "Loading events…".
- On success, focus moves to `#result-count`. On another failure, focus stays on the button.
- When `navigator.onLine` is `false`, use the offline copy (section 4). Also listen for the `online` event and retry once, automatically.
- `400` from the API means our own request was wrong. Show the generic copy, not the server message, and log it with `console.error`.

### 3.6 REFRESH_ERROR (data on screen, the date change failed)

- **Keep the stale rows**, at full opacity.
- Show an inline notice above the board: `.board-notice[data-kind="error"]`, styled as the form note (system §6.8) on a `--color-surface-subtle` band.

```
| 12 events                                          |
| ! Couldn't update for these dates. [Try again]     |
|   Showing results for Dec 4, 2026 – Dec 4, 2028.   |
| +------------------------------------------------+ |
| | Autumn Crit Series Finale ...                  | |
```

- The notice says which range the stale rows cover, so the rows don't look like the new dates' answer.
- It has `role="alert"`, so it is announced once.
- It disappears on the next successful response.

**From after To** never reaches the API. The date fields get `aria-invalid="true"`, a field error under To reads "End date must be on or after the start date." (system §6.7), and the board stays as it was. No request goes out.

### 3.7 Deep link to an event that isn't loaded

`filter-ui-submit-defaults` and `local-events` open the detail from `?event=<id>`. If that id is not in the response (past event, outside the range, unpublished, or removed):

- Don't open the dialog or expand anything.
- Show a `.board-notice` (no `role="alert"`; `role="status"` is enough): "That event isn't on the board. It may have passed or been removed." with a "Dismiss" text button.
- Remove `event` from the URL with `history.replaceState` and `searchWithEventId(search, null)` from `public/lib/event-detail.js`.

---

## 4. Copy

Sentence case. No exclamation marks. Don't blame the user. "Board" means whichever board the page shows.

| State | `#result-count` | Panel / notice text | Action(s) |
|---|---|---|---|
| LOADING | Loading events… | — (skeleton after 300ms) | — |
| READY | 1 event / `N` events | — | — |
| REFRESHING | Updating… | — | — |
| EMPTY_FILTERED, events board | No events match these filters. | Nothing matches your search and dates. | **Clear filters**, or **add an event** |
| EMPTY_FILTERED, local board | No events match these filters. | Nothing matches your search, place, and dates. | **Clear filters**, or **add a local event** |
| EMPTY_BOARD, events board | No upcoming events yet. | Know a ride or race? Post it here. | **Submit an event** |
| EMPTY_BOARD, local board | No upcoming local events yet. | Know a group ride or meetup in town? Post it here. | **Submit a local event** |
| ERROR | Could not load events. | We couldn't reach the board. Check your connection and try again. | **Try again** |
| ERROR, offline | You're offline. | The board will load when you're back online. | **Try again** |
| ERROR, timeout | Could not load events. | The board is taking too long to load. Try again in a moment. | **Try again** |
| REFRESH_ERROR | `N` events (unchanged) | Couldn't update for these dates. Showing results for `<from> – <to>`. | **Try again** |
| From > To | (unchanged) | Field error under To: End date must be on or after the start date. | — |
| Deep link not found | (unchanged) | That event isn't on the board. It may have passed or been removed. | **Dismiss** |

Retired copy: "Something went wrong loading the board." / "…the local board." It doesn't say what to do next.

The submit-success note ("submitted for review") is unchanged in this task. After P1-API-4 it should add: "It will appear here once it's approved." (wording in the P1 submit-flow doc, not here).

---

## 5. New classes and tokens

All built from the tokens in system.md. No new color values.

| Class | Based on | Notes |
|---|---|---|
| `.event-row.is-skeleton` | `.event-row` | Blocks are `--color-bg-alt` bars, `--radius-sm`. `aria-hidden="true"`. No hover. |
| `.board.is-refreshing` | `.board` | `opacity: 0.6`, `transition: opacity var(--duration-base) var(--ease)` |
| `.board-notice` | `.form-note` | `--text-sm`, padding `var(--space-xs) var(--space-sm)`, `--radius-sm`, `--color-surface-subtle`. `[data-kind="error"]` uses `--color-danger` text (5.07:1 or better on that surface with grain unmeasured). Icon "!" is decorative, and the text carries the meaning. |
| `.empty .btn`, `.error-state .btn` | `.btn` | Top margin `var(--space-sm)` |

Timing constants (JS, not CSS): `SKELETON_DELAY_MS = 300`, `REQUEST_TIMEOUT_MS = 10000`, `DATE_DEBOUNCE_MS = 180`.

## 6. Mock for building before P1-API-3

The UI is built against a local mock of `GET /api/events`, then switched to the real endpoint. Proposal, to agree with `bp-api` (owns the contract) and `bp-qa` (owns `test/fakes`):

- The mock serves the OpenAPI example responses from P1-API-1, filtered by `board`, `from`, `to`.
- A `?mock=` query on the page picks a scenario: `slow` (2s delay, shows the skeleton), `empty`, `error` (503), `timeout` (never responds), `bad` (non-JSON 200), `offline` (fetch rejects).
- The mock is dev-only and never loads in production. Where it lives (a `server.js` route or a `test/fakes` module) is for `bp-api` and `bp-qa` to decide.

## 7. Acceptance checks (input to P1-QA-3)

Run on both boards, at 360px and 1280px, keyboard only for the focus checks.

1. First load under 300ms: no skeleton appears, and the result count goes from "Loading events…" to "`N` events".
2. `?mock=slow`: three skeleton rows appear after 300ms, and `#board[aria-busy="true"]` is set during the load.
3. Typing in Search, or changing Category (local: Region, City), makes **no** network request (check DevTools Network).
4. Changing From fires one request after 180ms. Changing it twice quickly fires two, and only the second response renders.
5. `?mock=empty` with default filters shows EMPTY_BOARD copy and **no** Clear filters button.
6. A search with no matches shows EMPTY_FILTERED. Activating its Clear filters resets all filters, and focus lands on the result count.
7. `?mock=error` shows ERROR. Try again re-requests. On a second failure, focus stays on Try again.
8. Load ok, then change dates with `?mock=error` active for the second request: the stale rows stay, and the notice names the old range.
9. From after To: no request, and the To field shows the error and has `aria-invalid="true"`.
10. `?event=<unknown id>`: no dialog, the notice shows, and the URL loses `event`.
11. A screen reader (VoiceOver on iOS Safari, NVDA on Firefox) announces each result-count change once, and doesn't read the list.
12. Counts and order match the pre-migration board for fixed dates (P1-QA-3).

# Phase 1: board loading, empty, and error states (P1-FE-1 design)

Status: **approved by the product owner (D35), with two changes:** the events-board EMPTY_BOARD text is "Know an event? Post it here.", and every local-board row is **DEFERRED** (local events are on hold, D-8), not approved. Built in P1-FE-1 (`public/app.js`, `public/board-data.js`). Built on the tokens and components in `docs/design/system.md`. Section numbers like "system §6.9" point there.

| Board | Page | Script | Reads before Phase 1 | Reads in Phase 1 |
|---|---|---|---|---|
| Events | `public/index.html` | `public/app.js` | `data/events/index.json` + `YYYY.json` | `GET /api/events?board=events&from=&to=` |
| Local | DEFERRED | — | — | DEFERRED. The API refuses `board=local` with 400 `invalid_board`. |

The year files are frozen and stay in the repo, but the board no longer reads them. There is **no fallback** to them: if the API can't be reached, the board shows ERROR (3.5). A silent fallback would show a frozen list that drifts from D1 as events are published, with nothing telling the visitor.

---

## 1. API contract (confirmed, `docs/api/openapi.yaml`)

| # | Contract | What the board does |
|---|---|---|
| A1 | `200` body is `{ events, truncated }`. Events are today's shape plus `sport`, sorted by date, then name, then id. | Reads `events`; ignores unknown fields. |
| A2 | Neither bound means `from` is today **in UTC**. Only `to` means no lower bound. | The board always sends its own `from` (the visitor's local today) for the default view, because local and UTC today differ around midnight. Only `to` set sends only `to`, matching `filterEvents`. |
| A3 | Errors are `{ error: { code, message } }`: `400` (`invalid_board`, `invalid_sport`, `invalid_date`, `invalid_range`), `405`, `503` `unavailable`. | `400` means the board built a bad request: generic copy, `console.error` with the server message. Everything else non-2xx is ERROR. |
| A4 | `Cache-Control: public, max-age=0, s-maxage=60` (edge-cached 60 s). | A newly published event can take up to a minute to appear. |
| A5 | At most 1000 rows; more sets `truncated: true`. | A status notice (section 4). No paging. Today's data is 14 rows. |
| A6 | `from > to` returns `400 invalid_range`. | The board never sends it (3.6). |

## 2. Fetch model

Today, every keystroke in Search re-downloads the index and every year file. Nothing is cached or cancelled, so a slow, older response can overwrite a newer one.

Phase 1 model:

1. **Server-side params:** `board`, `from`, `to`. Changing From or To triggers a request (debounced 180ms, same as today). `sport` is not sent (all sports).
2. **Client-side filters:** Search and Category. They run `filterEvents` on the last response and **never** fetch. This keeps `filterEvents` client-side, as the plan requires. Search is debounced 180ms so the result count isn't announced on every keystroke; Category applies at once. `filterEvents` gets the range of the rows on screen, not the inputs, so a failed date change (3.6) leaves the stale rows intact.
3. **One request at a time:** a new request aborts the previous one (`AbortController`). A response is rendered only if it belongs to the latest request.
4. **Timeout:** 10 seconds, then treat it as an error (3.5).
5. **Local board options:** DEFERRED.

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

Typing in Search, or changing Category, moves between READY, EMPTY_FILTERED, and back without a request.

### 3.1 LOADING (first load, no data yet)

- `#board` gets `aria-busy="true"`.
- Result count reads the loading copy at once.
- **Skeleton rows appear only if the request takes longer than 300ms**, so a fast or cached load doesn't flash. Three `.event-row.is-skeleton` rows (system §6.10). No shimmer animation under `prefers-reduced-motion`.
- Filters stay usable. Search and Category input is kept and applied when data arrives.
- "Submit an event" stays usable.

```
360px                                   1280px
+--------------------------------+      +------------------------------------------------------------+
| boardpost                      |      | boardpost                              [Submit an event]   |
| Public events, posted in ...    |      | Public events, posted in one place.                         |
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
- `#board` gets `aria-busy="true"` at once.
- After 300ms, the rows dim to 60% opacity (`.board.is-refreshing`; no transition under reduced motion) and the result count reads "Updating…". Under 300ms nothing visible changes, and the count goes straight to the new number. (Built: the dim waits for the same 300ms as the copy, so a cached response doesn't flicker.)
- When the response arrives: READY, EMPTY_FILTERED, or EMPTY_BOARD.

### 3.4 EMPTY: two kinds

Which one shows depends on whether the user has narrowed anything. **Filters are "set"** when Search is not blank, Category is not `All`, or From and To differ from the default range (today to today + 2 years, per `applyDefaultDateRange`).

**EMPTY_FILTERED**: data exists, or filters are set, and nothing matches.

```
| No events match these filters.                     |   <- result count
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
| :  Nothing matches your search and dates.        :  |
| :  [Clear filters]   or   add an event           :  |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
```

- "Clear filters" here does the same as the filter-bar button. After clearing, focus moves to `#result-count` (which gets `tabindex="-1"`), because the button that had focus is gone.
- "add an event" opens the submit dialog, as today. It is an inline text button (`.text-btn`), still 44px tall (D32).

**EMPTY_BOARD**: the API returned no rows for the default range, and no filters are set. It happens on a fresh environment (local D1 before `0002`) or in a quiet season.

```
| No upcoming events yet.                            |
| +- - - - - - - - - - - - - - - - - - - - - - - - +  |
| :  Know an event? Post it here.                  :  |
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

- **Try again** (`.btn-ghost`) re-runs the request for the current dates. While it runs, the button has `aria-disabled="true"` (not `disabled`, which would drop focus), and its label stays "Try again". The result count says "Loading events…".
- On success, focus moves to `#result-count`. On another failure, focus stays on the button.
- When `navigator.onLine` is `false`, use the offline copy (section 4). Also listen for the `online` event and retry once, automatically (after ERROR or REFRESH_ERROR).
- `400` from the API means our own request was wrong. Show the generic copy, not the server message, and log it with `console.error`.

### 3.6 REFRESH_ERROR (data on screen, the date change failed)

- **Keep the stale rows**, at full opacity.
- Show an inline notice above the board: `.board-notice[data-kind="error"]` in `#refresh-notice`, styled as the form note (system §6.8) on `--color-surface-raised` (built: `--color-danger` fails 4.5:1 on `--color-surface-subtle` over the darkest page stop, system §1.3).

```
| 12 events                                          |
| ! Couldn't update for these dates. [Try again]     |
|   Showing results for Dec 4, 2026 – Dec 4, 2028.   |
| +------------------------------------------------+ |
| | Autumn Crit Series Finale ...                  | |
```

- The notice says which range the stale rows cover, so the rows don't look like the new dates' answer.
- Its container has `role="alert"` and stays in the page, empty, so filling it is announced once. Try again behaves as in 3.5 and keeps focus on a second failure.
- It disappears on the next successful response.

**From after To** never reaches the API. If it happens before the first response arrives, that first request (for the earlier, valid dates) is left to finish, so the board fills in instead of staying on "Loading events…". If there is no data and no request in flight (ERROR), the ERROR panel stays and Try again does nothing until the dates are fixed. Both date fields get `aria-invalid="true"` and `aria-describedby` the field error, which shows under the filter row and reads "End date must be on or after the start date." (system §6.7). The board stays as it was. No request goes out.

### 3.7 Deep link to an event that isn't loaded

The board opens the detail from `?event=<id>`. If that id is not in the response (a past event, or outside the range), on load or on Back/Forward, the board asks `GET /api/events/:id` for it. If the event is published, it opens in the detail dialog at every width (its row isn't on the board). Only if the API answers 404 (unpublished, removed, or unknown), or the lookup fails:

- Don't open the dialog or expand anything.
- Show a `.board-notice` in `#status-notice` (`role="status"`, not `alert`): "That event isn't on the board. It may have been removed." (404), or "Couldn't load that event. Try the link again in a moment." (the lookup failed), with a **Dismiss** button. Dismiss moves focus to the result count.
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
| EMPTY_FILTERED, local board | DEFERRED | DEFERRED | DEFERRED |
| EMPTY_BOARD, events board | No upcoming events yet. | Know an event? Post it here. | **Submit an event** |
| EMPTY_BOARD, local board | DEFERRED | DEFERRED | DEFERRED |
| ERROR | Could not load events. | We couldn't reach the board. Check your connection and try again. | **Try again** |
| ERROR, offline | You're offline. | The board will load when you're back online. | **Try again** |
| ERROR, timeout | Could not load events. | The board is taking too long to load. Try again in a moment. | **Try again** |
| REFRESH_ERROR | `N` events (unchanged) | Couldn't update for these dates. Showing results for `<from> – <to>`. | **Try again** |
| From > To | (unchanged) | Field error under To: End date must be on or after the start date. | — |
| Deep link not found (404) | (unchanged) | That event isn't on the board. It may have been removed. | **Dismiss** |
| Deep link lookup failed | (unchanged) | Couldn't load that event. Try the link again in a moment. | **Dismiss** |
| Truncated (A5) | `N` events | Showing the first 1,000 events. Narrow the dates to see the rest. | — |

Retired copy: "Something went wrong loading the board." It doesn't say what to do next. Also retired: "Try clearing filters, or add an event." (replaced by the EMPTY_FILTERED panel).

The copy lives in one place, `COPY` in `public/board-data.js`.

The submit-success note ("submitted for review") is unchanged in this task. After P1-API-4 it should add: "It will appear here once it's approved." (wording in the P1 submit-flow doc, not here).

---

## 5. New classes and tokens

All built from the tokens in system.md. No new color values.

| Class | Based on | Notes |
|---|---|---|
| `.event-row.is-skeleton` | `.event-row` | Blocks are `--color-bg-alt` bars, `--radius-sm`. `aria-hidden="true"`. No hover. |
| `.board.is-refreshing` | `.board` | `opacity: 0.6`, `transition: opacity var(--duration-base) var(--ease)` |
| `.board-notice` | `.form-note` | `--text-sm`, padding `var(--space-xs) var(--space-sm)`, `--radius-sm`, `--color-surface-raised`. `[data-kind="error"]` uses `--color-danger` text (6.23:1 on that surface). Icon "!" is decorative (`aria-hidden`), and the text carries the meaning. |
| `.empty .btn`, `.error-state .btn` | `.btn` | Top margin `var(--space-sm)` |
| `.text-btn` | replaces `.empty button` | Inline text action, underlined, `--control-height` min height |
| `.btn-compact` | `.btn` | `--button-pad-compact`; still `--control-height` tall |
| `.field-error`, `[aria-invalid="true"]` | system §6.7 | `--color-danger` text and border |

Timing constants (JS, `public/board-data.js`): `SKELETON_DELAY_MS = 300`, `REQUEST_TIMEOUT_MS = 10000`, `DATE_DEBOUNCE_MS = 180`, `SEARCH_DEBOUNCE_MS = 180`.

## 6. Testing the states locally

No page-level mock ships. The decisions (query, response handling, empty kind, error copy) are pure functions in `public/board-data.js`, unit-tested in `test/board-data.test.js`. In the browser, against `npm run worker:dev` (`wrangler dev`):

| State | How |
|---|---|
| READY | Local D1 with `0001` and `0002` applied. |
| EMPTY_BOARD | Local D1 with only `0001` applied, or a fresh local state. |
| ERROR | Stop `wrangler dev` after the page loads, then reload with the cache disabled; or block `api/events` in DevTools (request blocking). |
| ERROR, offline | DevTools Network → Offline, then reload with the cache disabled. Going back online retries. |
| Slow / skeleton / Updating… | DevTools network throttling (Slow 3G). |
| REFRESH_ERROR | Load, then block `api/events` and change From. |

## 7. Acceptance checks (input to P1-QA-3)

Run on the events board, at 360px and 1280px, keyboard only for the focus checks. Setups are in section 6.

1. First load under 300ms: no skeleton appears, and the result count goes from "Loading events…" to "`N` events".
2. Throttled (Slow 3G): three skeleton rows appear after 300ms, and `#board[aria-busy="true"]` is set during the load.
3. Typing in Search, or changing Category, makes **no** network request (check DevTools Network).
4. Changing From fires one request after 180ms. Two changes within 180ms fire one request (the debounce restarts). Two changes more than 180ms apart fire two, and only the second response renders, even if the first arrives later.
5. EMPTY_BOARD setup with default filters shows EMPTY_BOARD copy and **no** Clear filters button.
6. A search with no matches shows EMPTY_FILTERED. Activating its Clear filters resets all filters, and focus lands on the result count.
7. `api/events` blocked: ERROR shows. Try again re-requests. On a second failure, focus stays on Try again.
8. Load ok, then change dates with `api/events` blocked for the second request: the stale rows stay, and the notice names the old range.
9. From after To: no request, and the To field shows the error and has `aria-invalid="true"`.
10. `?event=<unknown id>`: no dialog, the notice shows, and the URL loses `event`.
11. A screen reader (VoiceOver on iOS Safari, NVDA on Firefox) announces each result-count change once, and doesn't read the list.
12. Counts and order match the pre-migration board for fixed dates (P1-QA-3).
13. Around midnight (or with the system clock set so local and UTC dates differ), the first request's `from` is the visitor's local date.
14. No request goes to `fonts.googleapis.com` or `fonts.gstatic.com` (D36).

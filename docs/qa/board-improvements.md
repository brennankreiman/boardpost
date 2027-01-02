# Board improvements: staging checklist

The product owner approved items A1–A7 and B1–B8 on 2026-12-31, and then the schedule look (section C). Run this on `https://staging.boardpost.app` after each item merges, and again for all of them before promoting to production.

**Rules for the run:**

- Read-only on production: GET requests and a browser only.
- Submissions are made on staging only. Name each one "QA … please reject" and reject it afterwards with `docs/api/moderation-runbook.md`.
- Check every item at 320px, 360px and desktop width, and with the keyboard alone, unless the row says otherwise.
- Record the commit, the date and PASS or FAIL in the results table at the end.

## A. No product decision needed

| Item | Check | Expected |
| --- | --- | --- |
| **A1** Date rules on new submissions | Submit with the event date yesterday (in your own time zone). | Refused with a clear message. The form keeps the values. |
| | Submit with the event date today, and again with it tomorrow, from a browser set to UTC−10 and to UTC+14. | Both accepted. The rule allows a day either side, so no time zone wrongly refuses today. |
| | Submit with register-by after the event date. | Refused with a clear message. |
| | Submit with register-by equal to the event date. | Accepted. |
| | Send the same bad dates by `curl` to `/api/submissions`. | `400 invalid_submission`, with the problems in `error.detail.issues`. The server applies the rule, not only the form. |
| | Publish an existing pending row whose dates now break the rule (moderation runbook, staging). Run `node scripts/import-year-files.js --check`. | The publish succeeds, and the check still passes. The rule applies only to new submissions. |
| **A2** `GET /api/events/:id` | Request a published id, a pending id, a cancelled id, an unknown id, and `/api/events/%3Cscript%3E`. | `200` with the board's event shape for the first. `404` JSON for the other four, never the row's data. |
| | Open `/?event=<id>` for a past event, and for one outside the default dates. | The event opens instead of "That event isn't on the board". |
| **A3** Edge cache and asset caching | GET `/api/events` twice with `curl -s -o /dev/null -D -`. Not `curl -I`: HEAD requests skip the edge cache. | The second answer has `cf-cache-status: HIT`, and its `Cache-Control` is still `public, max-age=0, s-maxage=60`, the same as the first. |
| | Publish or unpublish an event on staging, then reload the board every 10 s. | The change shows within about 60 s, never later. |
| | `curl -sI` a font file and `index.html`. | Fonts are `immutable` with a long `max-age`. `index.html` still revalidates. A changed file gets a new URL or still revalidates, so a deploy is never stuck behind a stale cache. |
| **A4** Errors never show Cloudflare's 1101 page | Read the unit test that throws inside the Worker (staging has no way to trigger one). | `/api/*` gets `500` JSON `{ error: { code: "internal" } }` with `no-store`. A page path gets a branded 500 page, not Cloudflare's. |
| **A5** Page heading | Use VoiceOver's rotor (Headings), or list `h1`–`h3` in DevTools. | There is one `h1`, "boardpost", which looks the same as before, then the dialogs' `h2`s. |
| **A6** Share button and tab title | Open an event. | The tab title becomes the event name. Closing the event restores the page title. |
| | Activate Share on an iPhone, then on desktop. | The share sheet opens with the event link on the iPhone. On desktop the link is copied and a confirmation is announced. The copied URL opens that event. |
| **A7** Month headings | Load the default board, filter by a category, then search. | A heading such as "February 2027" comes before each month's first event, and no month heading is left with no events under it. Headings appear in the rotor's Headings list. |

## B. Product-owner choices

| Item | Check | Expected |
| --- | --- | --- |
| **B1** "Registration closed" | Find an event whose register-by date has passed but whose event date has not. | It stays on the board with a "Registration closed" label in text, not only colour, in the list and in the detail. The register-by date is struck through. "Closes soon" still shows for 0–14 days ahead. |
| | Look at the event's link in the row, the inline detail (phones) and the dialog (desktop). | The link to the signup page stays, but reads "Event page" in a secondary style: a muted text link in the row, an outlined button in the detail. It opens in a new tab. There is no disabled Register button anywhere. |
| | Open the closed event in the dialog, close it, then open an event that is still open. | The open event shows the dark "Register" button again, not "Event page". |
| | Check the event on the day of its deadline. | Still open on the deadline day itself. |
| **B2** Share previews, sitemap, JSON-LD | `curl -s /` and read `<head>`. | A meta description, `og:title`, `og:description`, `og:url`, `og:image`, `twitter:card` and a canonical link to `https://boardpost.app/`. |
| | `curl -s "/?event=<id>"` for a normal event. | The title and `og:*` show that event's name, date and description. JSON-LD of type `SportsEvent` parses as valid JSON. Paste the URL into a link-preview checker. |
| | On staging, create an event named `Ride "One" </title><script>alert(1)</script> & Co` and a description with `<b>`, quotes and a newline, publish it, then `curl` its `?event=` URL. | Every value is escaped: no raw `<script>` or `</title>` in `<head>`, no unescaped `"` inside an attribute, and `</script>` can't close the JSON-LD (`<` is written as `\u003c`). The page renders normally. |
| | Request `/?event=<unknown>` and `/?event=<pending id>`. | The site-wide tags only. No pending data leaks. |
| | Open the share image. | It is 1200×630. It uses only the self-hosted OFL fonts or the wordmark as an image, never a purchased font. |
| | `curl /sitemap.xml` and `/robots.txt`. | The sitemap lists `/` and upcoming published events only. robots.txt points to it. |
| **B3** Phone Filters button | At 320, 360 and 390px. | Search stays visible. Category and dates fold into "Filters", which shows a count when any are set ("Filters · 2"). Desktop is unchanged. |
| | Keyboard and VoiceOver. | The button reads as collapsed or expanded. Tab order is Search, then Filters, then the revealed controls in visual order, then the results. Escape or the button closes it, and focus stays on the button. |
| | Set a filter, then collapse. | The filter still applies and the count stays right. Clear filters resets the count. |
| **B4** Add to calendar | Download the `.ics` for an event. Open it in Apple Calendar and in Google Calendar (import). | One all-day entry on the event date, in every time zone, with the name, location, description and link. Commas, semicolons and newlines in the text come through intact. Lines longer than 75 octets are folded. |
| **B5** Search matches the category | Search "gravel", then "mtb". | The Gravel and MTB events appear, including ones without the word in their name or place. |
| **B6** Date preset chips | Activate each chip. | Each sets From and To as documented and loads the board once. The chosen chip reads as selected (`aria-pressed` or equivalent). Editing a date by hand leaves no chip selected. |
| | Keyboard and VoiceOver. | The chips come after the dates in Tab order, matching where they appear, and are announced with their state. Clear filters goes back to the default chip. |
| | Use From after To under Custom. | The range error still works. |
| **B7** Tagline and footer | Read the page top and bottom. | The approved copy, word for word. The footer has about, how review works, a contact address and a privacy note that mentions the analytics. No sideways scroll at 320. |
| **B8** Security headers | `curl -sI` `/`, `/api/events` and a 404 path. | `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` and a `Content-Security-Policy` on HTML. |
| | Load the board with DevTools open, then: <br>• open and close the detail dialog and the form; <br>• submit on staging; <br>• load the 404 page; <br>• let the analytics beacon fire. | No CSP violations in the console. The fonts load, the dialogs open, the 404 page keeps its inline styles and data-URI images, the submit reaches `/api/submissions`, and the beacon is either allowed or the PO has chosen to drop it. |

## C. Schedule look

Check these at 320px, 360px, 390px and 1280px, plus 800px and 1100px for C3. Step (d), "Add this month to my calendar", is paused by the product owner and is not in this checklist.

| Item | Check | Expected |
| --- | --- | --- |
| **C1** Type and paper | Look at the board and the 404 page. DevTools: the computed fonts. | Warm off-white paper (`#faf8f3`) with no grain or gradient. Body text is Inter, month headings are Newsreader, and Syne is used only for the wordmark. The 404 and 500 pages match the board. |
| **C2** Overview timeline | Look above the list. It replaced the month strip (#89). | One line from the first month with events to the month the last event ends in, empty months included. Each month has a rule, a short name and a count; the year shows on the first month and on each January. Months with events are buttons; empty months say "none yet" in muted text (at least 4.5:1) and are not buttons. Each event is a bar in its category's colour, at least 9px wide, stacked in lanes so none overlap. The line stays with only one month left. |
| | Widths. | Each month gets at least 72px from 641px and at least 96px on phones. When the months fit, the line fills the width with no scroll. When they don't (phones, or many months), the line scrolls sideways inside the overview, never the page, with a fade on the right edge that goes once it's scrolled to the end. Resizing redraws it. |
| | Activate a month with the keyboard (Enter or Space), then with the mouse. | The page scrolls to that month's heading and focus moves to it, with a visible focus ring. The next Tab goes to the month's first event. With reduced motion turned on, the jump is instant. |
| | Tab and Shift+Tab through the months at 320 and 390. | Each focused month scrolls fully into view, clear of the fade, and the page doesn't jump vertically. |
| | Click or tap a bar. Hover one with a mouse. | A click scrolls to that event's row, focuses its name and highlights the row for about 2 seconds. Hovering shows a card with the name, the date (or "Mon, Mar 1 – Sun, Mar 14" for a multi-day event) and the category. No card on touch. |
| | Keyboard and VoiceOver. | The overview is a landmark, "Events by month". The bars, rules and card are hidden from screen readers and aren't focusable; only the month buttons are. |
| | Filter by a category, then search for something with one result, then for nothing. | The line redraws for what's on screen: it recounts months and drops bars, and months the filter empties become "none yet". With one result, a one-month line stays. With nothing found, the overview goes. |
| | Read each month's summary line under its heading (#100). | Only the count: "1 event." or "N events.", in small muted text (14px, at least 4.5:1) under the heading. No register-by date, no "Next to close" and no "Registration has closed". |
| **C3** Rows, timeline, legend | Read a few rows. | The name, then "Category · Place". The date ("Sun, Jan 31"), then "Register by <date> · <cost>", with the year only when it differs. A price moves to the next line whole instead of splitting. The link is "Register" (bold, ink, underlined) or "Event page" once registration has closed. Phones stack the row as name and link, then date and terms, then the timeline. |
| | Look at the timelines. | Each row's block sits on the event day, in the category's colour. An ink tick marks the register-by day only when it falls in the same month. On a same-day deadline, the tick is drawn on top of the block. From 961px a day axis labels each month (1, 8, 15, 22, 29, and February ends at 22). No block runs past the end of its track. |
| | Look at the legend, then filter by one category. | The legend lists only the categories on screen, plus "Register-by date". Every category colour is at least 3:1 on the paper and on the row hover, and none is close to the tick ink. |
| | Keyboard and VoiceOver. | The timelines, axis and legend are hidden from screen readers and contain nothing focusable. Tab order: the overview's month buttons, then each row's name button and link. |
| | Open an event in the dialog (desktop) and inline (phones), and by an `?event=` link. | The detail, Share, Add to calendar and the "Registration closed" badge work as before. |
| **C4** Smaller month type | Compare the month headings with the event names, and look at the overview's month labels. | The headings are clearly larger than the event names at every width. No overview label overflows its month. |
| **C5** Multi-day events (#90, once merged) | On an event with an end date: the board, the overview, the event page and Add to calendar. | It stays on the board through its last day, and a `from`/`to` range that overlaps any of its days includes it. Its overview bar spans every day, across a month rule when it runs into the next month. The event page description shows the range, and its JSON-LD `endDate` is the last day. The `.ics` `DTEND` is the day after the last day. One-day events are unchanged. |
| | `curl` a submission on staging with an end date 14 days after the event date, one before it, and one 13 days after (named "QA … please reject"). | 400 "An event can run for at most 14 days.", 400 "The end date must be on or after the event date.", then 201. |

## Across every item

- `npm test` passes on the merged commit.
- `node test/parity/phase-1-parity.js --base https://staging.boardpost.app` passes. This holds only until a moderation change on staging; after that, expect the changed events to be reported.
- At 320px, 360px and desktop width: nothing scrolls sideways or is clipped, and there are no console errors.
- Run `docs/qa/phase-1.md`'s VoiceOver script once after B3 and B6 have merged.

## Results

Staging test submissions to reject (moderation runbook): "QA A1 equal deadline please reject", "QA A1 UTC-10 today please reject", "QA A1 UTC-10 tomorrow please reject", "QA A1 UTC+14 today please reject", "QA A1 UTC+14 tomorrow please reject", plus "QA sweep past date, please reject" from the 2026-12-30 sweep, and "QA C5 fourteen days please reject" from 2027-01-02.

| Item | Commit | Date | Result | Notes |
| --- | --- | --- | --- | --- |
| A1 | `887cdf6` | 2026-12-31 | PASS (partly not run) | The form refuses yesterday from UTC−10 and UTC+14, shows the field error, moves focus there, keeps the values and posts nothing. Today and tomorrow are accepted from both zones. `curl`: past date and late register-by give `400 invalid_submission`, and register-by on the event date gives 201. Not run: publishing an old pending row, which needs the moderation token (PO). |
| A2 | `887cdf6` | 2026-12-31 | PASS | A past event (`evt-009`) gives 200. Unknown and `%3Cscript%3E` ids give `404` with `no-store`. `/?event=evt-009` opens the dialog at 320, 360 and 1280. An unknown id shows "That event isn't on the board. It may have been removed." |
| A3 | `887cdf6` | 2026-12-31 | **FAIL** | A second GET is `cf-cache-status: HIT` (HEAD requests are never cached), but the hit carries `Cache-Control: public, max-age=14400, s-maxage=60`. The zone's Browser Cache TTL overrides `max-age=0`, so browsers may keep event data for 4 hours. Applies to `/api/events` with any query and to `/api/events/:id`. `/img/*.v1.png` is immutable, and fonts, `/` and `favicon.ico` revalidate. The publish-staleness check was not run, because it needs the moderation token. |
| A3 | `396d0f8` | 2026-12-31 | PASS | After #76, GET twice from SJC on `/api/events`, `/api/events/evt-001`, the board's `from`/`to` query and a `to`-only query. Every repeat is `cf-cache-status: HIT` with `Cache-Control: public, max-age=0, s-maxage=60`, the same as the miss, and the internal `X-Boardpost-Cache-Control` header never reaches the client. The publish-staleness check still needs the moderation token. |
| A4 | `887cdf6` | 2026-12-31 | PASS (tests) | It can't be triggered on staging. Covered by `test/event-by-id.test.js`, and by headers on errors in `test/security-headers.test.js`. |
| A5 | `887cdf6` | 2026-12-31 | PASS | There is one `h1`, "boardpost", followed by month `h2`s. |
| A6 | `887cdf6` | 2026-12-31 | PASS | The tab shows `<name> · boardpost` while an event is open, and the page title comes back on close. Share copies `https://staging.boardpost.app/?event=<id>` and shows "Link copied." (clipboard stubbed). The share sheet and a real clipboard need a device. |
| A7 | `887cdf6` | 2026-12-31 | PASS | Month headings run from January to August 2027, and filtering leaves no empty month. |
| B1 | `887cdf6` | 2026-12-31 | PASS | Grasshopper (register-by Dec 29) shows "Registration closed" and a disabled Register button, in the row and the detail. |
| B2 | `887cdf6` | 2026-12-31 | PASS (partly not run) | The `/` head has the approved title, description, canonical, `og:*` and image. `/?event=evt-001` has the event title, a canonical of `https://boardpost.app/?event=evt-001` and valid JSON-LD. `robots.txt` on staging is `Disallow: /`. The sitemap has 11 URLs, all on `https://boardpost.app`. Not run: the hostile-name event, which needs a publish (it was covered locally in review), and an external preview checker. |
| B3 | `887cdf6` | 2026-12-31 | PASS | The first event is at about 351px at 320 and about 355px at 360. The Filters button toggles `aria-expanded`, and its count reads "Filters · 1" with a chip set. There's no toggle at 1280. |
| B4 | `887cdf6` | 2026-12-31 | PASS (browser) | It downloads `<slug>-<date>.ics` from the row and from the dialog. Opening the file in Apple or Google Calendar needs a device (PO). |
| B5 | `887cdf6` | 2026-12-31 | PASS | "gravel" finds 3 events and "mtb" finds 2, at every width. |
| B6 | `887cdf6` | 2026-12-31 | PASS | "Next 3 months" sets 2026-12-31 to 2027-03-31 (3 events) and is pressed. Clear filters goes back to "All upcoming" (10 events). |
| B7 | | | Not run | Not merged yet (#73). |
| B8 | `887cdf6` | 2026-12-31 | PASS | HSTS, `nosniff`, Referrer-Policy and the CSP are on `/`, `/api/events`, a 404 page, `/img` and fonts. No CSP violations in the console at 320, 360 or 1280 across the board, detail, calendar, share, deep links and 404. The analytics beacon isn't injected on staging, so check it on production after promotion. |
| B1 | `1321c7f` | 2026-12-31 | PASS | After #82. Grasshopper shows the struck date, "Registration closed" and "Event page": a muted text link in the row, an outlined button in the dialog at 1280 and inline at 390, opening in a new tab with `noopener noreferrer`. No disabled buttons. Closing it and opening Stupor Bowl shows the dark "Register" again. |
| C1 | `1321c7f` | 2026-12-31 | PASS | The paper is `#faf8f3`. Body text is Inter, headings Newsreader. The 404 page uses the same paper and Newsreader, with no DM Sans or grain. No console errors at 320, 360, 390 or 1280. The 500 page can't be triggered on staging: it was checked locally in the #80 review. |
| C2 | `1321c7f` | 2026-12-31 | PASS (month strip, since replaced by the overview) | Jan to Aug 2027, July is "none yet" (a span). Four per row at 320 to 390, eight at 1280. Nothing is current on load. Enter on February focuses its heading 20px from the top and makes it current. The next Tab is Stupor Bowl. Filtering by Gravel leaves Jan, May and Aug as buttons and clears `aria-current`. August reads "Next to close: Dec 31, 2026." |
| C3 | `1321c7f` | 2026-12-31 | PASS | 10 rows: 9 "Register" and 1 "Event page". The legend lists 6 categories plus "Register-by date", and only "Gravel" plus "Register-by date" under the Gravel filter. The day axis shows at 1280 and is hidden on phones. Nothing focusable inside hidden content, and no sideways scroll. |
| C4 | `ea8a4e0` | 2026-12-31 | PASS | Month headings are 21.6px up to about 980px, 24.2px at 1100 and 28px at 1280, against 17px event names (1.27× to 1.65×). Every heading is one line. Strip names are 20.8 to 25.4px on phones and 30.4px from 641px: no cell overflows, four per row on phones, 7 at 800, 8 at 1100 and 1280. No sideways scroll and no console errors. Note for the product owner: from 360px the strip's month names are larger than the month headings. |
| C2 | `33b881c` | 2027-01-02 | PASS | Overview timeline (#89). "Events by month" runs Jan to Aug 2027 with 10 bars, at least 9px each. July is "none yet" (a span, 6.66:1); the other months are buttons. At 320 and 390 the line is 768px inside a 280/350px scroller with a fade that drops at the end, and the page doesn't scroll sideways. At 800 and 1280 it fits with no scroll. Tab through the months at 320 and 390: each one is fully visible and clear of the fade. Enter on February focuses its heading 20px from the top with a solid ring, and the next Tab is Stupor Bowl. With reduced motion the jump is instant. The hover card reads "Sea Otter Classic — Gran Fondo, Sun, Apr 18 · Road · Monterey, CA". Clicking the bar focuses that row and highlights it for about 2 seconds. VoiceOver tree: the navigation holds only month buttons ("January 2027, 1 event"), and the bars and card are hidden. Gravel leaves Jan, May and Aug with 3 bars. "Stupor" leaves a one-month line. Nothing found removes it. No console errors. |
| C5 | `33b881c` | 2027-01-02 | PASS (partly not run) | `/api/events` gives every event `endDate: null`, so migration 0004 is applied. JSON-LD `endDate` equals `startDate` on a one-day event. `curl`: 15 days gives 400 "An event can run for at most 14 days.", an end before the start gives 400 "The end date must be on or after the event date.", and 14 days gives 201. Not run on staging: a published multi-day event (it needs a publish, PO). It was checked locally at the #90 review: board through the last day, the overview bar spans, the event page range, and `DTEND` the day after. |
| C2 | `4388172` | 2027-01-02 | PASS | Summary line (#100). January to August 2027 (no July) read "1 event.", "1 event.", "1 event.", "2 events.", "1 event.", "1 event." and "3 events." at 320, 360, 390 and 1280. The line is 14px against 16.96px event names, in `#5d584e` on `#faf8f3`. "Next to close" and "Registration has closed" are gone from the page and from the served scripts. No sideways scroll and no console errors. |
| Parity | `887cdf6` | 2026-12-31 | PASS | `--base https://staging.boardpost.app`: 190 compared, 113 non-empty, 0 failed. |

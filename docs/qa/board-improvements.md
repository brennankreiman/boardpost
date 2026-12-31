# Board improvements: staging checklist

The product owner approved items A1–A7 and B1–B8 on 2026-12-31. Run this on `https://staging.boardpost.app` after each item merges, and again for all of them before promoting to production.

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
| | Send the same bad dates by `curl` to `/api/submissions`. | `422` with `{ error: { code, message } }`. The server applies the rule, not only the form. |
| | Publish an existing pending row whose dates now break the rule (moderation runbook, staging). Run `node scripts/import-year-files.js --check`. | The publish succeeds, and the check still passes. The rule applies only to new submissions. |
| **A2** `GET /api/events/:id` | Request a published id, a pending id, a cancelled id, an unknown id, and `/api/events/%3Cscript%3E`. | `200` with the board's event shape for the first. `404` JSON for the other four, never the row's data. |
| | Open `/?event=<id>` for a past event, and for one outside the default dates. | The event opens instead of "That event isn't on the board". |
| **A3** Edge cache and asset caching | `curl -sI` `/api/events` twice. | The second answer has `cf-cache-status: HIT`. `Cache-Control` still says 60 s. |
| | Publish or unpublish an event on staging, then reload the board every 10 s. | The change shows within about 60 s, never later. |
| | `curl -sI` a font file and `index.html`. | Fonts are `immutable` with a long `max-age`. `index.html` still revalidates. A changed file gets a new URL or still revalidates, so a deploy is never stuck behind a stale cache. |
| **A4** Errors never show Cloudflare's 1101 page | Read the unit test that throws inside the Worker (staging has no way to trigger one). | `/api/*` gets `500` JSON `{ error: { code: "internal" } }` with `no-store`. A page path gets a branded 500 page, not Cloudflare's. |
| **A5** Page heading | Use VoiceOver's rotor (Headings), or list `h1`–`h3` in DevTools. | There is one `h1`, "boardpost", which looks the same as before, then the dialogs' `h2`s. |
| **A6** Share button and tab title | Open an event. | The tab title becomes the event name. Closing the event restores "boardpost — events board". |
| | Activate Share on an iPhone, then on desktop. | The share sheet opens with the event link on the iPhone. On desktop the link is copied and a confirmation is announced. The copied URL opens that event. |
| **A7** Month headings | Load the default board, filter by a category, then search. | A heading such as "February 2027" comes before each month's first event, and no month heading is left with no events under it. Headings appear in the rotor's Headings list. |

## B. Product-owner choices

| Item | Check | Expected |
| --- | --- | --- |
| **B1** "Registration closed" | Find an event whose register-by date has passed but whose event date has not. | It stays on the board with a "Registration closed" label in text, not only colour, in the list and in the detail. "Closes soon" still shows for 0–14 days ahead. |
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
| **B6** Date preset chips | Activate each chip. | Each sets From and To as documented and loads the board once. The chosen chip reads as selected (`aria-pressed` or equivalent). Editing a date by hand selects "Custom". |
| | Keyboard and VoiceOver. | The chips come before the dates in Tab order and are announced with their state. Clear filters goes back to the default chip. |
| | Use From after To under Custom. | The range error still works. |
| **B7** Tagline and footer | Read the page top and bottom. | The approved copy, word for word. The footer has about, how review works, a contact address and a privacy note that mentions the analytics. No sideways scroll at 320. |
| **B8** Security headers | `curl -sI` `/`, `/api/events` and a 404 path. | `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` and a `Content-Security-Policy` on HTML. |
| | Load the board with DevTools open, then: <br>• open and close the detail dialog and the form; <br>• submit on staging; <br>• load the 404 page; <br>• let the analytics beacon fire. | No CSP violations in the console. The fonts load, the dialogs open, the 404 page keeps its inline styles and data-URI images, the submit reaches `/api/submissions`, and the beacon is either allowed or the PO has chosen to drop it. |

## Across every item

- `npm test` passes on the merged commit.
- `node test/parity/phase-1-parity.js --base https://staging.boardpost.app` passes. This holds only until a moderation change on staging; after that, expect the changed events to be reported.
- At 320px, 360px and desktop width: nothing scrolls sideways or is clipped, and there are no console errors.
- Run `docs/qa/phase-1.md`'s VoiceOver script once after B3 and B6 have merged.

## Results

| Item | Commit | Date | Result | Notes |
| --- | --- | --- | --- | --- |
| | | | | |

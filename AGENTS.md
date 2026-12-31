# boardpost agent context

A public events board (cycling is the launch sport; the platform is sport-neutral). One Cloudflare Worker serves the static site and `/api` at `https://boardpost.app` (staging: `https://staging.boardpost.app`). The board reads events from D1 through `GET /api/events`. Visitors submit events through a form: the Worker writes a `pending` D1 row and opens a GitHub issue for review. There is no account system and no OAuth.

Read this before changing the board, the year files, or the submission Worker. The short version is `.cursor/rules/boardpost-flow.mdc`.

## Platform migration in progress (see `docs/adr/0001-platform.md`)

boardpost is moving to a Cloudflare Worker + D1 platform under the boardpost Platform Plan (2026-12-04, copied to `docs/prd/boardpost-platform-plan.md` by P0-ORC-1). The decision, its consequences, and the alternatives rejected are in [`docs/adr/0001-platform.md`](docs/adr/0001-platform.md). The target is:

- One Worker serves `public/` (static-assets binding) and `/api/*` from one origin. D1 is the event store, and R2, Cron Triggers, the Rate Limiting binding, and Turnstile are also used.
- Passwordless magic-link login with server sessions in D1. No OAuth in v1.
- Stripe Connect Standard accounts with direct charges, so the organizer is merchant of record. Stripe Sandboxes only, never test mode. Every Stripe question goes to the product owner first.
- No bundler. Relative asset URLs. Shared validation in `public/lib`.

**Phase 0 is done** (Worker hosting, custom domain, CI deploys; GitHub Pages retired). **Phase 1 is in progress:** D1 schema, the year-file import, `GET /api/events`, the board reading it, and `POST /api/submissions` into D1 with the GitHub dual-write are merged; so are the moderation API (P1-API-6) and the nightly R2 export (P1-API-5). Production runs whatever commit was last promoted, so it can lag the default branch. The migration happens phase by phase. Each phase's PR reverses only the decisions it changes and updates this file and `boardpost-flow.mdc` in the same PR. Until then, follow the decisions below as written.

## Decisions already made

Do not reintroduce or reverse these unless the task says to. Each one marked *Planned reversal* still holds until the named phase lands.

- No local passwords, sessions, Google/GitHub/Apple/Strava login, roles, or per-user submission quotas.
  *Planned reversal: Phase 2 (P2-API-1 to P2-API-3) adds magic-link login, D1 sessions, and roles. Passwords and OAuth stay out of v1, and the plan adds no per-user quotas.*
- ~~No database; the event store is JSON in git.~~ *Reversed in Phase 1:* D1 is the event store. The year files were imported by migration `0002` and are frozen (`test/import-year-files.test.js`). The published events are exported to R2 nightly (P1-API-5).
- The review queue is GitHub issues labeled `submission`, not an in-app admin screen.
  *Planned reversal: Phase 1 (P1-API-6, P1-ORC-1) ends the issue queue, and bots moderate through the service-token moderation API. Phase 2 (P2-API-3, P2-FE-2) adds the in-app admin queue.*
- ~~An event is public only after its object is merged into a year file.~~ *Reversed in Phase 1:* an event is public when its D1 row is `published`.
- The visitor never sees GitHub. The form stays on the board, and the 201 body is `{ "ok": true }` (plus `nearMatch: true` on a near match) with no issue URL or id.
  *Not reversed.*
- Page assets use relative URLs (`styles.css`, `app.js`). Root-absolute URLs are fine now that the site is served only from the Worker origin (Pages and its `/boardpost/` subpath are retired). The fonts use them: `/fonts/fonts.css` and its files are absolute because `public/404.html` is served at any path.
- Validation and duplicate detection live in `public/lib` and are imported by the browser, the Worker, and the tests. Do not copy that logic into a second implementation.
  *Not reversed.*
- ~~Hosting on GitHub Pages with a separate `*.workers.dev` Worker.~~ *Reversed in Phase 0:* the site is the Worker's static assets on `boardpost.app` (production) and `staging.boardpost.app`, with CI deploys. GitHub Pages is retired.

## Browse flow

1. `public/index.html` loads `public/app.js` as a module.
2. `app.js` calls `GET api/events?board=events&from=&to=` for the From/To range (`public/board-data.js` builds the query). With no dates it sends the visitor's local today as `from`, because the API defaults to UTC today.
3. `worker/router.js` sends `/api/events` to `worker/events.js`, which reads `published` rows from D1, sorted by date, name, id, capped at 1000 (`truncated`), cached 60 s.
   `GET /api/events/:id` returns one published event in the same shape (`{ event }`, 404 otherwise), for `?event=` deep links outside the fetched range. Any uncaught Worker error is a JSON 500 `internal` on `/api`, or a small 500 page elsewhere (`worker/errors.js`), never Cloudflare's 1101 page.
4. `filterEvents` in `public/lib/filter-events.js` runs in the browser on that response for Search and Category (exact match, except `All`). Changing them never fetches.
5. Loading, empty, error, and refresh states follow `docs/design/phase-1/board-states.md`. There is no fallback to the year files.
6. A Register link renders only when `registrationUrl` is set.

For local development, run `npx wrangler d1 migrations apply DB --local`, then `npm run worker:dev` (site and `/api` on one origin, port 8787). The top level of `wrangler.jsonc` is that local config; it is never deployed. `npm start` (`server.js`) is static only: it has no `/api`, so the board shows its error state and the form fails there.

## Submit flow

1. **Add an event** opens `<dialog id="event-dialog">`. Fields: name, event date, register-by date, cost, category, and optional location, description, registration URL, and more info URL.
2. `public/app.js` posts JSON to the relative `api/submissions` (`SUBMISSION_URL` in `public/submission-endpoint.js`), on the same origin.
3. `worker/router.js` sends it to `handleRequest` in `worker/index.js`, which calls `handleSubmission` in `worker/submissions.js` (contract: `docs/api/openapi.yaml`). Errors are `{ error: { code, message } }`.
   - Allows only origins in `ALLOWED_ORIGINS` (`wrangler.jsonc`). Anything else is 403. Preflight from an allowed origin is 204.
   - Rejects a body over 8000 bytes (413) and non-JSON (400).
   - `submissionIssues` (`public/lib/validate-submission.js`) checks required fields, real `YYYY-MM-DD` dates, a known sport and category, the `events` board, the length limits, and http(s) URLs (400 `invalid_submission`).
   - `submissionDateIssues` (same file) then refuses an event date before today, counted as the earliest date anywhere (UTC-12, `earliestToday`), and a register-by date after the event date. New submissions only: publish re-runs `submissionIssues` but never these, so a pending event whose date has passed stays publishable.
   - Rejects an exact duplicate of a `pending` or `published` row on the same board and date (409 `duplicate`), using the keys from `public/lib/duplicates.js`. D1's partial unique indexes catch a race. A near match never blocks; the 201 carries `nearMatch: true` and the issue lists the ids.
   - Inserts the `pending` row (`id` `evt-` plus 8 hex, `source: "submission"`). This is the commit point: after it the visitor always gets 201. No D1 binding, or a failed D1 read or write before that point, is 503 `unavailable`.
   - Then opens the issue titled `Event: <name> (<eventDate>)` with label `submission`, and records `github_issue_number`. If GitHub returns 422 on the label, it retries once without labels. If GitHub isn't configured (staging) the issue is skipped. If GitHub fails, the number stays NULL and the nightly cron (`17 3 * * *`, `retryGithubIssues`) retries it.
4. On 201 the form says the event was submitted for review. It appears on the board once its D1 row is `published`, which waits for the moderation API (P1-API-6).

`GITHUB_TOKEN` is a Worker secret on production only (fine-grained PAT for `brennankreiman/boardpost`, Issues read and write). It is not in the repo. `.dev.vars` is local only; `.dev.vars.example` is the committed template.

## Review and publish

The year files are frozen, so an approved event is no longer published by editing them. Publishing moves to the moderation API (P1-API-6: `GET /api/moderation/pending`, `POST /api/moderation/:id/{publish,reject}`), which is not built yet. Changes to D1 go through committed migrations applied by CI, never hand-run remote SQL.

`npm test` covers categories, validation, the frozen year files and their `0002` import, duplicates, filtering, the board's data decisions, the router, `GET /api/events` against a D1 fake, and `POST /api/submissions` against the D1 fake with a fake GitHub client.

## Event object

```json
{
  "id": "evt-009",
  "name": "Autumn Crit Series Finale",
  "eventDate": "2026-10-12",
  "registrationDeadline": "2026-10-05",
  "cost": "$35",
  "registrationUrl": "https://www.usacycling.org/",
  "category": "Road",
  "location": "Portland, OR",
  "source": "seed"
}
```

Required: `id`, `name`, `eventDate`, `registrationDeadline`, `cost`, `category`. Optional: `location`, `registrationUrl`, `moreInfoUrl`, `description`. `source` is `seed` for the sample data and `submission` for the form. Dates are `YYYY-MM-DD`. `GET /api/events` adds `sport` (launch value `cycling`).

## Duplicates

`public/lib/duplicates.js`:

- Name match: NFKC, trim, collapse whitespace, lowercase, plus the same `eventDate`.
- URL match: lowercase host, drop the trailing slash, fragment, `utm_*`, `gclid`, and `fbclid`, treat `http` and `https` as the same, plus the same `eventDate`.
- The same name or URL on a different day is allowed.
- Two events with no registration URL are not a URL match.

The Worker compares a submission with `pending` and `published` rows in D1, so a second submission of the same event is a 409, and D1's partial unique indexes catch two arriving at once. Near matches (`nearNameKey`, `findNearDuplicates`) are a reviewer hint only (`docs/api/phase-1-contract.md` section 3).

## Categories

Source of truth: `public/lib/categories.js`. Keep `CATEGORIES` alphabetical with `localeCompare`. The filter and the form both call `listCategories()`. Leave `All` as the first filter option. See `.cursor/rules/event-categories.mdc`.

Current list: Alleycat, Charity, Cycle Messenger, Cyclocross, Gravel, MTB, Other, Road, Track.

## File map

| Path | Role |
| --- | --- |
| `public/index.html`, `public/app.js`, `public/styles.css`, `public/detail.css` | The board, the detail view, and the form |
| `public/board-data.js` | Board query, response handling, and state copy (pure, unit-tested) |
| `public/detail-controller.js` | Detail view and history decisions (pure, unit-tested) |
| `public/event-display.js` | Registration state, month groups, share URL, tab title (pure, unit-tested) |
| `public/calendar.js` | All-day `.ics` for "Add to calendar" (pure, unit-tested) |
| `public/submission-endpoint.js` | Form URL and error-body reader |
| `public/form-errors.js` | Submit-form field errors for the shared date rules (pure, unit-tested) |
| `public/fonts/` | Self-hosted DM Sans and Syne, with OFL text |
| `public/404.html` | Not-found page, served at any path |
| `public/lib/categories.js` | Sports and categories |
| `public/lib/filter-events.js` | Browser filter and sort |
| `public/lib/select-years.js` | Year-file selection (no longer used by the board) |
| `public/lib/duplicates.js` | Name and URL duplicate keys |
| `public/lib/validate-event.js` | Checks for stored event objects |
| `public/lib/validate-submission.js` | Checks for a form payload, before an id exists |
| `public/lib/base64-utf8.js` | UTF-8-safe base64. Never use bare `atob` on text |
| `public/data/events/` | Frozen year files (imported into D1) |
| `worker/index.js`, `worker/router.js` | Worker entry (fetch and the nightly `scheduled` handler), router |
| `worker/events.js`, `worker/submissions.js` | `GET /api/events`; `POST /api/submissions` and the issue retry |
| `migrations/` | D1 schema (`0001`) and the year-file import (`0002`) |
| `scripts/import-year-files.js` | Generates `0002` from the year files |
| `scripts/restore-from-r2.js` | Restores published events from an R2 backup into D1. Dry run by default; `--write` applies. Agents run it local only, never with `--remote`; the remote restore is the product owner's (`docs/api/moderation-runbook.md` section 5) |
| `wrangler.jsonc` | Worker envs (dev, staging, production), D1 bindings, allowed origins |
| `docs/api/` | Phase 1 contract and OpenAPI |
| `server.js` | Static-only local server |
| `test/*.test.js` | `node:test` suites |
| `.github/workflows/` | `test.yml` (pull requests), `deploy.yml` (migrations, then deploy) |

## Commands

```bash
npm install
npx wrangler d1 migrations apply DB --local
npm run worker:dev                # http://localhost:8787, site and /api
npm test
npm start                         # http://localhost:3000, static only (no /api)
```

Node 22.12 or later. Wrangler 4. The Worker uses `nodejs_compat` because it imports the shared modules. Deploys run only in CI.

Agents never run `scripts/restore-from-r2.js` with `--remote`. Only the product owner restores staging or production, following `docs/api/moderation-runbook.md` section 5. Agents use it against the local dev D1 and bucket only.

## What is live

- Repo: `brennankreiman/boardpost`, public, default branch `main`.
- Production: `https://boardpost.app`, Worker `boardpost-production` (`env.production`), deployed by manual promote of a default-branch commit.
- Staging: `https://staging.boardpost.app`, Worker `boardpost-staging` (`env.staging`), deployed on every push to the default branch. It has no `GITHUB_TOKEN` and empty `GITHUB_OWNER`/`GITHUB_REPO`, so submissions land in staging D1 only and never open issues.
- Each env has its own D1 database. CI applies `migrations/` before each deploy.
- Each env allows only its own origin. Neither has a `workers.dev` URL.
- GitHub Pages and the legacy `boardpost-submissions` Worker are retired.
- The top level of `wrangler.jsonc` is the local dev config (`boardpost-dev`, local D1, localhost origins). CI deploys only `--env staging` and `--env production`; `test/worker-config.test.js` pins what each of them deploys, and `test/deploy-config.test.js` checks the workflow never deploys the top level.

## When changing this

- Keep the form posting to the Worker. Do not send visitors to GitHub to file an issue.
- Do not edit the year files or `index.json`; they are frozen. Event data changes go through D1.
- Share and search tags: `public/index.html` carries the site-wide title, description, Open Graph and Twitter tags (PO-approved text). For `/?event=<id>`, `worker/meta.js` rewrites the tags marked `data-meta` with that event's name, date and place and adds schema.org JSON-LD; keep those tags one per line, each with its `data-meta` key (`test/share-meta.test.js`). `/robots.txt` and `/sitemap.xml` are generated by the Worker (`run_worker_first`); only `boardpost.app` is crawlable. Phase 3's `/e/:slug` pages should reuse `eventMeta`, `eventJsonLd` and `jsonLdScript`.
- The site sends a Content-Security-Policy (`public/_headers` for static files, `worker/security-headers.js` for Worker responses; `test/security-headers.test.js` keeps them equal). No inline `<script>`, no `on*=` handlers, no `style="..."` in HTML or generated markup, and no third-party origins unless the CSP is updated in the same PR. Setting `element.style` from JS is fine.
- Everything in `public/img/` is cached for a year as immutable, so each file there is versioned (`<name>.vN.<ext>`) and never edited: ship a change as the next version, point the references at it, and pin its hash in `test/security-headers.test.js`. Fonts keep the revalidating cache until they move to versioned names.
- `GET /api/events` is edge-cached for 60 s (`worker/edge-cache.js`), so a publish or unpublish can take up to a minute to show.
- Add a regression test next to the suite that already covers the behavior.
- Run `npm test` before handing work back.
- The site and the Worker deploy together, from CI only. A schema change is a new migration in `migrations/`.

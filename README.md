# boardpost

A public events board: upcoming events with the date, register-by date, cost, category, and registration link in one place. Cycling is the launch sport, and the platform is built to add others.

> **Status:** Phase 1 in progress. One Cloudflare Worker serves the site and `/api` at [https://boardpost.app](https://boardpost.app), with staging at [https://staging.boardpost.app](https://staging.boardpost.app). Events are moving from JSON files in git to a D1 database (see [`docs/adr/0001-platform.md`](docs/adr/0001-platform.md) and [`docs/api/phase-1-contract.md`](docs/api/phase-1-contract.md)). GitHub Pages is retired.

## What's on the board

- Upcoming events only, soonest first. Past events stay hidden until a From or To date includes them.
- Filters for search, category (A→Z), and a date range. Clear filters returns to the upcoming view.
- The board reads `GET /api/events` for the From/To range. Search and Category filter that response in the browser. Loading, empty, and error states are specified in [`docs/design/phase-1/board-states.md`](docs/design/phase-1/board-states.md).
- A Register link appears when the event has a registration URL. A More info link appears when the event has its own page. Either link can be present without the other.
- Click an event for the full listing. A wide window opens it in a dialog over the board. A narrow window expands that row.
- Categories (cycling): Alleycat, Charity, Cycle Messenger, Cyclocross, Gravel, MTB, Other, Road, Track.

## Open an event

Click an event to read the listing: name, category, location, event date, register-by date, cost, and description. More info opens the event's own page when that link is set. Register opens signup when a registration link is set.

On a wide screen the listing opens in a dialog over the board. Escape or the close button dismisses it. On a narrow screen the same listing expands inside that row. Opening another event collapses the one that was open.

While a listing is open, the page address includes `?event=` and that event's id. A shared or reloaded link opens the listing again when the board has loaded that event. Otherwise the board says the event isn't on the board.

## Monthly looks

[theme-preview.html](public/theme-preview.html) is a gallery of monthly looks. It is not the live board yet. Each month is a small board with the name, a filter row, an event row, and a button, shown at desktop width and phone width.

The sixteen months are 2026-12 frost, 2027-01 ink, 2027-02 clay, 2027-03 win95, 2027-04 grid, 2027-05 bubble, 2027-06 bleach, 2027-07 night, 2027-08 fair, 2027-09 terminal, 2027-10 newsprint, 2027-11 wool, 2027-12 ice, 2028-01 blueprint, 2028-02 riso, and 2028-03 earlyweb.

## Add an event

**Submit an event** asks for the name, event date, register-by date, cost, category, and optional location, description, registration URL, and more info URL. The visitor stays on the board. The form posts to the same origin at `api/submissions`.

The Worker validates the fields with `public/lib` and rejects an exact duplicate of a pending or published event (same name and date, or same registration URL and date). An accepted submission is written to D1 as a `pending` row, and the Worker then opens a GitHub issue labeled `submission` for review. If the issue can't be opened, the submission still succeeds and a nightly job retries the issue. The event shows on the board once its row is `published`. Publishing waits for the moderation API (P1-API-6), which isn't built yet.

`GITHUB_TOKEN` is a Worker secret on production, not a file in this repository. Staging has none: submissions there land in staging D1 only and never open issues.

## Year files

`public/data/events/YYYY.json` and `index.json` were the event store until Phase 1. They were imported into D1 by migration `0002`, and they are now **frozen**: `npm test` fails if they change. New events go to D1, not into these files.

## Run locally

Requires Node 22.12 or later.

```bash
npm install
npx wrangler d1 migrations apply DB --local --env dev   # local D1 with the schema and imported events
npm run worker:dev -- --env dev                          # site and /api on http://localhost:8787
npm test
```

`npm start` serves `public/` as static files only. It has no `/api`, so the board shows its error state there.

Local submissions land in the local D1. One that should also open a real GitHub issue needs a `GITHUB_TOKEN` in `.dev.vars`. Copy [`.dev.vars.example`](.dev.vars.example), and never commit the filled-in file.

## Deploys

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) applies D1 migrations and then deploys. Staging deploys on every push to `cursor/cycling-events-board-mvp`. Production deploys only when a commit from that branch is promoted by hand. [`.github/workflows/test.yml`](.github/workflows/test.yml) runs `npm test` on pull requests.

## Stack

- Static HTML, CSS, and JS in `public/`, with no bundler. Fonts (DM Sans, Syne; OFL) are self-hosted in `public/fonts/`.
- Cloudflare Worker (`worker/`) with static assets, `GET /api/events`, `POST /api/submissions`, and a nightly cron
- D1 for events (`migrations/`)
- Shared validation, categories, and duplicate rules in `public/lib/`, used by the browser, the Worker, and the tests
- Tests: `node:test` (`npm test`)

## Project notes

- Keep categories alphabetical. The source of truth is [`public/lib/categories.js`](public/lib/categories.js). See [`.cursor/rules/event-categories.mdc`](.cursor/rules/event-categories.mdc).
- There are no accounts yet. Visitors use the form. Accounts and an admin queue are Phase 2.

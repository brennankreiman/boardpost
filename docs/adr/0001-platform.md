# ADR 0001: Move boardpost to a Cloudflare Worker + D1 platform

- **Status:** Accepted. The product owner locked these decisions on 2026-12-04. This ADR records them. It does not reopen them.
- **Date:** 2026-12-04
- **Source:** boardpost Platform Plan (2026-12-04), "Locked decisions". P0-ORC-1 adds the plan to the repo as `docs/prd/boardpost-platform-plan.md`.
- **Task:** P0-API-3

## Context

boardpost is a cycling events board. Today it runs on free hosting only:

- Static files in `public/` are published to GitHub Pages.
- Events are JSON in git (`public/data/events/YYYY.json`).
- A Cloudflare Worker, `boardpost-submissions` (`worker/index.js`), validates form submissions and opens a GitHub issue labeled `submission`. A person, or the `boardpost-agents` bots, reviews the issue and merges the JSON into the year file.
- Validation and duplicate detection live once in `public/lib`. The browser, the Worker, the tests, and the bots all import them.

`AGENTS.md` lists "Decisions already made" that fit that design: no database, no accounts or sessions, no in-app admin, a GitHub-issue review queue, and GitHub Pages hosting.

The product goal has changed. boardpost is to become an event platform. Verified organizers get hosted event pages, riders register and pay on boardpost, and admins moderate in-app. The current design cannot support that:

- **No transactions.** Ticket capacity checks, held seats, and idempotent payment webhooks need atomic writes. Git commits cannot provide them.
- **No identity.** Organizers, admins, and riders need accounts and server-side roles.
- **Slow, manual publishing.** An event goes live only after a person merges a PR. Two pending submissions of the same event both become issues, because the duplicate check reads only published files.
- **Two origins.** The site (GitHub Pages) and the API (`*.workers.dev`) run on different hosts, which needs CORS and an `ALLOWED_ORIGINS` list. Server-rendered pages are not possible on Pages.

## Decision

boardpost moves, in stages (Phases 0 to 5 of the plan), to the following platform.

| Area | Decision |
| --- | --- |
| Platform | Cloudflare only. One Worker serves the static assets in `public/` and `/api/*` from a single origin. D1 (SQLite) is the system of record. R2 holds uploads and backups. Cron Triggers run scheduled jobs, the Rate Limiting binding throttles abuse-prone endpoints, and Turnstile protects login and submission. |
| Payments | Stripe Connect **Standard** accounts with **hosted onboarding** (Account Links), all controlled by the boardpost platform. **Direct charges** on the connected account: the organizer is merchant of record and owns refunds and disputes. boardpost earns an `application_fee_amount`. |
| Stripe environments | **Stripe Sandboxes**, one for dev and one for staging. Test mode is deprecated and is not used. Live keys exist only in production. |
| Organizer verification | Manual admin approval **and** Stripe KYC complete (`charges_enabled`). `public/lib/organizer-status.js` (P4-API-4) is the only implementation of this rule. |
| Auth | Passwordless email magic link. Server sessions are stored in D1 with hashed tokens. No OAuth in v1. |
| Front end | Plain HTML, CSS, and vanilla JS modules with no bundler. Asset URLs stay relative. The Worker renders public event pages (`/e/:slug`) server-side. |

### Rules that carry forward unchanged

- Validation and duplicate logic live once in `public/lib`. The browser, the Worker, the tests, and the bots import them.
- Asset URLs stay relative.
- No bundler.
- `npm test` stays green on every PR.
- Visitors never see GitHub. The submission form stays on the board.

### Engineering rules this ADR adopts (plan §1.2)

- The API contract (`docs/api/openapi.yaml` plus a SQL migration in `migrations/`) is published and reviewed before any endpoint is built against it.
- Money is integer cents plus an ISO 4217 currency code. No floats, and no formatted strings in the database except the legacy free-text `cost_text`.
- Webhook handling is idempotent. Each processed Stripe event ID is recorded (`stripe_events`, P4-API-1).
- Secrets are per-environment Worker secrets that the product owner sets. They never go in the repo. Agents never deploy. CI deploys staging on merge, and production deploys only through a manual promote.

### Stripe scope of this ADR

This ADR records only the Stripe decisions the plan locks. Everything below is **open, escalated to the product owner** through the Orchestrator. Nothing is built against these until the answers are logged in `docs/prd/stripe-questions.md`.

| Open question | Escalation task |
| --- | --- |
| Account-creation parameters (`type: 'standard'` vs controller properties) | P4-ORC-1 |
| Connect webhook event list (onboarding, deauthorization) | P4-ORC-1 |
| Sandbox and Stripe CLI setup for dev and staging | P4-ORC-1, P0-ORC-2 |
| Checkout (hosted) vs Payment Element | P5-ORC-1 |
| Application fee amount and model | P5-ORC-1 |
| Whether the application fee is refunded on refunds | P5-ORC-1 |
| Payment webhook event list (paid, expired, refunded, disputed) | P5-ORC-1 |
| Dispute handling and organizer notification | P5-ORC-1 |
| Live cutover: live keys and the live webhook endpoint | P5-ORC-3 |

### Non-goals for v1

- A native app.
- OAuth login.
- boardpost as merchant of record.
- Discount codes, waitlists, team registration, and series passes.
- Stripe Tax.
- Making the monthly themes live on the board before Phase T.

## Phased reversal of the "Decisions already made"

Each old decision is reversed only in the phase that changes it. That phase's PR also updates `AGENTS.md` and `.cursor/rules/boardpost-flow.mdc`. Until then, the old decision still holds. As of this ADR (Phase 0), **none of the reversals has happened yet.** Every row below is planned.

| Current decision (`AGENTS.md`) | Changes in | Task(s) | After the change |
| --- | --- | --- | --- |
| Static site hosted on GitHub Pages; Worker on `*.workers.dev`; Pages deploys `public/` | Phase 0 | P0-API-1, P0-API-2 | The Worker serves `public/` through its static-assets binding on the custom domain. GitHub Pages redirects during cutover, and `pages.yml` retires after it. CI deploys staging and production. |
| No SQLite, Postgres, or other database. The event store is JSON in git. | Phase 1 | P1-API-1 to P1-API-5 | D1 is the event store. Year files become an export (nightly R2 backup) and are no longer the source. |
| An event is public only after it is merged into `public/data/events/YYYY.json`. | Phase 1 | P1-API-3, P1-API-4 | An event is public when its D1 row is `status = 'published'`. |
| The review queue is GitHub issues labeled `submission`, not an in-app admin screen. | Phase 1 (issues end), Phase 2 (in-app admin) | P1-API-6, P1-ORC-1, P2-API-3, P2-FE-2 | Phase 1: submissions are `pending` rows, the Worker stops opening issues, and the bots moderate through the service-token moderation API. Phase 2: admins moderate in an in-app queue, with every mutation written to `audit_log`. |
| No local passwords, sessions, Google/GitHub/Apple/Strava login, roles, or per-user submission quotas. | Phase 2 | P2-API-1 to P2-API-3 | Magic-link login, D1 sessions, and server-side roles. Still no passwords and no OAuth in v1. Rate limits are per endpoint (login, submission, checkout). The plan adds no per-user quotas. |
| The visitor never sees GitHub. The Worker response is `{ "ok": true }` with no issue URL. | Not reversed | — | The "never sees GitHub" rule holds. The Phase 1 contract (P1-API-1) defines the submission response shape. |
| Asset URLs stay relative. | Not reversed | — | Still holds on the Worker origin and the custom domain. |
| Validation and duplicate detection live in `public/lib`. | Not reversed | — | Still holds, and extends to new shared rules (`organizer-status.js`, `validate-registration.js`, `theme-for-date.js`). |

## Consequences

### Positive

- One origin for the site and the API. Once P0-API-1's router ships, the forms post to the relative `api/submissions` instead of the hard-coded production `workers.dev` URL (QA-P0-03; the front end changes `SUBMISSION_URL`). Each env's `ALLOWED_ORIGINS` then lists only its own origin, because browsers send `Origin` on same-origin POSTs too. The GitHub Pages form keeps posting to the legacy `boardpost-submissions` Worker during cutover, and that Worker never gets the new origins.
- Atomic writes in D1 make capacity holds, idempotent webhooks, and the pending-duplicate check possible (P1-API-4 closes today's gap).
- Server-rendered `/e/:slug` pages carry real OG tags and structured data for sharing and search.
- One vendor and one deployable unit (`wrangler.jsonc`) for hosting, data, storage, cron, and rate limiting.
- The organizer is merchant of record, so boardpost does not hold rider funds or own refunds and disputes.

### Negative and costs

- Hosting is no longer free-tier GitHub Pages only. Cloudflare usage (Workers requests, D1, R2) may cost money as traffic grows.
- Cloudflare lock-in. D1, R2, Cron Triggers, the Rate Limiting binding, and Turnstile have no drop-in equivalents elsewhere. Keeping business rules in plain `public/lib` modules and SQL migrations limits the cost of a later move.
- D1 is SQLite. It has no row-level locking or `SELECT ... FOR UPDATE`. Capacity checks must be single statements or batched transactions (P5-API-2) and are proven with concurrency tests (P5-QA-1).
- New operational duties: per-environment secrets, D1 migrations, backups (P1-API-5), and session security (CSRF, cookie flags, token hashing).
- Moderation leaves git, so the event history is no longer in git log. `audit_log` (Phase 2) and the moderation-API call log (Phase 1) replace it.
- The `boardpost-agents` bots depend on the issue queue and the year files. They must be handed off on purpose (P1-ORC-1, P2-ORC-1).
- Tests need fakes for D1, Stripe, and email (`test/fakes/*`) instead of the single fake GitHub client used today.

### Open items this ADR does not settle

- The Worker name and the custom domain for staging and production (P0-ORC-2, P0-API-2).
- Every Stripe question listed under "Stripe scope of this ADR" (open, escalated to the product owner).

## Alternatives rejected

### Platform

- **Keep GitHub Pages + Worker + JSON in git.** This is free and simple, but it has no transactions, no accounts, and no server rendering, and publishing stays manual. It cannot support paid registration.
- **Cloudflare Pages (with Pages Functions) instead of Worker static assets.** This would give two deployment models next to the existing Worker. A single Worker with a static-assets binding keeps one config, one deploy, and one origin.
- **A separate host for the site or API (Vercel, Netlify, Fly) with managed Postgres.** This adds a second vendor, a second origin, and more cost and secrets, and it gains nothing the plan needs over D1.
- **Workers KV or Durable Objects as the primary store.** KV is eventually consistent and has no transactions, which rules out capacity holds. Durable Objects would mean writing relational queries and indexes by hand. D1 gives SQL, migrations, and transactions.

### Payments

- **boardpost as merchant of record.** boardpost would then own refunds, disputes, and payment liability. The plan lists this as a v1 non-goal. The ADR does not describe how Stripe charge types assign merchant of record; that is a question for the product owner (P5-ORC-1).
- **Express or Custom connected accounts.** The product owner chose Standard accounts with hosted onboarding. Any further account parameters go through P4-ORC-1.
- **Stripe test mode.** It is deprecated. Sandboxes give separate dev and staging environments.

### Verification

- **Manual approval only.** An approved organizer who cannot accept charges would show as verified.
- **Stripe KYC only.** Stripe confirms identity, not that the organizer runs legitimate cycling events.

### Auth

- **Passwords.** These mean storing credentials and building reset flows, the burden `AGENTS.md` avoided. Magic links avoid both.
- **OAuth (Google, GitHub, Apple, Strava).** This is a v1 non-goal. It adds a provider setup for each provider and more secrets.
- **Stateless signed tokens (JWT) instead of server sessions.** These cannot be revoked server-side. Hashed sessions in D1 can expire, be revoked, and be audited.

### Front end

- **A framework and bundler (React, Vite, and so on).** This breaks the no-bundler rule and the simple `public/lib` sharing between the browser, the Worker, and the tests.
- **Client-rendered event pages.** These are weaker for OG previews and search. The Worker renders `/e/:slug` instead.

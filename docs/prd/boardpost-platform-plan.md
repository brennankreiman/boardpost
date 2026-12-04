# boardpost Platform Plan: Agent Team Handoff

> Hand this to the agent developer studio. The team has four agents: **Orchestrator (PM)**, **API Engineer**, **Front-end & Design**, and **QA**. Issued by the boardpost product owner on 2026-12-04, revised the same day to add project history, the boardpost-agents handoff, and the Themes & Growth team. The Orchestrator may copy it into the repo at `docs/prd/boardpost-platform-plan.md` as part of P0-ORC-1.

---

## 0. Context

boardpost is a cycling events board. Today it runs only on free hosting:

- Static files on GitHub Pages.
- Events stored as JSON in git (`public/data/events/YYYY.json`, `public/data/local/YYYY.json`).
- A Cloudflare Worker (`worker/index.js`) that turns form submissions into GitHub issues, which a person reviews and merges by hand.

`AGENTS.md` documents that design and currently forbids accounts, a database, and in-app admin. This plan reverses those decisions on purpose and in stages.

**Outcome:** a full event platform focused on cycling.

- Verified organizers get a hosted event page.
- Riders register and pay on boardpost.
- Admins moderate in-app.

### Project history (how we got here)

- **Started in Cursor.** boardpost was first built with Cursor agents, which is why the branches are named `cursor/*` and the rules live in `.cursor/rules/`. The default branch is still `cursor/cycling-events-board-mvp`. Keep the existing names; do not rename branches or move the rules.
- **GitHub-issue submissions.** We then added the submission form. The Cloudflare Worker `boardpost-submissions` validates the form and opens a GitHub issue labeled `submission`. Approved JSON is merged into the year files.
- **Separate review-agent repo: `boardpost-agents`.** This lives at `/Users/bebop/Projects/boardpost-agents`, a separate folder and a separate private repo. It is not part of the public site. It holds two Agent SDK bots that run on Cursor hosting:
  - `boardpost-review` triages `submission` issues, auto-closes spam, and labels the rest `agent-reviewed`.
  - After a human adds `approved`, `boardpost-write` opens a PR on boardpost that adds the event to `public/data/events/YYYY.json`.

  The bots load validation from boardpost's `public/lib` at runtime. They depend on the issue queue and the year files, so Phases 1 and 2 must hand them off on purpose (tasks P1-ORC-1 and P2-ORC-1).
- **Monthly themes.** We designed sixteen monthly looks, from 2026-12 frost through 2028-03 earlyweb. They live in `public/themes/*.css`, with screenshots in `public/themes/review/` and a gallery at `public/theme-preview.html`. The gallery is not the live board yet. A separate Themes & Growth mini team (section 1.6, Phase T) takes this further once the basic structure is up.
- **Branch state on 2026-12-04.** The local checkout is clean. Finished work is spread across branches, though, and is not yet on the default branch (`origin/cursor/cycling-events-board-mvp` at `c4673c5`, PR #5):

| Branch | Holds | On default? |
| --- | --- | --- |
| `origin/cursor/filter-ui-submit-defaults` | Event detail dialog (#8) and monthly themes gallery (#6) | No |
| `origin/cursor/monthly-themes` | Theme gallery work, merged with event detail | Merged into the branch above |
| `origin/cursor/local-events` | Local board (city/region events) and Worker `collection` support | No, no PR yet |
| `origin/cursor/scheduled-event-review-agents-2b44` | Early review-agent work | Superseded by `boardpost-agents`; confirm before deleting |

### Locked decisions

| Area | Decision |
| --- | --- |
| Platform | Cloudflare all-in: one Worker serving static assets and `/api/*`, D1 (SQLite), R2, Cron Triggers, Rate Limiting binding, Turnstile |
| Payments | Stripe Connect **Standard** accounts, **hosted onboarding** (Account Links), all controlled by the boardpost platform. **Direct charges** on the connected account: the organizer is merchant of record and owns refunds and disputes. boardpost earns an `application_fee_amount`. |
| Stripe environments | **Stripe Sandboxes**: one for dev, one for staging. Test mode is deprecated and must not be used. Live keys go in production only. |
| Verification | Manual admin approval **plus** Stripe KYC complete (`charges_enabled`) |
| Auth | Passwordless email magic link with server sessions in D1. No OAuth in v1. |
| Front end | Plain HTML/CSS and vanilla JS modules, no bundler. The Worker renders public event pages server-side. |

### Stripe escalation

The product owner is a former Stripe employee and the final authority on every Stripe decision. Any agent with a Stripe question stops and escalates through the Orchestrator **before** building. Escalation covers:

- account and controller parameters
- the webhook event list
- Checkout vs Payment Element
- whether the application fee is refunded on refunds
- dispute handling
- Sandbox setup
- live cutover

Questions and answers are logged in `docs/prd/stripe-questions.md`. Never resolve these from memory or third-party blog posts.

### Non-goals for v1

- native app
- OAuth login
- boardpost as merchant of record
- discount codes, waitlists, team registration, series passes
- Stripe Tax
- Making the monthly themes live on the board before Phase T

---

## 1. Team roles

### 1.1 Orchestrator / Project Manager

- **Mission:** deliver the phases in order, keep the agents unblocked, and make sure nothing merges without contract, tests, and sign-off.
- **Owns:**
  - `docs/prd/**`: this plan, `stripe-questions.md`, `environments.md`, `decisions.md`
  - the task board (GitHub issues labeled `phase-N` plus a role label)
  - phase kickoff and close
- **Responsibilities:**
  - Open one GitHub issue per task ID below, with dependencies linked.
  - Run phase kickoff: the API publishes the contract, then Front-end and QA review it within the kickoff.
  - Route Stripe questions to the product owner and record the answers.
  - Gate each phase close on QA's report plus product-owner approval.
  - Keep `AGENTS.md` and `.cursor/rules/boardpost-flow.mdc` current. Any PR that reverses a "Decisions already made" line must update them.
- **Does not** write feature code.

### 1.2 API Engineer

- **Mission:** the data model, the Worker, integrations, and shared validation.
- **Owns:** `wrangler.jsonc`, `migrations/**`, `scripts/**`, `worker/**`, `public/lib/**` (shared validators, co-owned with Front-end for browser use), `docs/api/openapi.yaml`, `docs/adr/**`.
- **Rules:**
  - Publish or update `openapi.yaml` and the SQL migration **before** implementing endpoints.
  - Validation and duplicate logic live once in `public/lib` and are imported by the browser, the Worker, and the tests.
  - Money is integer cents plus an ISO currency.
  - Webhook handling is idempotent.
  - Secrets are per-env Worker secrets and never go in the repo.

### 1.3 Front-end & Design

- **Mission:** every screen, flow, piece of copy, and email a person sees.
- **Owns:** `public/**` except `public/lib` validators, `docs/design/**`, email templates in `worker/email/templates/**`.
- **Rules:**
  - No bundler. Keep asset URLs relative.
  - Meet WCAG 2.1 AA, design mobile first, and reuse tokens from `docs/design/system.md`.
  - Build against the OpenAPI contract, using a local mock until the endpoint exists.
  - Publish wireframes and copy in `docs/design/phase-N/` before building.

### 1.4 QA

- **Mission:** prove each phase meets its acceptance criteria.
- **Owns:** `test/**`, test fakes (`test/fakes/{d1,stripe,email}.js`), `docs/qa/phase-N.md` acceptance scripts, the per-phase QA report.
- **Rules:**
  - Write tests from the acceptance criteria at kickoff, in parallel with the build.
  - Use `node:test` and extend the fake-client pattern in `test/submit-event.test.js`.
  - Run end-to-end tests only against Stripe **Sandboxes**.
  - File bugs as GitHub issues labeled `qa` with repro steps.

### 1.5 Workflow per phase

1. **Kickoff (Orchestrator):** open the phase's issues.
2. **Contract (API):** publish the OpenAPI and SQL changes. Front-end and QA review them, and the Orchestrator approves.
3. **Build (in parallel):** API implements, Front-end builds the UI, QA writes tests and the acceptance script.
4. **Integrate:** each PR has `npm test` green and is reviewed by one other role.
5. **Verify (QA):** run `docs/qa/phase-N.md` on staging and publish the report.
6. **Close (Orchestrator):** obtain product-owner sign-off, merge to the default branch, and promote to production.

**Branching:**
- One branch per task: `phase-N/<task-id>-<slug>`.
- PRs target the default branch `cursor/cycling-events-board-mvp`.
- Staging auto-deploys on merge. Production deploys by manual promote.

### 1.6 Themes & Growth mini team (starts after Phase 2 closes)

A second, smaller team. It keeps the site fun, with a new look every month, and owns growth. It starts only once the basic structure is up: Phases 0–2 have closed, so the site runs on the Worker, events are in D1, and accounts exist. The core Orchestrator coordinates it.

- **Theme Designer:** designs each month's look and owns `public/themes/**`, `public/theme-preview.html`, and `docs/design/themes/**`.
  - Starts from the sixteen existing themes.
  - Ships each theme at least one month ahead, with desktop and phone screenshots in `public/themes/review/`.
  - Every theme meets WCAG 2.1 AA contrast and must not hide or restyle any payment or registration control into something unclear.
- **Theme Engineer:** builds the theme runtime and keeps themes from breaking the app. Owns the theme lib, its tests, and the token contract themes may override.
- **Growth agent:** owns discovery and sharing, and works with the core Front-end agent on any shared page. This covers:
  - SEO and structured data (`schema.org/SportsEvent`) on `/e/:slug`
  - theme-matched social/OG cards
  - organizer share kits
  - a monthly "new look + upcoming rides" email or post
  - lightweight, privacy-respecting analytics
  - growth experiments

**Boundaries:** themes change CSS custom properties and decoration only. They never change markup, copy, or behavior, and they never touch checkout styling beyond the documented tokens. The core QA agent signs off each theme with the core suite plus theme checks.

---

## 2. Phase plan and task board

Task IDs look like `P<phase>-<ROLE>-<n>`, where ROLE is ORC, API, FE, or QA. "Deps" lists the tasks that must be done first.

### Phase 0: Ground clearing

**Goal:** same product, new hosting foundation.

| ID | Task | Deps |
| --- | --- | --- |
| P0-ORC-1 | Create the board, labels, and `docs/prd/` skeleton. Reconcile branches with the product owner's approval (see the history table): open a PR from `cursor/filter-ui-submit-defaults` (event detail plus themes gallery) to the default branch, then a PR for `cursor/local-events`. `npm test` must be green on each. Do not delete any branch without confirmation. | — |
| P0-ORC-2 | With the product owner: register the custom domain on Cloudflare DNS and create the dev and staging Stripe Sandboxes. Record key-to-env mapping (no secrets) in `docs/prd/environments.md`. | — |
| P0-API-1 | Serve `public/` from the Worker static-assets binding so the site and `/api/*` share one origin. Keep GitHub Pages redirecting during cutover. | P0-ORC-1 |
| P0-API-2 | Add `staging` and `production` envs in `wrangler.jsonc`. CI: `npm test`, then deploy staging on merge, then manual promote to prod. Retire `pages.yml` after cutover. | P0-API-1 |
| P0-API-3 | ADR `docs/adr/0001-platform.md` covering the locked decisions. Update `AGENTS.md`. | — |
| P0-FE-1 | `docs/design/system.md`: tokens, type, spacing, and components drawn from `styles.css`, `detail.css`, `local.css`. | — |
| P0-QA-1 | Smoke script `docs/qa/phase-0.md`: board, local board, detail dialog, submission. Run it on staging. | P0-API-2 |

**Acceptance:** the custom domain serves the board from the Worker on staging and prod, submission behavior is unchanged, and CI is green.

### Phase 1: D1 becomes the event store

**Goal:** the board behaves the same. The store moves from git JSON to D1.

| ID | Task | Deps |
| --- | --- | --- |
| P1-API-1 | Contract: migration `0001_events.sql` and OpenAPI for `GET /api/events` and `POST /api/submissions`. Columns: `id, slug, board('events'\|'local'), name, event_date, registration_deadline, cost_text, category, location, region, city, registration_url, source, status('pending'\|'published'\|'rejected'\|'cancelled'), organizer_id, submitted_by, created_at, updated_at`. Indexes: `(board,status,event_date)` and the normalized dup keys from `duplicates.js`. | P0 |
| P1-API-2 | `scripts/import-year-files.js`: idempotent on `id`, validates with `validate-event.js`. | P1-API-1 |
| P1-API-3 | `GET /api/events?board=&from=&to=` returns today's object shape, edge-cached. | P1-API-1 |
| P1-API-4 | `POST /api/submissions` writes `pending` rows. `findDuplicates` checks published **and** pending rows, closing today's pending-duplicate gap. | P1-API-1 |
| P1-API-5 | Nightly Cron exports year JSON to R2 as a backup. | P1-API-2 |
| P1-API-6 | Interim moderation API for the bots until Phase 2: `GET /api/moderation/pending`, `POST /api/moderation/:id/{publish,reject}`, authenticated by a service token (Worker secret `MODERATION_TOKEN`), with every call logged. | P1-API-4 |
| P1-ORC-1 | **boardpost-agents handoff.** Once submissions go to D1, the issue queue and year-file PRs no longer publish anything. Agree a cutover date with the product owner. Then switch `boardpost-review` to triage through P1-API-6, pause `boardpost-write` (publishing becomes a P1-API-6 call), and stop the Worker opening issues. `boardpost-agents` is a separate repo outside this studio's permissions: the product owner makes the bot changes, or grants access for them. | P1-API-6 |
| P1-FE-1 | Switch `public/app.js` and `public/local.js` to `/api/events`. Keep `filterEvents` client-side. Verify loading, empty, and error states. | P1-API-3 |
| P1-QA-1 | `test/fakes/d1.js` (in-memory SQLite) shared by all Worker suites. | P1-API-1 |
| P1-QA-2 | Round-trip test: files → D1 → export are identical. Rework `test/events-files.test.js`. Add a pending-duplicate 409 regression. | P1-API-2, P1-API-4 |
| P1-QA-3 | `docs/qa/phase-1.md`: board counts and order match the pre-migration board for fixed dates on both boards. | P1-FE-1 |

**Acceptance:** the board matches the pre-migration board, submissions land in D1, the year files are export-only, and a duplicate of a pending event gets 409.

### Phase 2: Accounts and in-app moderation

**Goal:** replace GitHub-issue review with an admin queue behind login.

| ID | Task | Deps |
| --- | --- | --- |
| P2-API-1 | Contract and migration: `users`, `login_tokens` (hashed, single use, 15 min), `sessions` (hashed, 30 days), `user_roles`, `audit_log`. | P1 |
| P2-API-2 | Magic-link login and logout. Cookie `HttpOnly; Secure; SameSite=Lax`. CSRF token on mutations. Turnstile on login and submission. Rate-limit login, submission, and checkout. Email provider adapter (`EMAIL_API_KEY`). | P2-API-1 |
| P2-API-3 | Server-side role middleware. Admin endpoints: list pending, approve, edit, reject. Every mutation writes `audit_log`. | P2-API-2 |
| P2-FE-1 | Wireframes and copy: login, "check your email", account menu, admin queue. | P2-API-1 |
| P2-FE-2 | Build the login screens, the account menu, the admin queue (with duplicate hints), and the login email template. | P2-FE-1, P2-API-3 |
| P2-QA-1 | `test/fakes/email.js`. Tests: token expiry and reuse, session expiry, rider → 403 on admin, CSRF reject, rate limit, audit rows written. | P2-API-2 |
| P2-ORC-1 | Retire `boardpost-write`. Decide with the product owner whether `boardpost-review` stays as a pre-screen that flags items in the in-app queue, or retires as well. Update the `boardpost-agents` README to match. | P2-API-3 |
| P2-QA-2 | `docs/qa/phase-2.md`: admin logs in, approves a submission, the event appears with no git commit. | P2-FE-2 |

**Acceptance:** an admin approves a submission in-app, the event shows on the board, and the audit log records it.

### Phase 3: Organizer verification and event pages

**Goal:** approved organizers publish hosted event pages.

| ID | Task | Deps |
| --- | --- | --- |
| P3-API-1 | Contract and migration: `organizations` (`applied\|approved\|suspended`, website, sanctioning IDs, approved_by and approved_at), `organization_members` (`owner\|staff`), `event_assets`. | P2 |
| P3-API-2 | Application, admin review (approve, reject, suspend), and org-scoped event CRUD. Approved orgs publish without the queue. Admins can unpublish. | P3-API-1 |
| P3-API-3 | R2 signed uploads (images, GPX) with type and size limits. | P3-API-1 |
| P3-API-4 | Server-rendered `/e/:slug` with OG tags and a sanitized Markdown description. Unique slugs. The board links hosted events to `/e/:slug`. | P3-API-2 |
| P3-FE-1 | Wireframes: application form, organizer dashboard shell, event editor, `/e/:slug` (mobile first), admin organizer review. | P3-API-1 |
| P3-FE-2 | Build those screens. Event page templates are consumed by P3-API-4. | P3-FE-1, P3-API-2 |
| P3-QA-1 | Tests: cross-org edit denied, suspended org's events hidden, XSS sanitization, upload rejection, slug collision. | P3-API-2 |
| P3-QA-2 | `docs/qa/phase-3.md`: an approved organizer publishes a page, it renders on mobile and desktop, and it appears on the board. | P3-FE-2 |

**Acceptance:** an approved organizer's `/e/:slug` is live and listed on the board.

### Phase 4: Stripe Connect Standard onboarding

**Goal:** organizers become payment-ready through hosted onboarding.

| ID | Task | Deps |
| --- | --- | --- |
| P4-ORC-1 | **Stripe escalation:** the product owner confirms the account-creation parameters (`type: 'standard'` vs controller properties), the Connect webhook event list, and the Sandbox and Stripe CLI setup. | P3 |
| P4-API-1 | Contract and migration: `stripe_accounts` (org_id, stripe_account_id, charges_enabled, payouts_enabled, details_submitted, requirements_json, updated_at) and `stripe_events` (id PK, for idempotency). | P4-ORC-1 |
| P4-API-2 | Fetch-based Stripe client for Workers. "Set up payments" creates the account and Account Link. `refresh_url` regenerates the link. `return_url` shows status. | P4-API-1 |
| P4-API-3 | `POST /api/stripe/webhook`: async signature verification (SubtleCrypto), `account.updated` sync, deauthorization handling, idempotent. | P4-API-1 |
| P4-API-4 | `public/lib/organizer-status.js`: verified = org `approved` AND `charges_enabled`. The single source of the rule. | P4-API-1 |
| P4-FE-1 | Payments setup card (not started, in progress with requirements due, verified, restricted), requirements banner, verified badge on `/e/:slug`. | P4-API-2 |
| P4-QA-1 | `test/fakes/stripe.js`. Tests: bad signature → 400, duplicate delivery processed once, status matrix for `organizer-status.js`. | P4-API-3, P4-API-4 |
| P4-QA-2 | `docs/qa/phase-4.md`: in the **staging Sandbox**, complete hosted onboarding with the Stripe CLI forwarding Connect events, and see the dashboard go verified. | P4-FE-1 |

**Acceptance:** an approved organizer completes onboarding in the staging Sandbox and is shown as verified.

### Phase 5: Paid registration

**Goal:** riders pay on boardpost, and funds settle to the organizer's Standard account.

| ID | Task | Deps |
| --- | --- | --- |
| P5-ORC-1 | **Stripe escalation:** confirm Checkout (hosted) vs Payment Element, the application fee amount and model, whether the fee is refunded on refunds, the webhook event list, and dispute handling. | P4 |
| P5-ORC-2 | Legal pages: platform terms, organizer agreement (organizer is merchant of record and owns refunds and disputes), privacy policy, waiver versioning policy. Product owner approves. | P4 |
| P5-API-1 | Contract and migration: `ticket_types` (price_cents, currency, capacity, sales window, status), `registration_questions`, `registrations` (status `held\|paid\|refunded\|partially_refunded\|cancelled\|disputed`, amount_cents, application_fee_cents, stripe_account_id, checkout_session_id, payment_intent_id, waiver_version and accepted_at, answers_json, hold_expires_at). Shared `public/lib/validate-registration.js`. | P5-ORC-1 |
| P5-API-2 | Checkout: validate, insert `held` with the capacity check (paid + unexpired held) in one D1 transaction, create a direct-charge session on the connected account with the application fee, metadata, and expiry. Guest checkout by email. | P5-API-1 |
| P5-API-3 | Webhooks: paid (plus confirmation email), expired (release hold), refunded and partially refunded, disputed (plus organizer notification). Hold-expiry Cron as a backstop. | P5-API-2 |
| P5-API-4 | Organizer endpoints: roster, CSV export, check-in, refund (created on the connected account), close registration. Rider endpoint: "my registrations". | P5-API-1 |
| P5-FE-1 | Wireframes: ticket picker, registration form and custom questions, waiver step, success, cancel, sold-out, organizer roster/check-in/refund, rider "my registrations", confirmation email, legal page layouts. | P5-API-1 |
| P5-FE-2 | Build those screens. | P5-FE-1, P5-API-2, P5-API-4 |
| P5-QA-1 | Tests: N parallel checkouts never oversell capacity M, out-of-order and duplicate webhooks, refund sync, dispute flow, fee math in cents. | P5-API-3 |
| P5-QA-2 | `docs/qa/phase-5.md` in the staging Sandbox (script below). | P5-FE-2, P5-ORC-2 |
| P5-ORC-3 | Go-live: the product owner approves the live keys and the live webhook endpoint in production. | P5-QA-2 |

**P5 Sandbox acceptance script:**
1. Create an organizer, approve it, and onboard it.
2. Publish an event with a 2-seat ticket.
3. Start 3 concurrent checkouts. Exactly one is refused for capacity.
4. Pay 2 with Sandbox test cards. Let one hold expire and confirm the seat is released.
5. Refund one from the organizer's Stripe Dashboard. Confirm the roster updates.
6. Trigger a dispute with the dispute test card. Confirm `disputed` and the organizer notification.
7. Reconcile: boardpost `paid` totals and application fees match the Sandbox balance.

**Acceptance:** the script passes, the legal pages are live, and the product owner signs off on go-live.

### Phase T: Monthly themes and growth (Themes & Growth team, runs alongside Phases 3–5)

**Kickoff:** after Phase 2 acceptance.

**Goal:** the board automatically wears the current month's theme, and each month brings a new look plus growth activity.

| ID | Task | Deps |
| --- | --- | --- |
| PT-ENG-1 | Token contract: list the CSS custom properties a theme may set (colors, type, radius, borders, background art). Refactor `styles.css`, `detail.css`, `local.css`, and the Phase 2–3 screens to use only those tokens. | P2 |
| PT-ENG-2 | `public/lib/theme-for-date.js`, plus `public/themes/schedule.json` mapping `YYYY-MM` to a theme. The board loads the current month's stylesheet, uses `?theme=` for preview, and falls back to the base style when a month has none. One shared module for the browser, the Worker (`/e/:slug`), and tests. | PT-ENG-1 |
| PT-DES-1 | Port the sixteen gallery themes to the token contract. Keep `theme-preview.html` as the review gallery. | PT-ENG-1 |
| PT-QA-1 | Tests: every scheduled month resolves to an existing stylesheet; `schedule.json` stays sorted with no gaps for the next 3 months; automated contrast check on each theme's tokens. Extend `test/theme-preview.test.js`. | PT-ENG-2 |
| PT-DES-2 | Monthly cadence: by the 15th of each month, a PR adds next month's theme with screenshots, and the product owner approves it. | PT-DES-1 |
| PT-GRO-1 | `/e/:slug` structured data, sitemap, and theme-matched OG images. | P3-API-4 |
| PT-GRO-2 | Monthly "new look + upcoming rides" post or email (draft only; the product owner sends), plus organizer share kit. | PT-GRO-1 |
| PT-GRO-3 | Privacy-respecting analytics (Cloudflare Web Analytics) and a monthly growth report in the studio `deliverables/`. | P0 |

**Acceptance:** on the first of the month the live board and event pages switch to the scheduled theme with no deploy, all theme checks pass, and checkout looks and works the same under every theme.

### Phase 6: Hardening and growth (backlog, the Orchestrator prioritizes)

- Daily reconciliation Cron against Stripe, webhook dead-letter table and alerts, D1 Time Travel plus nightly R2 export.
- Server-side search and geo, building on the local board's region and city filters.
- Discount codes, waitlists, team registration, series passes, OAuth, organizer fee reports, Stripe Tax.

---

## 3. Reference

### Existing code to reuse

These live in `public/lib`:

- `validate-submission.js`, `validate-event.js`, `duplicates.js`, `categories.js`
- `filter-events.js`, `select-years.js`, `event-detail.js`
- `filter-local.js`, `local-categories.js`, `validate-local-submission.js` (on `cursor/local-events` until P0-ORC-1 merges it)

The themes gallery is `public/theme-preview.html`, `public/themes/*.css`, and `test/theme-preview.test.js`, on `cursor/filter-ui-submit-defaults`. The review bots are in `/Users/bebop/Projects/boardpost-agents`.

The tests in `test/submit-event.test.js` show the fake-client pattern to extend.

### Files touched

- **Modified:** `wrangler.jsonc`, `worker/index.js` (becomes a router), `public/app.js`, `public/local.js`, `public/index.html`, `package.json`, `AGENTS.md`, `.cursor/rules/boardpost-flow.mdc`, `.github/workflows/*`.
- **New:**
  - `migrations/*.sql`, `scripts/import-year-files.js`
  - `worker/{router,auth,stripe,email}.js`, `worker/routes/*.js`, `worker/email/templates/*`
  - `public/lib/{organizer-status,validate-registration}.js`
  - `public/{admin,dashboard,account}/*`
  - `test/fakes/*`
  - `public/lib/theme-for-date.js`, `public/themes/schedule.json`
  - `docs/{prd,adr,api,design,qa}/*`

### Verification commands

- `npm test` on every PR.
- Local:
  - `wrangler d1 migrations apply --local`
  - `npm run worker:dev`
  - Stripe CLI logged into the **dev Sandbox**, forwarding Connect events to `/api/stripe/webhook`
- Staging: `docs/qa/phase-N.md` against the **staging Sandbox**.
- Production: live keys only after P5-ORC-3.


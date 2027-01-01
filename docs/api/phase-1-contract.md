# Phase 1 contract: D1 event store, public API, moderation API

**Status:** approved by the product owner on 2026-12-14 (decisions A–J in section 9, all as recommended). Built so far: the D1 bindings and the deploy job's migration step (section 5, D1 only), `GET /api/events` (P1-API-3), the year-file import `0002` (P1-API-2, section 6), and `POST /api/submissions` into D1 with the dual-write and its nightly issue retry (P1-API-4), including the `public/lib` changes in section 3. The moderation API (P1-API-6) is built too, with the operator steps in `docs/api/moderation-runbook.md`. Migration `0003` adds `public_summary` and `evidence_json` to `moderation_log`, so the log keeps the reject and unpublish summaries and the evidence each decision was based on. `normalizeName` applies NFKC (section 3) so the imported `name_key`s match later submissions. The nightly R2 export and the idempotency prune (P1-API-5) are built too: each run writes `snapshots/<UTC date>/events/{index,<year>}.json` and `latest/events/...` to `BACKUPS`, byte for byte in the frozen year-file format (`test/qa-round-trip.test.js` checks this against `public/data/events`).
**Artifacts:** `migrations/0001_events.sql` and `docs/api/openapi.yaml`.
**Inputs:** `docs/prd/decisions.md`, items D-3, D-4, D-5, D-7, D-8, and D-10.

## 1. What changes in Phase 1

- **Events move from git JSON to D1.**
  - `GET /api/events` serves published rows.
  - `POST /api/submissions` writes `pending` rows. It still opens a GitHub issue (dual-write) until the Phase 2 admin queue exists.
- **The year files stop being the source.** After the import (section 6), `public/data/events/*.json` is frozen. The nightly cron (P1-API-5) exports them to R2 as a backup.
- **A service API (`/api/moderation/*`) moves events out of `pending`.** The review bot calls it with `MODERATION_TOKEN`. The product owner calls it with `MODERATION_ADMIN_TOKEN` (decision A).
- **Sport-neutral (D-7).** Every event has a `sport` (launch value `cycling`). Categories are per sport. Phase 1 adds no cycling-only names in tables, columns, routes, or shared modules.
- **The `board` column exists, but only `events` is served (D-8).** `local` is refused with 400 at the API. The column and its CHECK let the local board return later without a migration.

## 2. Schema notes (`migrations/0001_events.sql`)

| Table | Purpose |
| --- | --- |
| `events` | One row per event, in every status. Public fields map 1:1 to today's JSON keys (`event_date` ↔ `eventDate`, `end_date` ↔ `endDate` (0004, multi-day events; null for one day), `cost_text` ↔ `cost`, and so on), plus `sport`, `board`, `status`, `revision`, `published_by`/`published_at`, flag fields, `github_issue_number`, and the stored duplicate keys. |
| `moderation_log` | Every moderation call, including refused and unauthenticated ones (actor `unauthenticated`, no body fields). It also counts toward the daily publish ceiling. Phase 2 folds it into `audit_log`. |
| `idempotency_keys` | The replay store. A CHECK allows only 2xx, 409, 412, and 422 results. |

Behaviour the schema enforces:

- **Exact duplicates:** partial unique indexes on `(board, event_date, name_key)` and `(board, event_date, url_key)` over `pending` and `published` rows. Two simultaneous identical submissions cannot both land. The second write fails on the index and maps to 409 `duplicate`. Rejected and cancelled rows do not block a resubmission (decision F).
- **Status and `published_at` stay consistent:** a published row always has `published_at`. A cancelled (unpublished) row keeps it.
- **Constraints are deliberately absent on `sport` and `category`:** `public/lib/categories.js` validates them, so adding a sport is a code change, not a table rebuild.
- **`revision`** starts at 1 and increments on every field edit. Status changes and flags do not bump it. Phase 1 has no edit endpoint, so `revision` stays 1 until Phase 2 admin edits, but the 412 path is contracted now.

Verified locally with `wrangler d1 migrations apply --local` and test rows:
- Exact name and URL duplicates fail on the unique indexes.
- Rejecting a row frees the key.
- Invalid `board`, uppercase `sport`, an inconsistent `published_at`, and a stored 403 replay are all refused.
- Query plans (`EXPLAIN QUERY PLAN`):
  - The event list reads its order from `events_board_status_date`, with no temporary sort, with or without `sport`, `from`, and `to`. `test/events-endpoint.test.js` checks this.
  - The bot's pending queue (`flagged=0`) reads its order from `events_pending_queue`. With `flagged=1` or no `flagged` filter, SQLite sorts the matching pending rows in a temporary B-tree. That set is small (pending rows only), so this is accepted for Phase 1. If the queue grows, a later migration adds an index on `(status, board, created_at, id)`.
  - The daily publish count uses the covering index `moderation_log_actor_action`.

## 3. Shared library changes (`public/lib`, one implementation each)

- **`categories.js`:**
  - `SPORTS = ["cycling"]`
  - `CATEGORIES_BY_SPORT = { cycling: [today's list] }`
  - `listCategories(sport = "cycling")`
  - `isKnownSport(sport)`

  `CATEGORIES` stays exported as the cycling list for the current board. Lists stay alphabetical.
- **`validate-submission.js`:** accepts an optional `sport` (default `cycling`) and checks `category` against that sport's list. It refuses `board` values other than `events`.
- **`duplicates.js`:**
  - `normalizeName` applies `String.prototype.normalize("NFKC")` before trim, whitespace collapse, and lowercase (D-4 item 1). An NFC/NFD pair becomes an exact match.
  - New `nearNameKey(name)` and `findNearDuplicates(candidate, others)`, per the near rule below.
  - `findDuplicates` keeps its return shape. The Worker stores `name_key = normalizeName(name)` and `url_key = normalizeUrl(registrationUrl)`.

### Near-match rule (D-4 item 2, decision G)

A near match is **only a hint**. It appears in moderation `duplicates[]` as `match: "near"`, is never a 409, and the bots send any event with a near match to human review.

`nearNameKey(name)`:
1. NFKC.
2. Lowercase.
3. Remove diacritics (NFKD, then drop combining marks).
4. Replace every character that is not a letter or a digit with a space.
5. Drop 4-digit years 1900–2099.
6. Drop ordinal edition words (`1st`, `2nd`, `3rd`, `Nth`, `annual`).
7. Drop stopwords (`the a an and of at in on for de la le el del des du`).
8. Collapse spaces.

Two live rows on the **same board and same `eventDate`** are a near match if they are not already an exact match and either:
- **N1:** their `nearNameKey`s are equal. Example: "Cascade Gravel-Grinder 2027" and "The Cascade Gravel Grinder".
- **N2:** both registration URLs have the same host (lowercased, leading `www.` dropped), and the token sets of their `nearNameKey`s have a Jaccard similarity ≥ 0.5.

Shared ticketing hosts (BikeReg, Eventbrite, RunSignup, and so on) only match under N2 with similar names, so unrelated events on one platform don't collide. Different dates never match. Date typos are a reviewer's call, not a hint. QA writes the fixtures from these rules.

## 4. API behaviour (`docs/api/openapi.yaml`)

- **`GET /api/events`:**
  - Returns `{events, truncated}`. Bounds are inclusive. Only `to` means no lower bound. Neither bound means `from` is today (UTC).
  - Sorted by date, then name, then id. Capped at 1000 rows. `Cache-Control: public, max-age=0, s-maxage=60`.
  - The event object is today's shape plus `sport`. Unknown fields are ignored by the board.
- **`POST /api/submissions`:**
  - The same validation as today, plus `sport`. The response stays `{ok: true}` with 201.
  - **Breaking for the form:** errors move to `{error: {code, message}}`. The form and the Worker ship in the same deploy, so the change is atomic. The front end reads `error.message`.
  - **Dual-write:** the D1 insert is the commit point. GitHub issue creation follows.
    - If `GITHUB_TOKEN` is unset (staging), the issue is skipped.
    - If GitHub fails, the submission still returns 201, and the nightly cron retries rows that are pending with `github_issue_number IS NULL`.

    Staging therefore accepts submissions (201) in Phase 1 instead of returning 503.
- **Moderation:**
  - Fixed check order, replay rules, `error.code` values, and `Retry-After` as in D-3 item 13, pinned in the OpenAPI `Error` response:
    - Step 2 runs in this order: 413 `too_large`, 400 `idempotency_key_missing`, 400 `invalid_body`, 428 `revision_required`.
    - Step 3 runs before the row is read. The same `Idempotency-Key` with a different body is always 422 `idempotency_key_reused`, even when the row is no longer pending, so it never becomes 409 `not_pending`. That 422 is not stored, and the key keeps its first response.
  - **Casing:** JSON is camelCase throughout (`expectedRevision`, `criteriaVersion`, `reasonCodes`, `publicSummary`, `libSha`, `nextCursor`). This settles D-3 item 20 to match what the bots already send. The pending envelope is `{items, nextCursor}`.
  - **Missing `actor`** returns 400 `invalid_body`.
  - **Extra fields** (`decision` on reject, `reasons` on flag, any unknown key) are ignored, not refused.
  - **Evidence:** at most 5 pages of ≤ 64,000 characters each. The whole body is capped at 256 KiB (413).
  - **Criteria registry:** `worker/moderation/criteria-registry.json`, a reviewed data file mapping `criteriaVersion` to the required check codes. It **ships empty (`{}`)**, so every bot publish returns 422 `criteria_unknown` until the product owner signs off on the criteria (D24) and the bot lead confirms the frozen code list in a PR.
  - **Rate limits:** a Workers Rate Limiting binding per token, at 120 requests a minute per actor (decision H). Plus the publish ceiling: 5 bot publishes per UTC day. As built (P1-API-6), the ceiling is counted from the published rows (`published_by` and `published_at`), not from `moderation_log`, so replays never count and the same condition guards the write. Every successful change and its log row commit together, so the log still has every publish. Over either limit returns 429 with `Retry-After`.
  - **`BOT_PUBLISH_ENABLED`:** a Worker var, `"false"` in every env. Only the product owner changes it.

## 5. Deploy config and CI token scopes (for the product owner before the first Phase 1 deploy)

`wrangler.jsonc` gains, per env (staging and production; values are IDs, not secrets):

```jsonc
"d1_databases": [{
  "binding": "DB",
  "database_name": "boardpost-staging",          // or boardpost-production
  "database_id": "<from checklist A7>",
  "migrations_dir": "migrations"
}],
"r2_buckets": [{ "binding": "BACKUPS", "bucket_name": "boardpost-backups-staging" }],
"triggers": { "crons": ["17 3 * * *"] },          // nightly export, issue retry, idempotency prune
"vars": { "BOT_PUBLISH_ENABLED": "false", ... }
```

The local dev config (the top level of `wrangler.jsonc` since C1) gets a D1 binding used only with `--local` (`npx wrangler d1 migrations apply DB --local`).

The first build PR adds only `d1_databases` and the migration step. The cron trigger arrives with P1-API-4, which needs it for the GitHub issue retry; P1-API-5 adds the R2 export and the idempotency prune to the same trigger. P1-API-6 adds the `BOT_PUBLISH_ENABLED` var (`"false"` in every env) and the Rate Limiting binding `MODERATION_RATE_LIMITER` (120 a minute, one namespace per env). The R2 binding arrives with P1-API-5. The deploy job runs `npx wrangler d1 migrations apply DB --remote --env <env>` **before** `wrangler deploy --env <env>`. Migrations are additive and safe to apply ahead of the code.

**Token scopes.** Today's `CLOUDFLARE_API_TOKEN` deploys Workers and custom domains. For Phase 1, add:

| Scope | Why | Confidence |
| --- | --- | --- |
| Account → **D1 → Edit** | `wrangler d1 migrations apply --remote` reads and writes the database. Deploying a Worker with a D1 binding also resolves the database. | Required |
| Account → **Workers R2 Storage → Edit** (or Read) | Probably **not** needed. Cloudflare's Workers authorization docs say that deploying a Worker with a binding to an existing R2 bucket needs only Editor access to the Worker, with no permission on the bucket. R2 permissions are needed only to access the bucket directly, such as listing objects or using `wrangler r2` against it. | Not required per the docs (P1-API-5). Confirm on the first staging deploy, and add Edit only if that deploy fails with an R2 authorization error. |

Cron Triggers and the Rate Limiting binding are covered by the existing Workers Scripts permission. Add the D1 scope **before** the first Phase 1 merge, because staging deploys on merge.

**New Worker secrets** (names only, set per env by the product owner):
- `MODERATION_TOKEN`
- `MODERATION_ADMIN_TOKEN` (decisions A and B)

`GITHUB_TOKEN` stays on production for the dual-write. From P1-API-4 the Worker only creates issues with it (Issues read and write); it no longer reads year files through Contents.

## 6. Data migration: year files → D1 (P1-API-2)

1. **`scripts/import-year-files.js`:**
   - Reads `public/data/events/index.json` and each year file.
   - Validates every event with `validate-event.js`. It fails on any problem or on a duplicate inside the files.
   - Writes `migrations/0002_import_year_files.sql`: one `INSERT ... ON CONFLICT(id) DO NOTHING` per event. That's idempotent on `id`, so rerunning is safe.
   - Each row gets `status = 'published'`, `published_by = 'import'`, `published_at` = the import time, `sport = 'cycling'`, `board = 'events'`, its original `source`, and keys from `public/lib/duplicates.js`.
   - The files are read as UTF-8 from disk (no base64 step). Quotes are escaped, and the SQL file is UTF-8.
2. **The generated SQL is committed and reviewed.** The deploy job then applies it like any migration, the same way on staging and production. No one runs remote SQL by hand.
3. **Freeze:** from the merge of the import PR, approved events are no longer added to the year files. Any data-only PR merged before then needs the script re-run, so `0002` carries it. `test/import-year-files.test.js` regenerates the SQL from the files and fails if it differs from the committed `0002`, so a year-file edit can't merge without updating `0002` before the freeze, and can't merge at all after it.
   - **Idempotent and safe on both envs:** each row is `INSERT ... ON CONFLICT(id) DO NOTHING`. Re-running never duplicates a row or overwrites one with the same id. If a live row from a submission already holds the same board, date, and name or URL key, the partial unique index makes the migration fail loudly instead of dropping an event or adding a second live copy.
   - `published_at` is the time the migration is applied in each env, so the file has no timestamps and is deterministic.
   - Run it with `node scripts/import-year-files.js` (`--check` only compares).
4. **Round-trip check (P1-QA-2):** files → local D1 → export produces the same JSON, excluding the new `sport` field.
5. **Parity check (P1-QA-3):** the board on staging shows the same counts and date order as before for fixed dates.

## 7. Phase 1 cleanup tasks (plan only, not in this PR)

- **C1, retire the legacy top-level config.** *Done.* The legacy `boardpost-submissions` Worker and GitHub Pages are retired.
  - Make the top level of `wrangler.jsonc` the local dev config: name `boardpost-dev`, assets, and a local D1. Drop `env.dev`.
  - Remove the `worker:deploy` npm script.
  - Replace the "legacy top level" guard tests in `test/worker-config.test.js` with: CI deploys only `--env staging|production`, and the top level is never deployed.
  - Update `AGENTS.md` "What is live".
- **C2, sport-neutral form copy.** Change the description placeholder "What riders should know" (`public/index.html`, the `description` textarea) to neutral copy such as "What participants should know". Front-end owned.

## 8. Build tasks this contract unblocks

| Task | Scope |
| --- | --- |
| P1-API-2 | Import script and `0002` (section 6) |
| P1-API-3 | `GET /api/events` |
| P1-API-4 | `POST /api/submissions` into D1, plus the dual-write |
| P1-API-5 | Nightly cron: R2 export, issue retry, idempotency prune |
| P1-API-6 | Moderation API, registry, kill switch, ceiling, log |
| `public/lib` | Sport-aware categories, NFKC, and the near rule (section 3), shipped with P1-API-4 |
| Config | `wrangler.jsonc` D1, R2, cron, and vars; the deploy job's migration step (section 5) |
| Front end | `/api/events` client, the new error shape |
| QA | D1 fake, contract tests from D-3 item 13, near-rule fixtures |

## 9. Product-owner decisions (contract review, 2026-12-14)

All approved as recommended.

- **A. Admin token publish and reject.** `MODERATION_ADMIN_TOKEN` can publish (`decision: approve`) and reject. This is the human publish path until the Phase 2 admin queue.
- **B. Admin unpublish** (D-3 item 11): `published → cancelled` with the admin token.
- **C. Dual-write failure mode.** D1 is the commit point. The submission returns 201 even if the GitHub issue fails, and the nightly cron retries. Staging accepts submissions into its own D1.
- **D. Reject reason `off_topic`** replaces cycling-only `not_cycling` (D-7). `not_cycling` stays accepted as a deprecated alias in v1 and is stored and logged as `off_topic`. The bot side adapts when the bot team resumes.
- **E. camelCase for all moderation JSON**, and the pending envelope `{items, nextCursor}`.
- **F. Resubmission after reject.** A rejected or cancelled row does not block the same event being submitted again.
- **G. Near-match rule** N1 and N2 as written in section 3: a hint only, never a 409. QA writes the fixtures.
- **H. Limits:** 1000-row cap on `/api/events`, 60 s cache, 120 req/min per moderation token, 5 bot publishes per UTC day, 30-day idempotency retention, 256 KiB moderation body cap.
- **I. Token scopes:** the product owner adds D1 Edit to `CLOUDFLARE_API_TOKEN` before the first Phase 1 merge, and R2 if a later deploy needs it.
- **J. Data freeze:** the year files freeze when the import migration (`0002`) merges. Data-only PRs continue until then.

Dual-write to GitHub issues stays until the Phase 2 admin queue ships.

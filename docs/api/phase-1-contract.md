# Phase 1 contract: D1 event store, public API, moderation API

**Status:** draft for contract review (P1-API-1). Nothing in this document is built yet.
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
| `events` | One row per event, in every status. Public fields map 1:1 to today's JSON keys (`event_date` ↔ `eventDate`, `cost_text` ↔ `cost`, and so on), plus `sport`, `board`, `status`, `revision`, `published_by`/`published_at`, flag fields, `github_issue_number`, and the stored duplicate keys. |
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
- The three hot queries use their indexes with no temporary sort: the event list, the pending queue, and the daily publish count.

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

### Near-match rule (proposal, D-4 item 2)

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
  - Sorted by date, then name, then id. Capped at 1000 rows. `Cache-Control: public, max-age=60, s-maxage=60`.
  - The event object is today's shape plus `sport`. Unknown fields are ignored by the board.
- **`POST /api/submissions`:**
  - The same validation as today, plus `sport`. The response stays `{ok: true}` with 201.
  - **Breaking for the form:** errors move to `{error: {code, message}}`. The form and the Worker ship in the same deploy, so the change is atomic. The front end reads `error.message`.
  - **Dual-write:** the D1 insert is the commit point. GitHub issue creation follows.
    - If `GITHUB_TOKEN` is unset (staging), the issue is skipped.
    - If GitHub fails, the submission still returns 201, and the nightly cron retries rows that are pending with `github_issue_number IS NULL`.

    Staging therefore accepts submissions (201) in Phase 1 instead of returning 503.
- **Moderation:**
  - Fixed check order, replay rules, `error.code` values, and `Retry-After` as in D-3 item 13.
  - **Casing:** JSON is camelCase throughout (`expectedRevision`, `criteriaVersion`, `reasonCodes`, `publicSummary`, `libSha`, `nextCursor`). This settles D-3 item 20 to match what the bots already send. The pending envelope is `{items, nextCursor}`.
  - **Missing `actor`** returns 400 `invalid_body`.
  - **Extra fields** (`decision` on reject, `reasons` on flag, any unknown key) are ignored, not refused.
  - **Evidence:** at most 5 pages of ≤ 64,000 characters each. The whole body is capped at 256 KiB (413).
  - **Criteria registry:** `worker/moderation/criteria-registry.json`, a reviewed data file mapping `criteriaVersion` to the required check codes. It **ships empty (`{}`)**, so every bot publish returns 422 `criteria_unknown` until the product owner signs off on the criteria (D24) and the bot lead confirms the frozen code list in a PR.
  - **Rate limits:** a Workers Rate Limiting binding per token, at 120 requests a minute per actor (proposal). Plus the publish ceiling: 5 bot publishes per UTC day, counted from `moderation_log`. Over either returns 429 with `Retry-After`.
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

The local dev env gets a D1 binding used only with `--local`. The deploy job runs `npx wrangler d1 migrations apply DB --remote --env <env>` **before** `wrangler deploy --env <env>`. Migrations are additive and safe to apply ahead of the code.

**Token scopes.** Today's `CLOUDFLARE_API_TOKEN` deploys Workers and custom domains. For Phase 1, add:

| Scope | Why | Confidence |
| --- | --- | --- |
| Account → **D1 → Edit** | `wrangler d1 migrations apply --remote` reads and writes the database. Deploying a Worker with a D1 binding also resolves the database. | Required |
| Account → **Workers R2 Storage → Edit** (or Read) | Deploying with an R2 binding may need to resolve the bucket. | Check on the first staging deploy. Add it if the deploy fails with an R2 permission error. |

Cron Triggers and the Rate Limiting binding are covered by the existing Workers Scripts permission. Add the D1 scope **before** the first Phase 1 merge, because staging deploys on merge.

**New Worker secrets** (names only, set per env by the product owner):
- `MODERATION_TOKEN`
- `MODERATION_ADMIN_TOKEN` (decisions A and B)

`GITHUB_TOKEN` stays on production for the dual-write.

## 6. Data migration: year files → D1 (P1-API-2)

1. **`scripts/import-year-files.js`:**
   - Reads `public/data/events/index.json` and each year file.
   - Validates every event with `validate-event.js`. It fails on any problem or on a duplicate inside the files.
   - Writes `migrations/0002_import_year_files.sql`: one `INSERT ... ON CONFLICT(id) DO NOTHING` per event. That's idempotent on `id`, so rerunning is safe.
   - Each row gets `status = 'published'`, `published_by = 'import'`, `published_at` = the import time, `sport = 'cycling'`, `board = 'events'`, its original `source`, and keys from `public/lib/duplicates.js`.
   - Text goes through the UTF-8-safe path (`base64-utf8.js`) wherever bytes are decoded.
2. **The generated SQL is committed and reviewed.** The deploy job then applies it like any migration, the same way on staging and production. No one runs remote SQL by hand.
3. **Freeze:** from the merge of the import PR, approved events are no longer added to the year files. Any data-only PR merged before then needs the script re-run, so `0002` carries it.
4. **Round-trip check (P1-QA-2):** files → local D1 → export produces the same JSON, excluding the new `sport` field.
5. **Parity check (P1-QA-3):** the board on staging shows the same counts and date order as before for fixed dates.

## 7. Phase 1 cleanup tasks (plan only, not in this PR)

- **C1, retire the legacy top-level config.** The legacy `boardpost-submissions` Worker and GitHub Pages are retired.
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

## 9. Decisions for the product owner at contract review

- **A. Admin token publish and reject.** Phase 1 needs a human path to publish, because the year files are frozen and the bot is off. The proposal: `MODERATION_ADMIN_TOKEN` can call publish (`decision: approve`) and reject. Without it, nothing gets published until Phase 2.
- **B. Admin unpublish** (D-3 item 11): `published → cancelled` with the admin token.
- **C. Dual-write failure mode.** The submission succeeds when the GitHub issue fails, and a cron retries. The alternative is failing the submission.
- **D. Reject reason `off_topic`** replaces cycling-only `not_cycling` (D-7). `not_cycling` would be accepted as an alias in v1. This needs bot lead sign-off.
- **E. camelCase for all moderation JSON**, and the pending envelope `{items, nextCursor}`. The bots' fake follows.
- **F. Resubmission after reject.** A rejected or cancelled row does not block the same event being submitted again. The alternative, blocking it for N days, needs a different index.
- **G. Near-match rule** as written in section 3. QA writes the fixtures.
- **H. Limits:** 1000-row cap on `/api/events`, 60 s cache, 120 req/min per moderation token, 5 bot publishes per UTC day, 30-day idempotency retention, 256 KiB moderation body cap.
- **I. Token scopes:** add D1 Edit to `CLOUDFLARE_API_TOKEN` before the first Phase 1 merge, and R2 if the first staging deploy needs it.
- **J. Data freeze date** for the year files (section 6, step 3).

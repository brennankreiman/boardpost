# Decisions

Product and process decisions made after the plan (`boardpost-platform-plan.md`). Newest first. Architecture decisions go in `docs/adr/`; Stripe answers go in `stripe-questions.md`.

Format: **D-<n> (date): title.** Decision, who made it, consequences, and linked tasks.

---

## D-10 (2026-12-11): Roadmap approved: sequencing and scope

**Decided by:** the product owner, approving the 2026-12-11 roadmap as written.

1. **Finish Phase 0 first**, including the approved accessibility and polish fixes. Then Phase 1.
2. **Phase 1 is sport-neutral:** a `sport` column on events (launch value `cycling`) and per-sport categories in the P1-API-1 contract.
3. **Phase 1 dual-writes:** each accepted submission is stored in D1 **and** still opens a GitHub issue, until the Phase 2 admin queue exists. Then the issue is retired.
4. **Bots:** the first deploy is deferred until the Phase 1 moderation API (P1-API-6) exists, and then targets it directly, with no GitHub-issue dry run. The issue-flow write bot (`boardpost-write`) is dropped. P1-ORC-1 shrinks to agreeing the cutover date.
5. **Deferred:** the local board (D-8) and Phase T (themes and growth).

## D-9 (2026-12-11): Short GitHub Pages cutover window

**Decided by:** the product owner. Once production on `boardpost.app` is verified (P0-QA-1 passes there), GitHub Pages serves a redirect stub only briefly. Then `pages.yml` and the legacy `boardpost-submissions` Worker are retired. The site has almost no visitors yet.

## D-8 (2026-12-11): Local events on hold

**Decided by:** the product owner. The local board (`cursor/local-events`) stays unmerged until the main board looks good and works well. Phase 1 builds the `board` column but serves only `events`. Local-board UI work, the local smoke steps, and local parity checks are deferred. The branch is kept, not deleted.

## D-7 (2026-12-11): Name, domain, and multi-sport scope

**Decided by:** the product owner.

- The name stays **boardpost**. Production is `https://boardpost.app`, staging is `https://staging.boardpost.app`, both on Cloudflare.
- boardpost will grow beyond cycling to running and other athletic and outdoor events. New work stays **sport-neutral**: no cycling-only names in tables, columns, routes, or shared modules, and user-facing copy that does not assume cycling. Cycling remains the launch focus.
- Consequences, each settled at its phase's contract review:
  - Phase 1: the events table gets a `sport` column (launch value `cycling`). Categories are scoped per sport (today's list becomes the cycling set).
  - The bots' category check (criteria AP-22) checks against the event's sport's categories, not a fixed cycling list.
  - Phase 3: `schema.org/SportsEvent` covers all sports.
  - Phase T and growth copy: neutral by default.

## D-6 (2026-12-07): Keep the legacy submission Worker through cutover

**Decided by:** the product owner, 2026-12-07.

- The live `boardpost-submissions` Worker stays untouched through the cutover. Today's GitHub Pages form posts to its root URL, and a Worker with static assets answers `POST /` with 405 before Worker code runs, so that form cannot move onto the new Workers.
- New Workers `boardpost-staging` and `boardpost-production` serve `public/` plus `/api/*` (P0-API-1, P0-API-2). The top-level `wrangler.jsonc` stays the legacy config, with no static assets, guarded by `test/worker-config.test.js`.
- The legacy Worker retires after the GitHub Pages cutover window.

## D-5 (2026-12-04): Phase 1 board parity details for `GET /api/events`

**Decided by:** the Orchestrator, from the plan's Phase 1 goal ("the board behaves the same"). Raised by the front-end engineer.

1. **`to` without `from`:** no lower bound, so past events up to `to` are included. That is what `filterEvents` does today. The client still sends `from=<local today>` only when neither bound is set.
2. **Same-day order:** the server sorts by `event_date`, then `name`, then `id`. Today's same-day order is just year-file order. P1-QA-3 compares the order by date and treats events on the same day as an unordered set.

## D-4 (2026-12-04): Unicode normalization and near-duplicate hints

**Status:** decided by the Orchestrator with the team lead, for Phase 1 (P1-API-1 and P1-API-4; `public/lib/duplicates.js`). The API engineer owns the implementation.

**Problem:** `findDuplicates` is exact match after trim, whitespace, and lowercase. That misses:
- the same name with accents encoded differently (NFC vs NFD);
- near variants such as "Cascade Gravel-Grinder 2027" vs "Cascade Gravel Grinder" on the same date and registration site.

This affects human submissions today, and the bots' auto-post safety (bot QA finding G1).

**Decision:**
1. Duplicate keys apply Unicode **NFKC** normalization (plus the existing trim, whitespace, and lowercase) before comparing. An NFC/NFD pair is then an **exact** match and returns 409, as today's rules intend.
2. Add a **near-match signal** (`match: "near"`): for example, the same `eventDate` plus a punctuation-, year-, and stopword-insensitive name match, or the same registration host with a similar name. The API engineer proposes the exact rule in P1-API-1, and QA writes the fixtures.
3. A near match is **never a 409**. It is a "possible duplicate" hint shown to human reviewers (Phase 2 queue) and returned in moderation `duplicates[]`. The bots treat any near match as a failed or unknown check, so the event goes to human review, never auto-post.
4. One implementation in `public/lib`, shared by the browser, the Worker, the bots, and the tests. No copies.

## D-3 (2026-12-04): Moderation API requirements for bot auto-post (P1-API-1, P1-API-6)

**Status:** agreed between the Orchestrator and the bot team lead (bots mirror: `boardpost-agents` `docs/auto-post-architecture.md`, branch `bots/auto-post-spec`). The API engineer owns the contract shape and writes it into P1-API-1. The bot team lead and QA review the OpenAPI draft. Items 10 and 11 add scope beyond the plan and need product-owner confirmation.

**Canonical names (use these everywhere):**
- `BOT_PUBLISH_ENABLED`: the **boardpost Worker** var, the core kill switch.
- `AUTO_POST_MODE`: the **bot-side** setting (off / dry run / on), owned by the bot team lead.

These are two different switches. Auto-post happens only if both allow it. `AUTO_POST_ENABLED` is retired as a name.

1. **Identity:** the actor is derived from the token server-side (`bot:boardpost-review`). The body sends only `actor.version`. The server ignores any type or id claim in the body. New column `events.published_by` (`bot:boardpost-review` | `user:<id>` | `import`).
2. **`GET /api/moderation/pending?board=&flagged=0&limit=&cursor=`**: paged, oldest first, polled about every 15 min (no push in v1). Each row has:
   - every event field, including `description`, `moreInfoUrl`, and `board`
   - `submitted_at`, `updated_at`, and an integer `revision` that increments on every edit
   - any earlier flag payload
   - server-computed `duplicates: [{id, status, match: "name"|"url"|"near"}]` (`near` is a hint only; see D-4) from `public/lib/duplicates.js`, over published **and** pending rows

   `flagged=0` excludes rows the bot already flagged, so items do not loop.
3. **Check results** use the enum `pass | fail | unknown`.
4. **`POST /api/moderation/:id/publish`**: body `{actor: {version}, decision: "auto_post", criteria_version, reasons: [{code, result, detail}], evidence, expected_revision}`. **Exact-set rule:** the Worker holds a registry of required check codes per `criteria_version`, copied from the bots repo's criteria. The bot team lead signs off every change, and a new version means a new entry. Publish returns 422 unless:
   - `criteria_version` is in the registry, **and**
   - the set of `reasons[].code` equals that version's set exactly (none missing, duplicated, or extra), **and**
   - every `result` is `pass`.

   An empty list or an unknown version returns 422. The refusal reason is logged in `moderation_log`. The bots apply the same `allChecksPass(checks, version)` rule in `decide()` and again just before publish. **Code list:** the draft for apc-1 rev 2 (boardpost-agents `24fb539`) is `AP-01` … `AP-22` (22 codes). It is frozen into the registry only after the product owner signs off on the criteria (checklist D24), and the bot team lead confirms it then.
5. **`POST /api/moderation/:id/reject`**: body `{actor: {version}, reason_codes: (spam|not_cycling|profanity|inappropriate)[], public_summary, reasons, evidence, criteria_version, expected_revision}`. The bot never auto-rejects for invalid input or a duplicate; those go to human review.
6. **`POST /api/moderation/:id/flag`** (new, no status change): body `{actor: {version}, decision: "human_review" | "would_auto_post", criteria_version, expected_revision, payload}`. `payload` holds the failing checks, the model's assessment, page evidence, and suggested field fixes. The Phase 2 admin queue shows it.
7. **Server rules for every mutation:**
   - Header `Idempotency-Key`. A repeated key replays the original response.
   - 412 if `revision != expected_revision` (the row was edited since the bot loaded it).
   - Only `pending → published | rejected`, and only `pending` rows can be flagged. A new key on a non-pending row returns 409 with the current state.
   - Publish re-runs `submissionIssues` and `findDuplicates`: 422 / 409, and the row stays pending.
8. **Core kill switch `BOT_PUBLISH_ENABLED`**: a Worker var, default `false` in every env. While it is false, a publish by a bot identity returns 403, even with a valid token. Only the product owner changes it.
9. **Audit:** a `moderation_log` table in the Phase 1 migration, which P2-API-1 folds into `audit_log`. Columns:
   - id, event_id, actor, actor_version, action, decision
   - reason_codes / reasons_json, criteria_version
   - idempotency_key, revision, `lib_sha` (the boardpost `public/lib` commit the bot evaluated with)
   - result_status, request_id, created_at

   Refused calls are logged too.
10. **Token scopes and rate limit:**
    - `MODERATION_TOKEN` (bot: read, flag, reject, publish)
    - `MODERATION_ADMIN_TOKEN`, held by the product owner, for item 11
    - a per-token rate limit

    *Needs product-owner confirmation.*
11. **Admin unpublish:** `POST /api/moderation/:id/unpublish` (`published → cancelled`, admin token only, logged), so a bad auto-post can be reverted with no git commit before Phase 2's admin UI exists. *Needs product-owner confirmation.*
14. **Daily publish ceiling (backs criteria AP-16):** the per-token limit for `publish` is a hard daily ceiling per bot identity, initially **5 per UTC day** for `bot:boardpost-review`. Over the ceiling, publish returns 429 `daily_publish_cap` and the attempt is logged. The bots also reserve slots on their side; this is the server backstop. Only the product owner changes the number.
15. **Near-duplicate inputs (criteria AP-18):** the bots also read published same-date events through the public `GET /api/events?from=&to=` (P1-API-3). That endpoint treats `from` and `to` as **inclusive** dates, and `GET /api/moderation/pending` can always be paged through to the **full** pending set (no hard cap below it). `/api/events` may cap a response (the API engineer proposes 1000 rows with `truncated: true`). Any check that reads a `truncated: true` response treats it as `unknown`, so the event goes to human review.

16. **`lib_sha` in the body:** publish, reject and flag carry `lib_sha` as a top-level body field, so the server logs which boardpost `public/lib` commit the bot evaluated with.
17. **Pending envelope:** `{items, next_cursor}`, with `limit` and `cursor` query params. The API engineer may adjust the names in the OpenAPI, and the bots' fake follows.

12. **Until P1-API-6 exists:** the bots run behind a queue adapter (GitHub-issue backend plus an in-repo fake of this contract). On the issue flow, auto-post is **dry run only**. Real auto-post needs P1-API-6, `BOT_PUBLISH_ENABLED=true`, bot `AUTO_POST_MODE=on`, and product-owner sign-off on `docs/auto-post-criteria.md`.

13. **Contract-test requirements** (from QA's review, for the P1-API-1 OpenAPI, so the tests are deterministic):
    - Exact-set rule (item 4). Server negative tests: an empty list, one code missing, a duplicate code, an unknown code, and an unknown version each return 422 with its own `error.code`.
    - One error shape for every 4xx: `{error: {code, message, detail?, state?}}` (`state` is the row's current state on a 409). Every 4xx carries a machine-readable `error.code` (e.g. `checks_incomplete`, `invalid_submission`, `duplicate`, `not_pending`, `revision_mismatch`), because 409 and 422 each have several causes.
    - **Order of checks (final; reconciles QA's review and the bots' fake):**
      1. 401 auth
      2. 400 malformed body / 428 missing `expected_revision`
      3. idempotency replay
      4. 404 unknown id
      5. 403 kill switch (`BOT_PUBLISH_ENABLED`)
      6. 429 rate limit or daily ceiling
      7. 409 `not_pending` (a final state wins over a revision mismatch)
      8. 412 `revision_mismatch`
      9. 422 checks or validation
      10. 409 `duplicate`

      **Replay stores only state-determined results** (2xx, 409, 412, 422), **never** 401, 403, 429 or 5xx. Otherwise a publish refused while the kill switch was off would replay 403 after the switch is turned on. The same key with a different body returns 422 `idempotency_key_reused`.
    - A missing `expected_revision` returns 428.
    - A rate-limit response is 429 with `Retry-After`.
    - The `duplicates[]` list in pending never includes the row itself.
    - A call with an invalid or missing token is logged with actor `unauthenticated` and no body fields.

18. **Flagged rows stay flagged across edits:** once a pending row is flagged, the flag persists when the submitter edits the row and `revision` increments. `flagged=0` keeps excluding it, and the human queue keeps owning it. If an edit should re-trigger bot review, the row is returned under a separate filter (e.g. `flagged=1&edited_since_flag=1`), never under `flagged=0`.
19. **Blind calibration in the admin UI (Phase 2):** during calibration the bot flags with `decision: human_review`, and its payload carries `eligible`, `wouldAutoPost`, and `eligibleExceptAllowlist`. The admin queue must not show those fields, or any `would_auto_post` decision, unless the product owner turns on "show eligibility" (bot setting `AUTO_POST_SHOW_ELIGIBLE`). A fallback flag after a refused publish uses `Idempotency-Key` `<publish key>:flag`; that is a new key, not a reuse.
20. **Open contract gaps for P1-API-1** (from the bots' follow-ups): pin the `evidence` shape and a size cap (page text ≤ 64k characters); key casing (the bots send camelCase); whether a missing `actor` is 400; and whether extra fields (`decision` on reject, `reasons` on flag) are listed or ignored.

**Not stored:** submitter IP or IP hash. The bots don't need it. Storing it would be a separate privacy decision for the product owner.
**Open, bot side:** hosted egress for organizer-page fetches (product-owner checklist D8). Without it, every URL-based criterion fails, so nothing auto-posts in production.

## D-2 (2026-12-04): Branch reconciliation order

**Status:** proposed by the Orchestrator, awaiting product-owner approval to push and open PRs.

- Merge `cursor/filter-ui-submit-defaults` (event detail #8, monthly themes gallery #6) into the default branch first. It merges with no conflicts, and `npm test` passes (46/46).
- Then merge `cursor/local-events`. Stacked on the first merge, it conflicts in two places, both trivial: `README.md` keeps both new sections, and `test/event-detail.test.js` keeps the `filter-ui` version, which is a strict superset (`public/lib/event-detail.js` is byte-identical on both branches). `npm test` then passes 65/65. The resolution goes on a new branch, `phase-0/P0-ORC-1-local-events`, cut from `origin/cursor/local-events`, so the `cursor/*` branch itself is not rewritten.
- Merging in the opposite order also works, but `cursor/local-events` alone conflicts with the default branch in `public/index.html`.
- **Bot hold withdrawn (2026-12-07).** The review bots were found never to have been deployed, so merging cannot break them. Their loader fix (`bots/lib-graph-fix`, which follows the real `public/lib` import graph and keeps local submissions in human review) is merged in boardpost-agents (PR #1, `26a2674`), so their first deploy is compatible. PRs 1 and 2 now need only QA review, green CI, and product-owner approval; PR 2 also needs the local-board decision.
- Open question for the product owner: PR #7 (`cursor/local-events`) was closed on 2026-11-25 as "on hold". The plan (2026-12-04) asks for it to be merged. Confirm that it should be merged now.
- No branch is deleted. `cursor/event-detail` and `cursor/monthly-themes` are fully contained in `cursor/filter-ui-submit-defaults`, and `cursor/scheduled-event-review-agents-2b44` is superseded by `boardpost-agents`. They are candidates for deletion only with explicit product-owner confirmation.

## D-1 (2026-12-04): Review bots gain three-way triage, including auto-post

**Decided by:** the product owner, 2026-12-04 (recorded in the studio `TEAMS.md`).

This extends the plan. Before this decision, `boardpost-review` only closed or labeled issues, and every publish needed a human `approved` label.

- A review worker in `boardpost-agents` sorts each submitted event into exactly one outcome:
  1. **Auto-reject:** spam, or not a cycling event (today's `auto_close` rules).
  2. **Human review:** plausible but not certain. Goes to the human queue with the bot's findings.
  3. **Auto-post:** meets every auto-post criterion. Published with no human step.
- The auto-post criteria are an explicit, testable checklist (`docs/auto-post-criteria.md` in `boardpost-agents`, owned by the bot team lead). Any failed or uncertain check means human review. **The default is human review, never auto-post.**
- **Auto-post is off until the product owner signs off on the criteria.** It ships behind a flag that defaults to off, or to a dry run that only reports what it would have posted.
- The deciding logic (inputs to outcome plus reasons) is deterministic and unit-tested. The LLM gathers evidence (page fetch, cycling or spam judgment). It is not the final gate.
- Validation and duplicate checks are imported from boardpost `public/lib`, never copied.
- The bots target the Phase 1 moderation API (P1-API-6). Auto-post needs more from it than the plan lists: bot identity on publish, and reasons recorded in the audit log. The bot team lead and the Orchestrator agree these requirements, and the API engineer folds them into the P1-API-1 contract. See D-3 once agreed.
- Bots are never deployed by agents. Deploys and Cursor-hosting changes go through the product owner.

**Affects:** P1-API-1, P1-API-6, P1-ORC-1, P2-API-3 (audit log), P2-ORC-1.

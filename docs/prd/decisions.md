# Decisions

Product and process decisions made after the plan (`boardpost-platform-plan.md`). Newest first. Architecture decisions go in `docs/adr/`; Stripe answers go in `stripe-questions.md`.

Format: **D-<n> (date): title.** Decision, who made it, consequences, and linked tasks.

---

## D-3 (2026-12-04): Moderation API requirements for bot auto-post (P1-API-1, P1-API-6)

**Status:** agreed between `bp-pm` and `bots-lead`. `bp-api` owns the contract shape and writes it into P1-API-1. `bots-lead` and `bp-qa` review the OpenAPI draft. Items 7 and 8 add scope beyond the plan and need product-owner confirmation.

1. **`GET /api/moderation/pending?board=&reviewed=0&limit=&cursor=`**: paged, oldest first. Each row has every event field (including `description`, `moreInfoUrl`, and `board`), `submitted_at`, `updated_at`, an integer `revision` that increments on every edit, any earlier bot findings, and server-computed `duplicates: [{id, status, match: "name"|"url"}]`. The duplicates come from `public/lib/duplicates.js` over published **and** pending rows. The bot never reimplements this.
2. **`POST /api/moderation/:id/publish`** and **`/reject`**: body `{outcome, reasons: [{code, detail}], criteria_version, evidence, expected_revision}`, header `Idempotency-Key`. Reject `reason_code` is one of `spam | not_cycling | invalid | duplicate`. The server:
   - re-runs `submissionIssues` and `findDuplicates` before publishing (422 / 409; the row stays pending);
   - returns 412 when `revision != expected_revision`;
   - replays the original response for a repeated `Idempotency-Key`;
   - allows only `pending → published` and `pending → rejected` (otherwise 409);
   - refuses publish (422) unless every recorded check passed.
3. **`POST /api/moderation/:id/review`** (new): the human-review path. It records `bot_outcome` (`human_review` or `would_auto_post` in dry run), `bot_reasons_json`, `bot_evidence_json`, `criteria_version`, and `reviewed_at`, with no status change. `reviewed=0` then excludes the row, so items do not loop. The Phase 2 admin queue shows these findings.
4. **Identity:** the actor is derived from the token server-side (`bot:boardpost-review`) and never taken from the body. New column `events.published_by` (`bot:boardpost-review` | `user:<id>` | `import`), so auto-posts can be filtered.
5. **Audit:** a `moderation_log` table in the Phase 1 migration, which P2-API-1 folds into `audit_log`. Columns: id, event_id, actor, action, outcome, reasons_json, criteria_version, idempotency_key, `lib_sha` (the boardpost `public/lib` commit the bot evaluated with), result status, request_id, created_at. Refused calls are logged too.
6. **Core kill switch:** Worker var `BOT_PUBLISH_ENABLED`, default `false` in every env. While it is false, a publish by a bot identity returns 403, even with a valid token. This is independent of the bot-side flag, and only the product owner changes it.
7. **Token scopes:** `MODERATION_TOKEN` (bot: read, review, reject, publish), plus a separate `MODERATION_ADMIN_TOKEN` held by the product owner for item 8. Per-token rate limit. *Needs product-owner confirmation.*
8. **Unpublish:** `POST /api/moderation/:id/unpublish` (`published → cancelled`, admin token only, logged), so a bad auto-post can be reverted with no git commit before Phase 2's admin UI exists. *Needs product-owner confirmation.*
9. **Until P1-API-6 exists:** the bots run behind a queue adapter (GitHub-issue backend plus an in-repo fake of this contract). On the issue flow, auto-post is **dry run only**. Real auto-post arrives only with P1-API-6, `BOT_PUBLISH_ENABLED=true`, and product-owner sign-off on `docs/auto-post-criteria.md`.

Open, bot side (tracked by `bots-lead`): hosted egress for registration-page fetches. Without it, every URL-based criterion fails, so nothing auto-posts in production.

## D-2 (2026-12-04): Branch reconciliation order

**Status:** proposed by the Orchestrator, awaiting product-owner approval to push and open PRs.

- Merge `cursor/filter-ui-submit-defaults` (event detail #8, monthly themes gallery #6) into the default branch first. It merges with no conflicts, and `npm test` passes (46/46).
- Then merge `cursor/local-events`. Stacked on the first merge, it conflicts in two places, both trivial: `README.md` keeps both new sections, and `test/event-detail.test.js` keeps the `filter-ui` version, which is a strict superset (`public/lib/event-detail.js` is byte-identical on both branches). `npm test` then passes 65/65. The resolution goes on a new branch, `phase-0/P0-ORC-1-local-events`, cut from `origin/cursor/local-events`, so the `cursor/*` branch itself is not rewritten.
- Merging in the opposite order also works, but `cursor/local-events` alone conflicts with the default branch in `public/index.html`.
- **Merge hold for the bots.** The deployed review bots download `public/lib` from the default branch at runtime, using a fixed file list. After PR 1, `validate-*.js` import `./event-detail.js`, which the bots do not fetch, so both bots fail on every submission. `boardpost-write` also always writes `public/data/events/`, so a local submission approved after PR 2 would land in the wrong file. Opening the PRs is harmless, because the bots read only the default branch. **Merging waits** until `bots-eng`'s fix (`bots/board-lib-imports`: dynamic import graph, new fields, and `collection` routing or hold) is reviewed and the product owner has redeployed both bots. Alternatively, the product owner may accept that the bots fail closed (nothing publishes and review stalls) until the redeploy.
- Open question for the product owner: PR #7 (`cursor/local-events`) was closed on 2026-11-25 as "on hold". The plan (2026-12-04) asks for it to be merged. Confirm that it should be merged now.
- No branch is deleted. `cursor/event-detail` and `cursor/monthly-themes` are fully contained in `cursor/filter-ui-submit-defaults`, and `cursor/scheduled-event-review-agents-2b44` is superseded by `boardpost-agents`. They are candidates for deletion only with explicit product-owner confirmation.

## D-1 (2026-12-04): Review bots gain three-way triage, including auto-post

**Decided by:** the product owner, 2026-12-04 (recorded in the studio `TEAMS.md`).

This extends the plan. Before this decision, `boardpost-review` only closed or labeled issues, and every publish needed a human `approved` label.

- A review worker in `boardpost-agents` sorts each submitted event into exactly one outcome:
  1. **Auto-reject:** spam, or not a cycling event (today's `auto_close` rules).
  2. **Human review:** plausible but not certain. Goes to the human queue with the bot's findings.
  3. **Auto-post:** meets every auto-post criterion. Published with no human step.
- The auto-post criteria are an explicit, testable checklist (`docs/auto-post-criteria.md` in `boardpost-agents`, owned by `bots-lead`). Any failed or uncertain check means human review. **The default is human review, never auto-post.**
- **Auto-post is off until the product owner signs off on the criteria.** It ships behind a flag that defaults to off, or to a dry run that only reports what it would have posted.
- The deciding logic (inputs to outcome plus reasons) is deterministic and unit-tested. The LLM gathers evidence (page fetch, cycling or spam judgment). It is not the final gate.
- Validation and duplicate checks are imported from boardpost `public/lib`, never copied.
- The bots target the Phase 1 moderation API (P1-API-6). Auto-post needs more from it than the plan lists: bot identity on publish, and reasons recorded in the audit log. `bots-lead` and `bp-pm` agree these requirements, and `bp-api` folds them into the P1-API-1 contract. See D-3 once agreed.
- Bots are never deployed by agents. Deploys and Cursor-hosting changes go through the product owner.

**Affects:** P1-API-1, P1-API-6, P1-ORC-1, P2-API-3 (audit log), P2-ORC-1.

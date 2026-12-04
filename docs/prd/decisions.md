# Decisions

Product and process decisions made after the plan (`boardpost-platform-plan.md`). Newest first. Architecture decisions go in `docs/adr/`; Stripe answers go in `stripe-questions.md`.

Format: **D-<n> (date): title.** Decision, who made it, consequences, and linked tasks.

---

## D-2 (2026-12-04): Branch reconciliation order

**Status:** proposed by the Orchestrator, awaiting product-owner approval to push and open PRs.

- Merge `cursor/filter-ui-submit-defaults` (event detail #8, monthly themes gallery #6) into the default branch first. It merges with no conflicts, and `npm test` passes (46/46).
- Then merge `cursor/local-events`. Stacked on the first merge, it conflicts in two places, both trivial: `README.md` keeps both new sections, and `test/event-detail.test.js` keeps the `filter-ui` version, which is a strict superset (`public/lib/event-detail.js` is byte-identical on both branches). `npm test` then passes 65/65. The resolution goes on a new branch, `phase-0/P0-ORC-1-local-events`, cut from `origin/cursor/local-events`, so the `cursor/*` branch itself is not rewritten.
- Merging in the opposite order also works, but `cursor/local-events` alone conflicts with the default branch in `public/index.html`.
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

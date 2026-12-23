# Environments

**Cloudflare account ID:** `544280793805d3d1d32ea52c61882d05`. Published here by the product owner's decision: Cloudflare does not treat account IDs as secrets. CI still reads it from the `CLOUDFLARE_ACCOUNT_ID` Actions secret so the workflow has no hard-coded account. **Domain:** `boardpost.app`, registered and served through Cloudflare.

Maps each environment to its hosting, data, and Stripe Sandbox. **Names and IDs only. Never put secret values here.** The product owner sets every Worker secret per environment (`wrangler secret` is not run by agents). The Orchestrator fills this in as P0-ORC-2 and P0-API-2 land.

| | local | staging | production |
| --- | --- | --- | --- |
| URL | `http://localhost:8787` (`npm run worker:dev`, site plus API); `http://localhost:3000` (`npm start`, static only) | `https://staging.boardpost.app` | `https://boardpost.app` |
| Worker name / `wrangler` env | `boardpost-dev` / top level (never deployed) | `boardpost-staging` / `staging` | `boardpost-production` / `production` |
| Submissions (Phase 0) | 503 without a local token | **503 by design**: no `GITHUB_TOKEN` (D20 b) until Phase 1 moves submissions to D1 | GitHub issues in `brennankreiman/boardpost` (as today) |
| Deploys | never deployed | CI on merge to `cursor/cycling-events-board-mvp` | CI manual promote |
| D1 database | `--local` | _TBD (Phase 1)_ | _TBD (Phase 1)_ |
| R2 bucket (`BACKUPS`) | `boardpost-backups-dev`, local only (`--local`) | `boardpost-backups-staging` | `boardpost-backups-production` |
| Turnstile site key | test key | _TBD (Phase 2)_ | _TBD (Phase 2)_ |
| Stripe | **dev Sandbox** | **staging Sandbox** | live (after P5-ORC-3 only) |
| Stripe Sandbox name / account ID | _TBD (P0-ORC-2)_ | _TBD (P0-ORC-2)_ | n/a until go-live |
| Secrets source | `.dev.vars` (filled by the product owner from `.dev.vars.example`) | Worker secrets, set by the product owner | Worker secrets, set by the product owner |

## Today (before cutover)

- Site: GitHub Pages, `https://brennankreiman.github.io/boardpost/`, from `.github/workflows/pages.yml`.
- Worker: `boardpost-submissions` at `https://boardpost-submissions.brennankreiman.workers.dev`.
- **Cutover (D-9, short window):** once production on `boardpost.app` is verified, Pages serves a redirect stub briefly, then `pages.yml` and the legacy `boardpost-submissions` Worker are retired. `https://boardpost.app` is the production Worker's only allowed origin (P0-API-4), and it is never added to the legacy Worker's.

## Secrets by environment (names only)

The product owner keeps the list of secret names per phase. Each name is set separately for staging and production.

| Secret | Needed from | local | staging | production |
| --- | --- | --- | --- | --- |
| `GITHUB_TOKEN` | today; retired in Phase 1 | `.dev.vars` | set | set |
| `MODERATION_TOKEN` | Phase 1 (P1-API-6) | | | |
| `MODERATION_ADMIN_TOKEN` | Phase 1 (P1-API-6, pending PO) | | | |
| `SESSION_SECRET` | Phase 2 | | | |
| `EMAIL_API_KEY` | Phase 2 | | | |
| `STRIPE_SECRET_KEY` | Phase 4 | dev Sandbox | staging Sandbox | live (P5-ORC-3) |
| `STRIPE_WEBHOOK_SECRET` | Phase 4 | dev Sandbox / CLI | staging Sandbox | live (P5-ORC-3) |
| `CLOUDFLARE_API_TOKEN` (GitHub Actions secret, not a Worker secret) | Phase 0 (P0-API-2) | n/a | CI | CI |

## Non-secret vars the product owner controls

| Var | Default | Meaning |
| --- | --- | --- |
| `BOT_PUBLISH_ENABLED` | `false` in every env | Core kill switch: while false, a bot-identity publish returns 403 (decisions.md D-3). Separate from the bots' own `AUTO_POST_MODE`. |

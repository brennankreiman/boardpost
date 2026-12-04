# Environments

Maps each environment to its hosting, data, and Stripe Sandbox. **Names and IDs only. Never put secret values here.** The product owner sets every Worker secret per environment (`wrangler secret` is not run by agents). The Orchestrator fills this in as P0-ORC-2 and P0-API-2 land.

| | local | staging | production |
| --- | --- | --- | --- |
| URL | `http://localhost:8787` (`npm run worker:dev`); `http://localhost:3000` (`npm start`, static only) | _TBD (P0-ORC-2)_ | _custom domain, TBD (P0-ORC-2)_ |
| Worker name / `wrangler` env | default | `staging` (P0-API-2) | `production` (P0-API-2) |
| Deploys | never deployed | CI on merge to `cursor/cycling-events-board-mvp` | CI manual promote |
| D1 database | `--local` | _TBD (Phase 1)_ | _TBD (Phase 1)_ |
| R2 bucket | local | _TBD (Phase 1)_ | _TBD (Phase 1)_ |
| Turnstile site key | test key | _TBD (Phase 2)_ | _TBD (Phase 2)_ |
| Stripe | **dev Sandbox** | **staging Sandbox** | live (after P5-ORC-3 only) |
| Stripe Sandbox name / account ID | _TBD (P0-ORC-2)_ | _TBD (P0-ORC-2)_ | n/a until go-live |
| Secrets source | `.dev.vars` (filled by the product owner from `.dev.vars.example`) | Worker secrets, set by the product owner | Worker secrets, set by the product owner |

## Today (before cutover)

- Site: GitHub Pages, `https://brennankreiman.github.io/boardpost/`, from `.github/workflows/pages.yml`.
- Worker: `boardpost-submissions` at `https://boardpost-submissions.brennankreiman.workers.dev`.
- Pages keeps redirecting to the new origin during cutover (P0-API-1). `pages.yml` is retired after cutover (P0-API-2).

## Secrets by environment (names only)

See the studio list in `jobs/boardpost/notes/secrets-needed.md`. Each name is set separately for staging and production.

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

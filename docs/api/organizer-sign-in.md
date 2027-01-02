# Organizer sign-in: setup and operations

Phase 3, slice 1. Organizers sign in with an emailed magic link. The code is in `worker/auth/` (links, sessions, limits, Turnstile) and `worker/email/` (sending). The routes and pages come in later PRs. This page covers config and what the PO sets up.

## Config

| Name | Kind | dev | staging | production |
|---|---|---|---|---|
| `EMAIL_MODE` | var | `capture` | `capture` | `send` |
| `EMAIL_PROVIDER` | var | `resend` | `resend` | `resend` |
| `EMAIL_API_KEY` | secret | not needed | not needed | the Resend API key |
| `TURNSTILE_SECRET` | secret | a Turnstile test secret (localhost only) | the widget's secret key | the widget's secret key |

- `EMAIL_MODE` has no default. Every scope in wrangler.jsonc, local dev included, sets it. If it's unset or blank, sending fails with `email_unconfigured` and the outbox route is a 404.
- **capture** writes each email to D1 `email_outbox` instead of sending it. QA reads it at `GET /api/admin/dev/outbox?to=<email>` (admin sign-in). Outside capture mode that route is a 404. Captured emails are deleted after 7 days.
- **send** sends through the provider. Only production uses it.
- **off** sends and writes nothing. This is the kill switch: sign-in then answers "can't send right now".
- The sender is `boardpost <login@boardpost.app>`. It's set in code because wrangler vars hold no email addresses. `EMAIL_FROM` can override it.

Everything fails closed. Without `EMAIL_API_KEY` in send mode, or without `TURNSTILE_SECRET`, sign-in is refused with a clear error, and nothing is half-sent. The two secrets aren't in `secrets.required`, so deploys don't wait on them before launch.

## PO setup (before sign-in launches)

1. Create the Resend account (free plan) and add `boardpost.app`. Add the DNS records Resend shows (SPF, DKIM and, if offered, return-path) in Cloudflare DNS, and wait for Resend to mark the domain verified.
2. Create a Resend API key with "sending access" only, then set it: `wrangler secret put EMAIL_API_KEY --env production`.
3. Create a Turnstile widget (Managed mode) for `boardpost.app` and `staging.boardpost.app`. The site key is public and goes in the page later. Set the secret key: `wrangler secret put TURNSTILE_SECRET --env production`, and the same for `--env staging`.

## Limits to know

- **Resend free plan:** 3,000 emails a month, capped at 100 a day. Staging and QA capture instead of sending, so they don't count. If production reaches the cap, sign-in answers "can't send sign-in emails right now, try again later", and the error is logged.
- **Hourly limits per address and IP:** 5 links an hour per email, 20 per IP, and 10 failed link uses per IP. These also stop anyone from using up the daily cap.
- **Links** work once and run out after 15 minutes. **Sessions** end after 30 days unused, or 90 days after sign-in.

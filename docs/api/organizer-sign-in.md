# Organizer sign-in: setup and operations

Phase 3, slice 1. Organizers sign in with an emailed magic link. The code is in `worker/auth/` (links, sessions, limits, Turnstile, the routes) and `worker/email/` (sending). The sign-in pages, including the confirm page at `/auth/verify`, come with the UI. This page covers the config, the routes, and what the PO sets up.

## Config

| Name | Kind | dev | staging | production |
|---|---|---|---|---|
| `DEPLOY_ENV` | var | `dev` | `staging` | `production` |
| `EMAIL_MODE` | var | `capture` | `capture` | `send` |
| `EMAIL_PROVIDER` | var | `resend` | `resend` | `resend` |
| `EMAIL_API_KEY` | secret | not needed | not needed | the Resend API key |
| `TURNSTILE_SITE_KEY` | var (public) | the test key, by default | the test key, by default | the widget's site key |
| `TURNSTILE_SECRET` | secret | the test secret, by default | the test secret, by default | the widget's secret key |

- **`DEPLOY_ENV`** must be exactly `dev`, `staging` or `production`. If it's missing, blank or anything else, it counts as production, the strictest setting.
- **Turnstile on dev and staging** uses Cloudflare's documented always-pass test keys by default: site key `1x00000000000000000000AA` and secret `1x0000000000000000000000000000000AA`. They're public test values, built into the code. A test widget hands out the token `XXXX.DUMMY.TOKEN.XXXX`, so scripts can sign in end to end. Staging emails are captured, never sent, so there's no one to protect there.
- **Turnstile on production** needs both real keys and refuses every documented test key. If a key is missing, sign-in answers 503 "isn't available right now".
- **`EMAIL_MODE`** has no default. Every scope in wrangler.jsonc, local dev included, sets it. If it's unset or blank, sending fails with `email_unconfigured`, and the outbox route is a 404.
  - **capture** writes each email to D1 `email_outbox` instead of sending it. QA reads it at `GET /api/admin/dev/outbox?to=<email>` (admin sign-in). Outside capture mode that route is a 404. Captured emails are deleted after 7 days.
  - **send** sends through the provider. Only production uses it.
  - **off** sends and writes nothing. This is the kill switch: sign-in then answers "isn't available right now".
- **The sender** is `boardpost <login@boardpost.app>`. It's set in code because wrangler vars hold no email addresses. `EMAIL_FROM` can override it.

Everything fails closed. Without its keys, sign-in is refused with a clear error, and nothing is half-sent. The secrets aren't in `secrets.required`, so deploys don't wait on them before launch.

## Routes

| Route | What it does |
|---|---|
| `GET /api/auth/config` | `{ turnstileSiteKey }` for the sign-in page |
| `POST /api/auth/start` | `{ email, turnstileToken }`. Emails a link to `/auth/verify#t=<token>` and answers 202 "check your email" in every case, so it never tells anyone which addresses have accounts. |
| `POST /api/auth/verify` | `{ token }`. Uses the link up and sets the `__Host-bp_session` cookie. |
| `POST /api/auth/logout` | Ends this browser's session and clears the cookie (204). |
| `POST /api/auth/logout-all` | Ends all of the signed-in user's sessions, on every device, and clears the cookie (204). Signed out, it ends nothing and still answers 204. |
| `GET /api/me` | `{ user, session, org }` when signed in, or 200 `{ "user": null }` when signed out (a dead cookie is cleared). `org` is null before applying, else `{ id, name, solo, role, status }`. |
| `GET /api/org` | The signed-in user's org application and where it stands, or `{ "org": null }`. The admin's reason shows for rejected and suspended orgs. |
| `POST /api/org/apply` | The apply form (slice 2). Creates the org with the user as owner (201), or re-applies after a rejection on the same org (200). 409 `already_member` while applied, approved or suspended. Turnstile action `apply`. |

- The link's token is in the URL fragment (`#t=`). Browsers never send the fragment to the server, so it doesn't appear in request logs.
- Opening the link shows the confirm page. Only its POST uses the token up, so a mail scanner that fetches the link spends nothing.
- POSTs must come from the site itself (same-origin) and be JSON. Cross-site forms get 403 or 415, and the cookie is SameSite=Lax.

### Signing in from a script on staging

1. `POST https://staging.boardpost.app/api/auth/start`, sending `Content-Type: application/json`, `Origin: https://staging.boardpost.app` and the body `{"email":"qa@example.com","turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}`.
2. Read the newest message at `GET /api/admin/dev/outbox?to=qa@example.com` (admin sign-in), and take the token after `#t=` in its text.
3. `POST /api/auth/verify` with the same headers and `{"token":"<token>"}`. The answer sets the session cookie.

## PO setup (before sign-in launches)

1. Create the Resend account (free plan) and add `boardpost.app`. Add the DNS records Resend shows (SPF, DKIM and, if offered, return-path) in Cloudflare DNS, and wait for Resend to mark the domain verified.
2. Create a Resend API key with "sending access" only, then set it: `wrangler secret put EMAIL_API_KEY --env production`.
3. Create a Turnstile widget (Managed mode) for `boardpost.app`.
   - Put its site key, which is public, in `env.production.vars.TURNSTILE_SITE_KEY` in wrangler.jsonc, through a PR.
   - Set the secret key with `wrangler secret put TURNSTILE_SECRET --env production`.
   - Staging needs neither.

## Limits to know

- **Resend free plan:** 3,000 emails a month, capped at 100 a day. Staging and QA capture instead of sending, so they don't count. If production reaches the cap, sign-in answers 503 "can't send sign-in emails right now, try again later", and the error is logged.
- **Burst limit:** 10 sign-in requests a minute per IP prefix (the `AUTH_RATE_LIMITER` binding).
- **Hourly limits,** kept in D1:
  - 5 links per email;
  - 20 per IP prefix;
  - 10 failed link uses per IP prefix.
  These also stop anyone from using up the daily cap.
- **Applications:** 5 per user per UTC day, also in D1. A form with mistakes doesn't count.
- **Links** work once and run out after 15 minutes. **Sessions** end after 30 days unused, or 90 days after sign-in.

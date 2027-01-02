# Moderation runbook: approving and rejecting submissions (Phase 1)

In Phase 1 the moderation API is the only way to publish a submitted event. The year files are frozen (since `0002`), so approving an event no longer means editing a file. Every new submission still opens a GitHub issue labeled `submission`. The issue shows the event's id (`evt-…`) and the two calls below.

Contract: `docs/api/openapi.yaml` (`/api/moderation/*`) and `docs/api/phase-1-contract.md`.

## Before the first use (once per environment)

1. **Set the admin token as a Worker secret.** The secret is named `MODERATION_ADMIN_TOKEN`, with one value per env (checklist A9). Use a long random value, for example from `openssl rand -hex 32`, and keep it in your password manager. Never commit it or paste it into an issue.

   ```sh
   npx wrangler secret put MODERATION_ADMIN_TOKEN --env staging
   npx wrangler secret put MODERATION_ADMIN_TOKEN --env production
   ```

   Use a different value per env. `MODERATION_TOKEN` (the review bot's token) is set the same way when the bot is deployed. Until a token is set, every moderation call answers 401.

## Shell setup (each session)

Read the token without echoing it or saving it to shell history:

```sh
read -rs BOARDPOST_ADMIN_TOKEN && export BOARDPOST_ADMIN_TOKEN
BASE=https://staging.boardpost.app        # or https://boardpost.app
```

## 1. List what is waiting

```sh
curl -s "$BASE/api/moderation/pending?limit=50" \
  -H "Authorization: Bearer $BOARDPOST_ADMIN_TOKEN"
```

- The response is `{"items": [...], "nextCursor": ...}`, oldest first.
- Each item has the event fields plus:
  - `id`
  - `revision`
  - `githubIssueNumber`
  - `flag`: the review bot's findings, if it flagged the event
  - `duplicates`: other live events on the same date. `match` is `name` or `url` for an exact match, or `near` for a hint only.
- If `nextCursor` is not `null`, there are more items. Repeat the call with `&cursor=<nextCursor>`.
- `flagged=1` lists only the events the bot sent to human review.

To see one event's id and revision quickly (needs `jq`):

```sh
curl -s "$BASE/api/moderation/pending?limit=200" -H "Authorization: Bearer $BOARDPOST_ADMIN_TOKEN" \
  | jq -r '.items[] | "\(.id)  rev \(.revision)  \(.eventDate)  \(.name)  issue #\(.githubIssueNumber)"'
```

## 2. Publish (approve) an event

Use the event's `id` and current `revision` from the list. `revision` is `1` for every event in Phase 1.

```sh
ID=evt-xxxxxxxx
curl -s -X POST "$BASE/api/moderation/$ID/publish" \
  -H "Authorization: Bearer $BOARDPOST_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: publish-$ID" \
  -d '{"actor":{"version":"po-curl"},"decision":"approve","expectedRevision":1}'
```

- **200** returns `{"event": {...}}` with `"status": "published"`. The event is now in `GET /api/events`, so it is on the board (within the 60-second cache). Close the GitHub issue by hand.
- **409 `duplicate`:** another live event has the same name or registration URL on that date (`error.detail.duplicates`). Reject one of them.
- **422 `invalid_submission`:** the stored event no longer passes validation (`error.detail.issues`).
- **409 `not_pending`:** the event was already published, rejected, or cancelled (`error.state`).

## 3. Reject an event

```sh
ID=evt-xxxxxxxx
curl -s -X POST "$BASE/api/moderation/$ID/reject" \
  -H "Authorization: Bearer $BOARDPOST_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: reject-$ID" \
  -d '{"actor":{"version":"po-curl"},"expectedRevision":1,"reasonCodes":["off_topic"],"publicSummary":"Not an event for this board."}'
```

- `reasonCodes` takes one or more of `spam`, `off_topic`, `profanity`, `inappropriate`, `duplicate`, `other`. With `other`, say why in `publicSummary`.
- `publicSummary` is 1 to 280 characters and is kept in the moderation log.
- A rejected event does not block the same event being submitted again.

## 4. Take a published event down (undo)

```sh
ID=evt-xxxxxxxx
curl -s -X POST "$BASE/api/moderation/$ID/unpublish" \
  -H "Authorization: Bearer $BOARDPOST_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: unpublish-$ID" \
  -d '{"actor":{"version":"po-curl"},"expectedRevision":1,"publicSummary":"Posted by mistake."}'
```

The event moves to `cancelled` and leaves `GET /api/events` and the board. There is no republish in Phase 1. If the event comes back, it is submitted again.

## 5. Restore from an R2 backup

Use this only if published events are lost or damaged in D1, for example after a bad migration or a mistaken bulk change. To take down or put back a single event, use sections 2 and 4.

`scripts/restore-from-r2.js` reads one nightly backup and compares it with the env's D1. By default it only prints what it would change. It writes only with `--write`. The backup holds only the events that were published on that night, so:

| The backup's event, in D1 now | What the restore does |
| --- | --- |
| missing | inserts it as `published` (`published_by` `admin:restore`, `published_at` the restore time) |
| `published`, same fields | nothing |
| `published`, different fields | sets the fields back to the backup's (revision + 1) |
| `pending` or `rejected` | nothing; reported as skipped |
| `cancelled` (taken down after the backup) | nothing; reported as skipped. Phase 1 has no republish (section 4), so if it should be public again it is submitted again |
| same date and name or URL as another live event | nothing; reported as skipped |

- **Rows not in the backup:** any row in D1 that isn't in the backup stays exactly as it is, whatever its status. That includes events published after the backup.
- **Never changed:** a restore never deletes a row, never changes a status, and never drops or alters a table.
- **Logging:** each restored row gets a `moderation_log` entry with actor `admin:restore`.
- **Safe to repeat:** running the same restore twice changes nothing the second time.

**Pick the backup.** In the Cloudflare dashboard, open R2, then `boardpost-backups-production` (or `-staging`), then `snapshots/`. Pick the last date from before the damage. Prefer a dated snapshot to `latest`, because `latest/` is rewritten at 03:17 UTC every night. If the published events were wiped, the next nightly run makes `latest/` empty too (see the nightly backup note below).

**If the backup fails the checks.** The script checks every event in the backup the same way the year-file import did: required fields, real dates, a known category, and no duplicates inside the backup. One invalid event stops the whole restore before D1 is even read, so nothing is written. It prints each problem with its file and event id. Try the next older dated snapshot. If every snapshot fails the same way, for example because a validation rule changed since the backup was made, stop and ask a developer. Don't edit the backup files in R2.

**Run it** from an up-to-date checkout of the default branch, after `npm install`, logged in with `npx wrangler login`:

1. **Rehearse on staging (optional).** This shows the output format:

   ```sh
   node scripts/restore-from-r2.js --snapshot 2027-03-10 --env staging --remote
   ```

2. **Dry run on production.** Read the whole output:

   ```sh
   node scripts/restore-from-r2.js --snapshot 2027-03-10 --env production --remote
   ```

   - It lists every insert (`+`), every row that would be set back (`~`, with the changed fields), and every skip (`!`, with the reason).
   - It also counts the rows it leaves alone.
   - If anything looks wrong, stop here. Nothing has been written.

3. **Write.**

   ```sh
   node scripts/restore-from-r2.js --snapshot 2027-03-10 --env production --remote --write
   ```

   - It prints the same diff, then asks you to type `production` to continue.
   - At the end it prints `Wrote N of N rows`. If a row changed between the dry run and the write, for example because someone took it down meanwhile, it is left alone and listed. Run the dry run again to see why.

4. **Check the board.** Open https://boardpost.app. Its cache can lag by a minute.

The script runs wrangler for you:

- `r2 object get` reads the backup.
- `d1 execute` reads the events and then applies the restore.

So your wrangler login needs read access to the bucket and write access to the database. Without `--remote` the script works on the local dev database and bucket (`wrangler dev --local`); that is how it is tested.

## 6. Admin area sign-in (Cloudflare Access)

The browser admin area (`/admin`, `/api/admin/*`) is signed in with Cloudflare Access, and the Worker verifies the Access token on every request (`worker/admin/access.js`). Until the env is set up, every admin path refuses every request.

1. **Access application:** in Zero Trust, create an Access application that covers `/admin*` **and** `/api/admin/*` on the env's host, with a policy that allows only your email (one-time PIN).
2. **Team domain and audience tag:** these are not secrets. They go in `wrangler.jsonc` as the env's `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the application's audience tag), through a normal PR.
3. **Optional email allowlist, as a secret:** `ADMIN_EMAILS` is a second check on top of the Access policy: a comma-separated list of emails allowed in the admin area. It is a **Worker secret, never a var**, because the repo is public. Set it per env:

   ```sh
   npx wrangler secret put ADMIN_EMAILS --env staging
   npx wrangler secret put ADMIN_EMAILS --env production
   ```

   Unset means no extra allowlist: anyone the Access policy lets in is an admin. To remove it later, run `npx wrangler secret delete ADMIN_EMAILS --env <env>`. Don't add `ADMIN_EMAILS` to `vars` in `wrangler.jsonc`: a var with the same name would clash with the secret, and `test/admin-auth.test.js` refuses it.

## Notes

- **Idempotency-Key:**
  - Sending the same call again with the same key and the same body returns the first answer. That makes retrying after a network error safe.
  - Sending a different body with a key already used returns 422 `idempotency_key_reused`. Pick a new key, for example `publish-$ID-2`.
  - A 401, 403, 404, 429, or 5xx answer is not remembered, so after fixing the cause you can retry with the same key.
- **Errors:** every error is `{"error": {"code", "message", ...}}`. A 429 carries `Retry-After` in seconds. The limit is 120 calls a minute per token.
- **Audit:** every call, including refused and unauthenticated ones, is written to the D1 table `moderation_log`.
- **Nightly backup:** at 03:17 UTC the Worker writes the published events to the env's R2 bucket (`BACKUPS`), as `snapshots/<date>/events/` and `latest/events/`, in the year-file format. `latest/` mirrors only what is published now: if nothing is published (for example, after unpublishing every event), that night's export writes an `index.json` with no years and deletes every `latest/events/<year>.json`. The dated snapshots are never deleted, so earlier exports stay available under `snapshots/`.
- **Bot publishing:** it stays off while the Worker var `BOT_PUBLISH_ENABLED` is `"false"` (the default in every env). The criteria registry also ships empty, so a bot publish is refused even with the switch on. Neither applies to the admin token.

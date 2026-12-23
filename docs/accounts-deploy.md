# Accounts: deploy handoff and go-live (ADR 0024)

Status: wired into the release pipeline (`deploy/cloudflare.config.ts`, `scripts/deploy.sh`,
`release.yml`), not released yet. The `RELAY` binding arrives with android-app's relay code.

## What the Worker needs

| Name | Kind | Value | Without it |
|---|---|---|---|
| `DB` | D1 | `trail-braking-trainer-accounts`, id in `deploy/cloudflare.config.ts` | account routes 404 |
| `SITE_ORIGIN` | text | `https://trail-braking-trainer.aru.sh` | account routes 404 |
| `ACCOUNTS_MODE` | value given at upload (declared as a secret, because that is how `cf` takes one; it is not secret) | the GitHub environment **variable** of the same name, in `preview` and `production`: `on` for v0.3.0 (`off` and `hidden` exist too) | the upload is refused |
| `RL_EMAIL` | rate limit | 5 per 60 s, namespace 1003 | no per-IP limit on sign-in mail |
| `RL_PAIR` | rate limit | 120 per 60 s, namespace 1004 (a phone polls once a second for up to 2 minutes) | no per-IP limit on pairing |
| `EMAIL_DAILY_CAP` | text, optional | total sign-in mails per 24 h | 200 |
| `MAILGUN_*` | secret | already declared for feedback | email sign-in answers 503 |
| `RELAY` | Durable Object, `bindings.durableObject({ worker: 'trail-braking-trainer-relay', exportName: 'Relay' })` | android-app's Worker (ADR 0021) | pairing works, the live link does not |
| cron | `triggers.scheduled({ schedule: '17 3 * * *' })` | daily, UTC. A version upload plus promote does **not** apply triggers: the approved job must deploy them and read them back | **no retention: idle accounts and expired rows are never deleted** |

## Pipeline rules
- Accounts need no secret of their own: sign-in mail uses the Mailgun secrets that feedback already has.
- Turn off automatic resource provisioning: the owner creates the database.
- One database. Production data changes only after approval (owner decision, 2026-12-22, ADR 0010):
  the preview job uploads the version and changes nothing else. The approved job verifies the signed release
  again and runs `deploy.sh --promote`: relay, migrations, cron, the public `workers.dev` route off,
  then traffic to the exact previewed version. Each step is confirmed before the next. An error
  says what may have changed, and which version Cloudflare reports as live.
- The approved job refuses when `ACCOUNTS_MODE` differs between the preview and production.
- A preview version is bound to the production database but can never query it: account routes answer
  only on `SITE_ORIGIN`. `gate.test.ts` checks every route with a database that fails on any use.
  Cron triggers are not deployed at preview.
- Migrations: `cf d1 migrations apply <database-id> --dir apps/api/migrations`, with the files shipped
  in the signed release. The previous version serves until promotion finishes, and a rollback runs old
  code on the new tables, so migrations only add things that old code can ignore.
- Rolling back to a release without accounts leaves the tables in place and clears the cron.
- Deploy the relay Worker before the main one, because the `RELAY` binding needs it to exist.
- Release previews cannot test sign-in: account routes answer only on `SITE_ORIGIN`.
- Confirm in the first preview that the external Durable Object binding does not suppress preview URLs.

## Owner checklist, in order
1. **Database:** the GitHub deploy token needs Account > D1 > Edit. (The database exists since 2026-12-23.)
2. **Analytics:** nothing to set up. The Worker keeps the script off `/account*` and `/pair*` (ADR 0024).
3. **Release v0.3.0** (owner decision, 2026-12-23: one release with history, accounts, the relay and the
   Android app, no staged releases). It ships with `ACCOUNTS_MODE=on` and the Sign in link public, so
   steps 1-2 and the deploy wiring above (bindings, relay, migrations, cron) must be done before
   approving it.
4. **Check right after approval, before announcing:** run the list below on the live site. Accounts are
   already public during these checks.

## If something is wrong
- **Only accounts are broken: turn them off.** Set the variable `ACCOUNTS_MODE` to `off` in the GitHub
  environment `production`, then run Actions > Rollback with the **current** tag and approve it. The
  same signed release is uploaded again with accounts off; set `on` and repeat to turn them back on. Meanwhile:
  - `/account` says accounts aren't available. The Sign in link stays on other pages until a visitor opens
    `/account`, because ordinary pages never ask the server.
  - Sessions and data are kept: people are signed in again afterwards, unless their 30 days ran out.
  - No new phone can pair, and live phone links end within the relay's lease (10 minutes, ADR 0021).
  - The daily clean-up keeps running. Account deletion is off too, so handle requests sent to
    `tbt-admin@aru.sh` by hand.
- **Rollback never touches the relay Worker** once releases have one. If an older release needs its own relay,
  run `scripts/deploy.sh --relay` with that release's bundle first.
- **More than accounts is broken:** roll back to v0.2.1. The account data stays in the database, but
  people can no longer reach the page that deletes it, so handle requests sent to `tbt-admin@aru.sh` by
  hand. The cron is cleared, so **retention stops** until a release with accounts is back.
- **Sign-in mail stops** (Mailgun trouble, or the daily cap is used up): no new link can be sent, and the email link
  is the only way in. Links already sent still work. People already signed in are not affected. Raise `EMAIL_DAILY_CAP` if it is
  real demand.

## Checks after approval (record them in `docs/validation-log.md`)
- Email link: arrives, not in spam, opens on a phone and on the PC.
- Pair a real phone; the number matches; Unpair cuts it off.
- `/account`, `/account/email` and `/pair` load without the Web Analytics script; `/train` still has it.
- Delete the account, then sign in again: it starts empty.
- The day after: the cron trigger exists and ran without an error.

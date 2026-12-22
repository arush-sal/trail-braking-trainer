# Accounts: deploy handoff and go-live (ADR 0024)

Status: nothing here is deployed. The deploy wiring belongs to the release pipeline
(`deploy/`, `scripts/deploy.sh`, `release.yml`, ADR 0020). Accounts code merges after the v0.2.0 tag.

## What the Worker needs

| Name | Kind | Value | Without it |
|---|---|---|---|
| `DB` | D1, `bindings.d1({ id })` | the owner's database | account routes 404 |
| `SITE_ORIGIN` | text | `https://trail-braking-trainer.aru.sh` | account routes 404 |
| `ACCOUNTS_MODE` | text | `off`, `hidden` or `on`; start at `off` | `off` |
| `RL_EMAIL` | rate limit | 5 per 60 s, new namespace id | no per-IP limit on sign-in mail |
| `RL_PAIR` | rate limit | 120 per 60 s, new namespace id (a phone polls once a second for up to 2 minutes) | no per-IP limit on pairing |
| `EMAIL_DAILY_CAP` | text, optional | total sign-in mails per 24 h | 200 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secret | from the owner's Google client | "Continue with Google" ends in an error |
| `MAILGUN_*` | secret | already declared for feedback | email sign-in answers 503 |
| `RELAY` | Durable Object, `bindings.durableObject({ worker: 'trail-braking-trainer-relay', exportName: 'Relay' })` | android-app's Worker (ADR 0021) | pairing works, the live link does not |
| cron | `triggers.scheduled({ schedule: '17 3 * * *' })` | daily, UTC. A version upload plus promote does **not** apply triggers: the approved job must deploy them and read them back | **no retention: idle accounts and expired rows are never deleted** |

Never set `GOOGLE_AUTH_URL`, `GOOGLE_TOKEN_URL` or `GOOGLE_JWKS_URL` in production. They exist for
tests, and point sign-in at another identity provider.

## Pipeline rules
- `cf` refuses an upload when a declared secret is missing. Declare the Google secrets in the config,
  in deploy.sh's `secrets_file()` list and in the release and rollback job env in one change, after
  the owner has stored them in both GitHub environments.
- Turn off automatic resource provisioning: the owner creates the database.
- One database. Production data changes only after approval (owner decision, 2026-12-22, ADR 0010):
  the preview job uploads the version and runs no migrations. The approved job, in order, deploys the
  relay, applies the migrations, promotes the exact previewed version, deploys the triggers, and reads
  them back.
- A preview version is bound to the production database but can never query it: account routes answer
  only on `SITE_ORIGIN`. `gate.test.ts` checks every route with a database that fails on any use.
  Cron triggers are not deployed at preview.
- Migrations: `cf d1 migrations apply <database-id> --dir apps/api/migrations`, with the files shipped
  in the signed release. The previous version serves until promotion finishes, and a rollback runs old
  code on the new tables, so migrations only add things that old code can ignore.
- Rolling back to a release without accounts leaves the tables in place, and drops the cron.
- Deploy the relay Worker before the main one, because the `RELAY` binding needs it to exist.
- Release previews cannot test sign-in: account routes answer only on `SITE_ORIGIN`.
- Confirm in the first preview that the external Durable Object binding does not suppress preview URLs.

## Owner checklist, in order
1. **Google:** in Google Cloud Console, set up the consent screen (External; scopes `openid` and `email`
   only; privacy link `https://trail-braking-trainer.aru.sh/privacy`), then create an OAuth client of type
   Web application with this exact redirect URI:
   `https://trail-braking-trainer.aru.sh/api/auth/google/callback`. Publish the app; in Testing, only
   listed test users can sign in.
2. **Secrets:** store the client id and secret as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the GitHub
   `preview` and `production` environments.
3. **Database:** create a D1 database named `trail-braking-trainer-accounts`, and pass on its id.
   The deploy token needs Account > D1 > Edit.
4. **Analytics:** in Cloudflare Web Analytics, open Manage site > Advanced options > Add rule, and exclude
   `/account*` and `/pair*`.
5. **First release with accounts:** approve it with `ACCOUNTS_MODE=off`. Check that the site and feedback
   still work.
6. **Hidden:** release with `ACCOUNTS_MODE=hidden`. Open `/account` yourself and run the checks below.
7. **Public:** release with `ACCOUNTS_MODE=on` and `ACCOUNTS_PUBLIC = true`
   (`apps/web/src/features/account/client.ts`, the Sign in link). To switch accounts off again, release with `off`: sign-in
   and pairing stop, the data stays, and training is unaffected.

## Checks while hidden (record them in `docs/validation-log.md`)
- Email link: arrives, not in spam, opens on a phone and on the PC.
- Google: a Gmail account, and one account on another domain (it must ask for an email confirmation).
- Passkey: add, sign out, sign in, remove; on a real device.
- Pair a real phone; the number matches; Unpair cuts it off.
- Delete the account, then sign in again: it starts empty.
- The day after: the cron trigger exists and ran without an error.

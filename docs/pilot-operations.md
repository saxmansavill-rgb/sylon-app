# Sylon v1.1 pilot operations

The release runs on loopback in demo mode by default. Pilot mode requires an
operator-managed account registry and one private data volume. A code release
does not provision a public host or connect a live WhatsApp number.

## Hosting, staging, monitoring and backups

| | Production | Staging |
| --- | --- | --- |
| Render service | `sylon-pilot`, Free, deploys `main` by itself once its checks pass (Auto-Deploy, seen on in December 2026), so anything merged goes live; do not press Manual Deploy as well | `sylon-staging`, Free, deploys the `staging` branch on each commit |
| Database | the platform Supabase project, namespace from `SYLON_DATABASE_NAMESPACE` | the shared test Supabase project `test-project-sylon`, namespace `staging`, login `sylon_staging` |
| Files | the platform file bucket | bucket `sylon-staging-files` in the same test project, its own secret key |
| Backups | Backblaze B2 production bucket and key | B2 staging bucket and its own key; `SYLON_BACKUP_NAMESPACES=staging` |
| `SYLON_ENVIRONMENT` | `production` | `staging` |

Staging holds fictional data only and has its own Render service, keys, tokens, file bucket and backup bucket. To
stay on free plans it shares one Supabase database with the test project, so:

- it keeps its rows under namespace `staging`, and its backups cover that namespace only
  (`SYLON_BACKUP_NAMESPACES`, a comma list);
- it signs in as `sylon_staging`, which switches to the non-login role `sylon_owner` that owns the `sylon_private`
  schema; `postgres` is a member of `sylon_owner`, so its access is unchanged. `sylon_owner` also holds
  `pg_signal_backend`, so a new deploy can end the previous instance's database session and take over the lease;
  without it, every staging deploy after the first fails;
- a staging restore replaces namespace `staging` only, and needs the staging service suspended.

Both services trust Supabase's root certificate through the secret file `supabase-ca.pem`, with
`NODE_EXTRA_CA_CERTS=/etc/secrets/supabase-ca.pem`. Locally, the same public certificate is in the git-ignored
`.env.supabase-ca.pem`, and `.env.staging` points `NODE_EXTRA_CA_CERTS` at it. The Sentry and Backblaze accounts
are in their US regions: Sentry gets scrubbed error reports only, and Backblaze gets encrypted archives only (see
below).

Staging's settings live in Render and in the git-ignored `.env.staging` at the repository root, which the scripts
below read with `node --env-file=.env.staging`. Changes go to staging first: push to `staging`, wait for the
deploy, check `/health`, sign in and open a record and a photo. Then deploy production as in
[Deploying a later backend version](connected-pilot.md#deploying-a-later-backend-version).

Both services stay on Render Free by the owner's decision. A Free service sleeps after 15 minutes without
requests, and the next request waits while it wakes (17 seconds when measured, up to a minute). The app's
connection check allows 65 seconds. All Free services in the Render workspace share 750 running hours a month,
and Render suspends all of them until the next month if those run out. Production uses about 370 hours from the
uptime checks alone, plus the hours agents keep it awake, so suspend staging (Settings → Suspend) when no change
is being tested, and check the hours under Billing in the middle of each month. Desktop apps keep production
awake while they run outside each agent's quiet hours (default 21:00–07:00); see [desktop notifications](notifications.md).

### Health

`GET /health` answers `200 {"status":"ok","version":"…","environment":"…"}` when the backend is serving and its
database answers within 5 seconds. Otherwise it answers `503` with `draining` or `database unavailable`. It shows
no workspace, account or setting. Render's own health check stays on `/api/server`.

### Error monitoring and alerts (Sentry)

Set `SENTRY_DSN` (the `sylon` project's client key) and `SYLON_ENVIRONMENT` on each service. Without a DSN
nothing is sent.

- **Server:** crashes, failed starts and unexpected request errors (not ordinary 4xx answers).
- **App:** page errors in the browser, and in the desktop app when it uses the hosted service, from signed-in
  users only. They go to
  `POST /api/client-errors` on the Sylon server, which forwards them. The DSN never reaches the browser, and the
  content security policy needs no new address.
- **What is sent:** the error type, message and stack frames, the route or page section, the app version and the
  environment. Email addresses, ids, long tokens and phone numbers are replaced before sending. Request bodies,
  headers, cookies, records and chat text are never sent.
- **Volume:** at most 30 reports a minute, and the same error once per 10 minutes.
- **Uptime:** a Sentry uptime monitor checks production `/health` every 30 minutes, waiting up to 30 seconds
  because each check may wake the service. It emails the owner after three failed checks in a row. (Until this
  version reaches production it checks `/api/server`; switch it to `/health` after that deploy.)
- **Backups:** the nightly backup checks in to the Sentry Crons monitor `nightly-backup` (production only). A night
  without a successful check-in by 01:00 UTC, or a failed run, raises an alert.

### A full team database

A full Supabase project is read-only. A team that already has records still opens after a restart: people can read
them, and every save is refused with "The database is not accepting changes". The server takes the same writer lease
as usual, so two servers never both own the writes. The agency owner frees space in Supabase; saving then returns
without a restart.

It does not open if this release upgrades the database layout and the upgrade has not reached that database yet.
Free the space first. Tested with PostgreSQL's `default_transaction_read_only`, not against a full Supabase project.

### Backups

**What and when.** Every night between 00:00 and 04:00 UTC (02:00–06:00 in South Africa) the production server
backs up in a separate process, as soon as it is awake. The uptime check wakes it at least every 30 minutes. The
backup covers:

- every row of `sylon_private` in the platform database;
- each connected team database, for that team's rows only;
- each new photo and PDF in the platform file bucket.

If the last finished backup is over 30 hours old (for example after downtime), it runs at once. A failed run is
retried two hours later, when the server is next awake. Staging backs up only while it is running.

**Where.** Each run writes these to the backup bucket, under `backups/<id>/`, where `<id>` is the start time
(such as `2026-12-10T00-00-05Z`):

- `platform.sylonbk`;
- `team-<workspaceId>.sylonbk`;
- `manifest.json`, written last, with the row counts, checksums and the file list.

Files are copied once to `files/<path>` and kept while any kept run lists them.

Photos and PDFs held inside a database (every team database, and the platform's when there is no file bucket) are
not in the archive. Each is stored once, sealed, as `blobs/<key fingerprint>/<year-month>/<sha256>`, and later
nights name it again instead of sending it. Each month starts a fresh copy, so one damaged object affects at most
that month's runs, and a new encryption key uploads everything again. An object is deleted only once no kept run
names it. **Do not delete from `blobs/` by hand, and give the bucket no rule that expires objects by age:** one object
serves many runs. Do not start a manual backup while the nightly one is running.

Runs made before this change still restore. A version without it cannot restore a run made with it (it stops with
"Unknown archive format" and changes nothing), so roll forward before restoring.

**Encryption.** Archives and files are sealed with AES-256-GCM under a key derived from
`SYLON_BACKUP_ENCRYPTION_KEY`. The bucket also encrypts at rest. The manifest holds no personal data. Keep the
encryption key in the owner's password manager: **without it the backups cannot be read.** After changing the key,
keep the old one for 30 days, because older runs still need it.

**How long.** Runs older than 30 days are deleted, but the newest three always stay. Set `SYLON_BACKUP_KEEP_DAYS`
(7–365) to change this.

**Settings.** These go on each Render service. Locally they go in `.env.staging`, or in an env file for production
that is kept off shared machines.

| Setting | Value |
| --- | --- |
| `SYLON_BACKUP_ENDPOINT` | `https://s3.<region>.backblazeb2.com` (the bucket's endpoint) |
| `SYLON_BACKUP_BUCKET` | the private bucket for this environment |
| `SYLON_BACKUP_KEY_ID`, `SYLON_BACKUP_SECRET` | an application key limited to that bucket, read and write |
| `SYLON_BACKUP_ENCRYPTION_KEY` | 32 random bytes, base64url; one per environment |
| `SYLON_BACKUP_SCHEDULE` | `off` stops the nightly run (manual runs still work) |

Team databases are found through the platform registry, so the backup also needs `DATABASE_URL`,
`SYLON_SECRET_KEY` and the file storage settings the server already has.

**Run one now:** `node --env-file=.env.staging scripts/backup.mjs`. Add `--check-in` to report the run to the Sentry
Crons monitor as well.

### Restoring

Restores run from a computer with the environment's settings in an env file. Nothing changes without `--yes`.

1. List the backups and choose a run:
   `node --env-file=.env.staging scripts/restore-backup.mjs`
2. Compare it with the database:
   `node --env-file=.env.staging scripts/restore-backup.mjs <id>`
   This shows the current and backed-up row counts for each table.
3. **Suspend the Render service** (Settings → Suspend). A restore refuses to run while a Sylon server holds the
   database.
4. Restore the platform database:
   `node --env-file=.env.staging scripts/restore-backup.mjs <id> --yes`
   - All rows of the backup's namespaces are replaced in one transaction.
   - The new counts are checked against the manifest before it commits. If they differ, nothing changes.
   - Photos are fetched from `blobs/` and checked against their checksums. One missing or damaged stops the whole
     restore with nothing changed; choose an earlier run, preferably from another month.
   - An empty new database gets its schema first. To restore into a different database, add
     `--to-env NAME` with that database's URL in environment variable `NAME`.
5. Restore each team that needs it:
   `… <id> --database team-<workspaceId> --yes`
   The team's database URL comes from the platform registry, unless you add `--to-env NAME`.
6. Copy back any photos and PDFs that are missing from the bucket:
   `… <id> --files --yes`
7. Resume the service. Then sign in, open a record, a photo and a PDF, and check `/health`.
8. Reapply any account revocations, account deletions and agency closures made after the backup, before agents use
   the restored workspace: a restored platform database brings them back.

Rehearse a restore on staging after any change to storage, and at least once a year (the restore drill). Record
the date and backup id in the change log.

## WhatsApp setup and coverage

- Use a Meta test number, then a dedicated work number. The operator supplies
  a unique phone-number ID, signature secret, verification token and optional
  send credentials. The agent confirms dedicated use and reads the notice in
  **Conversations → WhatsApp setup**. A newly received signed event is the inbox
  check. Disconnect stops intake and outbound sends. Reconnecting requires a
  fresh check. Existing inbox history is kept until it is excluded or deleted.
- Start with manual review. An agent can open the chat in WhatsApp, or take it
  over and send through the connected business number within the provider's
  reply window. The activity log distinguishes provider acceptance, delivery,
  failure and an unconfirmed send. Review unconfirmed sends on the phone.
- Automatic coverage requires server enablement and agent opt-in after an
  inbound test. Pilot automatic replies use verified listing rules for
  availability, asking price and location. Uncertain questions and requests
  about documents, payments, offers or negotiations go to the agent.
- Pilot with new enquiries. Attachments are flagged for review in WhatsApp.
  Confirm any existing-number coexistence eligibility with Meta before moving
  a number. Mixed personal and work numbers are outside this pilot.
  [Meta Cloud API](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api)
  [Meta Business App onboarding](https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users)

## Data and privacy checklist

The application and its host receive workspace records, photos and inbound work
messages. Meta receives business messaging payloads and publishes delivery
outcomes. When configured, the model provider receives limited relevant excerpts
from chats approved for AI, listing facts needed for the answer and the agent's
question. Provider credentials stay server-side. Review hosting and model terms,
the lawful purpose, notices, retention, and backup expiry with the pilot's
responsible party before processing live personal information. Relevant statutory
requirements include POPIA sections 13, 14, 18, 19 and 21.
[South African Government POPIA text](https://www.gov.za/sites/default/files/gcis_document/201409/3706726-11act4of2013protectionofpersonalinforcorrect.pdf)

- **Remove AI access** pauses Sylon and keeps the agent's work transcript.
  **Exclude chat** clears the chat's stored text, drafts and related activity.
  Sylon keeps the sender identifier needed to reject future messages from that
  number. An explicit Include action restarts intake for future work messages.
- **Hosted teams** close their own agency (Agency settings, **Close this agency**, owner only) and delete their own
  account (Preferences, **Delete my account**). See [leaving.md](leaving.md). When someone emails a deletion request,
  check who they are and ask them to use these. Agency records are in the agency's own database, which Sylon never
  deletes; the agency removes them by deleting its Supabase project.
- **The older file-based pilot only:** to delete a workspace, revoke its account first, remove the Meta connection
  from the operator configuration and stop the server. Set `SYLON_DATA_DIR` to
  the correct private volume. Run
  `node scripts/delete-pilot-workspace.mjs <workspaceId> --offline-confirm`.
  The command removes the workspace files and strips the revoked account down
  to an identifier and revocation record. Handle earlier exports, backups and
  provider-held copies under the approved retention policy.
- Record who handles revocation, deletion, backups and agent queries. Use
  fictional workspaces for staging checks. Live policy approval is tracked in #33.

## Calendar and listing integrations

The calendar file is a one-way export. Google Calendar, Outlook and Apple
Calendar on Mac can import iCalendar files. Changing or cancelling an event
inside Sylon does not change an imported copy. Confirm mobile import behavior
on the agent's calendar app before the pilot and ask whether the pilot needs
ongoing sync. [Google Calendar import](https://support.google.com/calendar/answer/37118)
[Outlook import](https://support.microsoft.com/en-us/outlook/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web)
[Apple Calendar import](https://support.apple.com/en-gb/guide/calendar/icl1023/mac)

Keep manual listing entry and the saved Property24 link. Public Property24 terms
restrict automated copying and reuse of its content. A future import should use
a permitted agency feed or written partner agreement and confirm photo rights.
Use a single consented listing for an initial field-mapping proof.
[Property24 terms](https://www.property24.com/terms-and-conditions)

## Model benchmark and pilot checks

Run the same fictional cases for weekend recap, commitments, unanswered
enquiries, an unknown contact, missing context and an unrelated question.
Grade grounded answers, source links and abstention first. Use the per-workspace
usage endpoint to record tokens, and measure latency and cost with the
operator-approved provider and model. Keep draft review as the starting mode.
The release tests use fictional data and simulated provider traffic.

Check sign-in expiry, an inbox reconnect, chat takeover, Agenda and the CSV
download on iPhone Safari and Android Chrome. Have pilot agents use sample
weekend activity to find the first handoff they need to act on.

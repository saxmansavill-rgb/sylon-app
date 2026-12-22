# Connected Sylon pilot

Sylon 2.1 adds a direct-download desktop installer and a shared HTTPS service.
The operator provisions the platform once. A team owner then creates a verified
account, connects a free Supabase database, names the team and invites members.
Members sign in and join; they do not enter database passwords. AI is optional:
in **Configure your AI** the owner or an admin can add one OpenAI API key for
the whole team (browser included), or each desktop can connect its own LM
Studio model. See [API-key AI](hosted-ai.md), [local AI](local-ai.md) and
[team onboarding](team-onboarding.md).

## One-time platform setup

1. Use a dedicated free Supabase project for the platform identity registry.
   Keep Data API disabled. Copy its **Session pooler** PostgreSQL connection URL
   on port **5432**, with the database password substituted and URL-encoded.
   Do not use port 6543, a publishable/anon key or a service-role client key.
2. Connect the private Sylon repository to Render with access only to that repo.
   Create the service from `render.yaml`, choose **Free**, and supply the
   PostgreSQL URL as the secret `DATABASE_URL`. The blueprint generates separate
   operator and encryption secrets. Keep these stable across redeploys; changing
   the encryption secret makes saved team database connections unreadable.
3. The Docker runtime uses Node 24. `RENDER_EXTERNAL_URL` supplies the exact HTTPS
   origin at first boot, which enables secure cookies and strict Host/Origin
   checks. Other hosts must set `SYLON_PUBLIC_ORIGIN` explicitly.
4. Configure the Gmail HTTPS sender and optional Google sign-in using the
   onboarding runbook. Render Free blocks SMTP ports 465/587: an app password
   alone will not make SMTP work there. OAuth refresh credentials stay in
   Render secrets. Do not put them in this repository, installer or browser.
5. Verify `/api/server` reports `mode: pilot`, `storage: postgres` and
   `features.managedOnboarding: true`. Then verify `/api/auth/config` reports at
   least one usable account-creation method before building an agent installer.
6. On an isolated fictional team, verify account registration, resumable owner
   setup, a member invitation, two sessions seeing the same edit, permissioned
   PDF/photo download and persistence across a backend restart.

The platform registry and team records use private PostgreSQL schemas with RLS
enabled and public access revoked. Team credentials are encrypted in the
platform registry. Domain records and media go to the team's connected database.
No existing local Mac workspace is uploaded automatically.

## Free-pilot limits

Render Free sleeps after 15 minutes without traffic and can take about a minute to wake. The app's connection
check allows 65 seconds and provides cancellation and retry. Free running hours are shared and capped; see
[pilot operations](pilot-operations.md#hosting-staging-monitoring-and-backups). Render's filesystem is ephemeral; Sylon stores account records,
workspace records, photos and PDFs in PostgreSQL instead. Each record is its
own row (`sylon_private.records`, with one small settings row per store in
`sylon_private.store_meta`), so a team's workspace has no overall size cap.
Individual photos are limited to 5 MiB and PDFs to 2 MiB. The free Supabase
project's total database allowance still applies.

The first start after updating from 2.4 or earlier converts each saved store (one row
in `sylon_private.state`) into records, checks the record counts match, and
leaves the old row untouched as a backup. The old rows of the accounts are erased the first time someone deletes
their account or closes an agency. Schema changes are versioned files in
`src/migrations/` and run on start; applied ones are listed in
`sylon_private.migrations`. Rolling back to 2.4 after conversion would show the
pre-conversion data, and changes made while rolled back would not carry forward. Keep only fictional
or explicitly approved pilot data and maintain a separate restricted backup.

## Photos and PDFs in Supabase Storage

Without file storage, photos and PDFs are rows in `sylon_private.blobs` and count toward the
database allowance. To keep them in a private Supabase Storage bucket instead:

1. In the platform Supabase project, open **Project Settings → API Keys** and copy a **secret** key (or the
   legacy `service_role` key). It bypasses row-level security, so it goes only into Render secrets: never
   into this repository, an installer, a browser or a chat.
2. In Render, set the secrets `SYLON_FILE_STORAGE_URL` (the project URL, `https://PROJECT.supabase.co`) and
   `SYLON_FILE_STORAGE_KEY`. `SYLON_FILE_STORAGE_BUCKET` defaults to `sylon-files`. The server creates the
   bucket as private on first start and refuses to start if it is public.
   Each agency may attach 300 MB of files to contacts, listings, people and the agency (deal PDFs are not counted).
   Managers are warned at 80%. Set `SYLON_AGENCY_FILE_SPACE_MB` to change the total.
3. Redeploy. New photos and PDFs go to the bucket. For a photo, the server checks the person may see it, then
   redirects to a signed link that works for one hour. PDFs (2 MiB at most) are still sent by the server, so
   the download keeps its safe headers and works in the desktop app. Files saved earlier keep working from
   the database.
4. To move the earlier files, run `node --env-file=.env scripts/move-files-to-storage.mjs` on a computer whose
   `.env` has the same `DATABASE_URL`, `SYLON_DATABASE_NAMESPACE` and the two storage values. It copies and
   checks each file and prints the counts; the database copies are kept. Once the counts match, run it again
   with `--delete-copied` to free the database space. The server can keep running meanwhile.

Teams that connected their own database keep their files in that database.

The pilot deliberately runs **one writer backend instance**. A dedicated session
advisory lock prevents cached stores from silently competing. Database TLS is
verified. Arbitrary connection-string certificate-file options and transaction
pooler URLs are refused. User-owned Supabase values are bounded before being
loaded into the shared backend.

If the provider requires an additional root certificate, the operator can add
the provider's verified public CA as a Render secret file and point Node's
`NODE_EXTRA_CA_CERTS` at that file before startup. Keep certificate verification
enabled; team connection URLs cannot supply certificate paths or TLS overrides.

## Deploying a later backend version

In Render, Auto-Deploy is on for `sylon-pilot` (seen in December 2026), whatever
`render.yaml` says: once the checks on `main` pass, Render builds and deploys it.
Merge to `main` only what may go live, and do not also press Manual Deploy, which
deploys the same version twice. The new instance takes over the databases from the
one it replaces, so expect a short gap in which `/health` can answer `503`. Then
check that `/health` shows the new version, sign in, and open a record and a photo.

Never add a second active writer or end a live database lease by hand. The steps
below are for a planned handover, or when the new instance cannot take over.

1. Finish tests/review, push the chosen commit, and trigger its manual Render
   deploy. Wait until the replacement image has built and its log says it is
   waiting for the previous backend to drain. Startup lease waiting is capped at
   three minutes; ordinary team connection checks do not wait for another writer.
2. From a trusted operator shell, set `SYLON_PUBLIC_ORIGIN` and
   `SYLON_PILOT_ADMIN_TOKEN` in the environment, then run
   `node scripts/drain-backend.mjs`. Never paste the operator token into a public
   URL or chat. The old instance rejects new work, waits for in-flight writes and
   background replies, and releases leases only after they complete.
3. Verify the new deployment becomes healthy, sign in and open a saved record
   and attachment. The old instance remains drained and unhealthy until Render
   replaces it; it does not restart and fight for the lease.
4. If draining reports work still running, let it finish and retry the operator
   handoff. Do not force-release locks. If the replacement fails, restart the last
   tested deployment after its process is stopped, then verify recovery before
   reopening the pilot. Rehearse this procedure on staging before real agent data.

## Direct-download installers

Set `SYLON_SERVICE_ORIGIN` to the verified public service URL and run
`npm run desktop:agent` on the target build OS. The packaging script validates
the service and account setup first, then embeds only its **public HTTPS URL**.
A fresh install opens account creation/sign-in directly. Existing local records
stay on the machine until the user explicitly chooses an online workspace.

Mac pilot downloads are DMGs with the Sylon app and Applications shortcut.
They are ad-hoc signed, not Developer ID signed/notarized, and may show macOS
security prompts after downloading. The App Store is not required. Windows uses
a per-user NSIS installer and keeps application data on uninstall; unsigned
Windows downloads can show SmartScreen prompts. Do not advertise either as a
warning-free trusted distribution.

The `Direct download pilot installers` workflow builds Windows automatically on
push to `sax/connected-pilot`, using the nonsecret repository variable
`SYLON_SERVICE_ORIGIN`. It installs the EXE on a native Windows runner and checks
the isolated local workspace. Manual workflow runs can also build a Mac download
or an explicitly labelled local developer preview. Artifacts and SHA-256 sums
are retained for 14 days; publishing a public download is a separate action.

Pilot installers update themselves from this repository's latest public
release: Windows downloads, checks and installs; Mac shows a download notice.
See [pilot updates](pilot-updates.md). The `sylonUpdates.enabled: false` in
`package.json` only applies to development runs and local previews;
`electron-builder.pilot.cjs` turns updates on for pilot builds. The signed
release channel ([automatic updates](automatic-updates.md)) is still separate
and needs signing certificates.

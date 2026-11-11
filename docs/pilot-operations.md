# Sylon v1.1 pilot operations

The release runs on loopback in demo mode by default. Pilot mode requires an
operator-managed account registry and one private data volume. A code release
does not provision a public host or connect a live WhatsApp number.

## Staging and recovery

1. Provision a private HTTPS host and a separate staging host. On each, run one
   Node process per persistent data directory. Set the exact HTTPS origin,
   pilot mode, a random operator token and a private per-workspace connection
   file. Store tokens and model keys in server secrets.
2. Proxy the workspace to loopback and preserve the public Host header. Keep
   operator routes and the loopback health endpoint behind operator access.
   The application session gates workspace data. Meta only needs the scoped
   webhook path for each workspace and its raw signed request.
3. Have the pilot operator monitor uptime, failed webhook checks, unconfirmed
   replies and disk capacity. Use the local `GET /healthz` check. Keep request
   bodies, auth headers, URL query strings and chat text out of proxy logs.
4. Stop the process or take a consistent volume snapshot before backing up
   the data directory, including media and the registry. Encrypt and restrict
   backups. Keep staging and live backup keys separate. Record creation and
   expiry for each backup.
5. Rehearse recovery with a fictional workspace on an isolated host with
   provider credentials and automatic replies disabled. Verify sign-in, a photo,
   a calendar event and the workspace export. For rollback, redeploy the
   previous tested tag with a compatible snapshot. Reapply revoked accounts
   and deletions before exposing a restored backup.

The pilot owner still needs to select the host, set alert ownership, run the
staging restore and verify HTTPS from a phone before real data is accepted.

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
- To delete a workspace, revoke its account first, remove the Meta connection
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

# Sylon Systems

Sylon V2 is a workspace for real estate agents. Track listings, log conversations and follow-ups, and ask Sylon for a briefing or a draft reply.

## Run on your Mac

With Node.js 20 or later installed, run these from the project folder.

```sh
npm start
```

Open [the workspace](http://127.0.0.1:4317). No dependencies, accounts or keys are required. Stop the server with Control-C. Set `PORT` to run on another port.

## Pilot accounts

The default local demo uses the existing workspace. Enable pilot mode to test
invite-only sign-in, separate agent data, and account revocation. See the
[pilot account setup and API contract](docs/pilot-accounts-api.md).

The [connected pilot guide](docs/connected-pilot.md) covers shared agency records,
verified account creation and team invitations. AI setup is optional; no API key
is required.

The desktop app uses a downloaded model through LM Studio, entirely on
the same computer. Open **Profile → Preferences → Sylon AI**, select the model,
and choose **Connect and test**. It works with authorized shared records as well
as a separate local workspace. Browser/phone AI requires the desktop app; no
cloud fallback is used. See [local AI setup](docs/local-ai.md).

## Try it

1. Open **Listings** and create a property or update a listing's status.
2. Open **Conversations**, log an enquiry, link it to the property and set a follow-up date.
3. In **Sylon assistant**, ask for follow-ups or enter the contact's full name to retrieve the saved notes. Try “Draft a reply for [full contact name].”

The workspace starts with fictional demo records. Changes are saved locally in `.data/workspace.json`, which Git ignores. The two collaborators will each have their own workspace data. Sylon's chat transcript lasts for the current browser session until the page is reloaded. Use fictional records while developing.

## Architecture

- `public/` serves the workspace and calls the local HTTP API.
- `src/server.mjs` validates listing and conversation writes and serves the API and interface over loopback.
- `src/store.mjs` seeds the workspace and saves serialized updates with an atomic file replacement. Run one server per data directory. Set `SYLON_DATA_DIR` to use a separate data folder.
- `src/assistant.mjs` supplies saved-record replies for the demo and disconnected desktop preview. `src/local-ai.mjs` connects the desktop assistant to a loopback LM Studio model, selects current evidence and returns record citations. `src/brain.mjs` supplies the separately configured pilot model and WhatsApp drafts.

The workspace runs locally without accounts or keys. The demo assistant uses local rules and reply templates. Desktop users can opt into a downloaded local model in Preferences. WhatsApp Business integration is optional. Listing and conversation records can be added and edited.

Run `npm test` to check the local API, persistence and assistant context.

## Rich listing backend

The API also supports optional property details and one locally uploaded photo per
listing. See [the listing API contract](docs/listing-api.md) for field names,
validation, upload flow, and responses. The listing form includes property
details, a photo, and a Property24 link. Saved links appear as “View on Property24”
below the listing. Clear the link field and save to remove it. Uploads are saved
beneath the ignored `.data/` directory. No API keys or additional dependencies are required.

## Overview priorities and activity

**Follow-ups due** shows overdue and due-today conversations in deadline order.
**Sylon activity** shows saved draft events, with timestamps and labels for demo
records. [Overview API contract](docs/overview-api.md)

## WhatsApp handoffs

**Needs your attention** is fed by the WhatsApp Business inbox. Sylon automatically
hands over lease, signature, payment and other requests that need a person. It
uses a narrow set of rules to prepare drafts for greetings and known listing questions.
Uncertain messages and attachments go to the agent. Pilot mode can use the configured model for approved work-chat excerpts and agent-reviewed drafts.

Open **Review chat** to see the message that triggered the handoff and the thread.
Sylon pauses replies as soon as a handoff is created. **Take over chat** lets the
agent review a draft and choose **Send reply** through the connected WhatsApp
Business number when sending is configured, or open the chat in WhatsApp. Sylon
prepares drafts for review. The agent sends messages and documents. **Mark handled** clears the item from
Overview and keeps replies paused. Use **Return to Sylon** in the WhatsApp inbox
to let Sylon prepare drafts for future messages in that thread. The app records incoming
messages and replies it sends. Messages sent outside Sylon may not appear in
its transcript.

### Connect a WhatsApp Business number

Configure the Meta WhatsApp Business Platform app with the callback
`/webhooks/whatsapp` and subscribe it to the account’s `messages` events. Use a
public HTTPS reverse proxy for that exact path, forwarding the raw body and
`X-Hub-Signature-256` header unchanged to the local server with its loopback Host
header. Keep the rest of the local workspace private. The integration receives
new webhook events after configuration.

Set these variables in the local server environment:

- `WHATSAPP_PHONE_NUMBER_ID` for the Cloud API number.
- `WHATSAPP_APP_SECRET` for signature verification.
- `WHATSAPP_VERIFY_TOKEN` matching the token in the callback setup.
- `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_GRAPH_VERSION` to enable replies through
  that business number.
- `WHATSAPP_AUTO_REPLY=1` to let Sylon send routine replies on the connected
  business number. Pilot agents also confirm a dedicated work number, receive a
  test message and explicitly enable routine replies in WhatsApp setup.

Credentials stay on the server. Test with a Meta test number before connecting
a live inbox. The integration stores message text in the local workspace, checks
signed webhook deliveries, and deduplicates by WhatsApp message ID. Attachments
are flagged for review in WhatsApp. Free-form in-app replies require a recent
inbound message within the WhatsApp customer service window.

See Meta’s [WhatsApp Cloud API collection](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api)
for setup, webhook examples and sending.


## Agenda, history and the private pilot

Use **Agenda** to schedule, reschedule or cancel viewings and follow-ups in
South African time. **Download .ics** exports a snapshot for calendar import.
Use **Activity** to filter the record of drafts, provider outcomes and handoffs
or download the selected results as CSV.

On a phone, use Safari’s **Add to Home Screen** on iPhone or Chrome’s
**Add to Home screen** on Android from the HTTPS pilot. Workspace pages and
messages require a connection. The install manifest carries the app shell
metadata and adds no offline storage.

See the [pilot operations guide](docs/pilot-operations.md) for staging, the
dedicated-number workflow, recovery, privacy and remaining live checks.

## V2 agency and contacts preview

Open **People** in the local demo. In pilot mode, **Agency** supports shared workspaces, invites and roster management. See [V2 agency and contacts](docs/v2-agency-contacts.md) for setup and data migration.

## V2 lead intake and routing preview

Open **Leads** to work an enquiry, or open **Routing settings** to configure sources, team assignment and a first-party enquiry form. See [V2 lead intake and routing](docs/v2-lead-routing.md) for setup and integration payloads.

## V2 team inbox preview

Open **Inbox** to link a WhatsApp conversation to People and Leads, hand it over, and see its reply history. See [V2 team inbox](docs/v2-team-inbox.md).

## Sylon v1.2

Use Leads, Inbox, Tasks, Follow-up lists, Deals and Reports to work an enquiry through to a deal. See [the release workflow and issue review](docs/v1.2.md).

## Sylon v1.3

Use Workflows to set up repeatable follow-up, Alerts to review the resulting work, and Deals to upload PDFs for an assigned review. See [the walkthrough and issue review](docs/v1.3.md).

## Sylon Systems desktop

The desktop app runs the same workspace UI and bundled server. The first launch creates an empty workspace on the computer. See [desktop installation and builds](docs/desktop.md).

Use **Profile → Preferences → Demo workspace → Add demo records** to add a
connected fictional agency without resetting existing records. The
[demo guide](docs/demo-workspace.md) includes sample questions for Sylon.

Signed release builds can check for, download and install updates before opening
the workspace. Local developer builds keep that off. See the
[automatic update setup](docs/automatic-updates.md) for release hosting, signing
and the remaining two-version installation check.

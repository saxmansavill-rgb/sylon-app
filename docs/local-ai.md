# Local Sylon AI

Each Mac or Windows computer runs its own downloaded LM Studio model. Shared
agency records stay on the online Sylon service; the model runs on the agent's
computer. A local model needs no API key or subscription and has no cloud
fallback. It is one of three choices in **Configure your AI**; the others are
no AI and an [OpenAI API key](hosted-ai.md). AI is optional for owners and
members.

LM Studio and a suitable model are separate downloads, not bundled in the Sylon
installer. Each agent chooses a model compatible with the computer and its
licence. Sylon does not download or substitute a model automatically.

## Connect on a desktop

1. Open LM Studio and start its local server, normally `http://127.0.0.1:1234`.
2. Open **Profile → Preferences → Sylon AI**, or **Connect local AI** on the
   assistant page. This works in both local and signed-in online desktop mode.
3. Choose an already downloaded language model and select **Connect and test**.
   A small real inference must succeed before saving. Loading can take a minute.
   Sax's existing selection is `google/gemma-4-12b`; other agents choose their
   own model rather than inheriting his selection.
4. Ask about a saved listing or request a draft. Source buttons open the records
   supporting the answer. Review the facts before using a draft.

Use **Refresh models** after downloading another model. To use a different
loopback port, change the address and refresh before connecting. Only HTTP
loopback addresses are allowed; remote model endpoints and redirects are refused.
See the [LM Studio local-server guide](https://lmstudio.ai/docs/developer/core/server).

Settings stay in the existing private `workspace/local-ai.json`. Switching
between online and local workspaces waits for the previous configuration owner
to settle before another opens that file. It does not upload or replace local
records. Local saves and tracked background work must finish before the local
backend stops; a busy switch is refused rather than force-killing work.

**Disconnect** cancels in-flight inference and disables further model calls. It
does not stop LM Studio or remove a downloaded model. Disconnected local mode
can use saved-record templates. Online mode asks the agent to connect the local
model and never silently substitutes a cloud provider.

## Shared records and access

The signed-in native main process requests a selection of authorized facts from
the exact current Sylon HTTPS origin, using that desktop session. The renderer
cannot provide its own evidence, arbitrary endpoint, session cookie or file path.
Online AI never opens or imports the local workspace's records and does not start
local record automations to obtain model access.

Each question receives at most ten sources and a short-lived server ticket bound
to the account, session, workspace, permissions and selected facts. The server
checks that scope immediately before inference, periodically while it runs and
again before native main returns the answer. Logout, team/permission changes,
changed evidence, model disconnect and window/origin changes discard pending
results. The raw answer stays on the computer; only context and validation
requests go to the Sylon service.

Eligible sources include listings, active contacts, enquiries, conversation
notes, open tasks, scheduled appointments, deals and approved WhatsApp text.
Existing role and ownership rules filter them before selection. Archived
contacts, deleted enquiries, excluded/unapproved chats and CRM rows originating
only from those chats are omitted. Failed or uncertain outbound messages are not
proof that a reply was sent. Overview counts use that same allowed snapshot.
The evidence list is a selection, not an exhaustive workspace transcript.

Photo/PDF contents, account credentials, phone numbers and email addresses are
not dedicated selected fields. Freeform notes may still contain personal details
entered by agents. Citations must refer to the supplied sources. These checks do
not guarantee that every generated sentence is correct. The connection answers
questions and prepares drafts; it cannot send messages, book appointments, edit
records or execute tools.

## Browser and phone

Browser and phone sessions can sign in, join a team and edit shared records
without AI setup. They explain that local AI needs the Sylon desktop app and LM
Studio on that computer. This version does not relay requests to another agent's
computer or promise offline access to shared cloud records.

## Local diagnostics

Online device usage counters are stored separately in `device-ai-usage.json`.
Local-only workspace counters keep their existing location. Counters include
requests, reported tokens and failures, never question or answer text. Model
errors are shown directly; an unavailable enabled model is not presented as a
successful answer.

The focused fixtures cover permissions and excluded sources, ticket expiry and
consumption, revocation/fact/team/logout changes, bounded input and responses,
loopback-only transport, model cancellation, configuration ownership, no-key
owner/member setup, native shared inference and local-mode preservation. Model
quality still depends on the selected model and hardware. A pilot also needs
operational backups, controlled messaging checks and suitable distribution/update
signing before wider rollout; see [connected pilot](connected-pilot.md).
